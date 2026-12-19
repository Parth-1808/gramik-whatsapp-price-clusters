from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.base import get_db
from app.db.models import (
    Cluster,
    ClusterChangeLog,
    ClusterHistory,
    ClusterMember,
    Location,
    PriceCurrent,
    Product,
    RetailerCluster,
    utcnow,
)
from app.main import create_app
from app.services.clustering import ClusteringService
from app.services.price_feed import PriceFeedService
from scripts.seed_data import seed_all


def test_every_sku_location_assigned_to_one_valid_cluster(db_session: Session) -> None:
    """Verify M2 invariants: 100% SKU-location coverage, valid bounds, readable labels, retailer sync."""
    summary = seed_all(db_session)
    assert summary["clusters"] >= 17

    active_clusters = db_session.scalars(select(Cluster).where(Cluster.is_active.is_(True))).all()
    assert len(active_clusters) == summary["clusters"]

    total_current = db_session.scalar(select(func.count(PriceCurrent.id)))
    total_members = db_session.scalar(select(func.count(ClusterMember.id)))
    assert total_members == total_current == 112

    for cluster in active_clusters:
        assert cluster.min_price <= cluster.avg_price <= cluster.max_price
        assert "Rs." in cluster.label
        assert cluster.agent_id is not None

    # Every seeded retailer is subscribed to relevant clusters.
    retailer_links = db_session.scalar(select(func.count(RetailerCluster.retailer_id))) or 0
    assert retailer_links >= 100


def test_hungarian_id_stability_and_spike_change_log(db_session: Session) -> None:
    """Verify unchanged re-runs preserve cluster IDs and district spikes log member_moved & splits."""
    seed_all(db_session)
    cluster_service = ClusteringService()
    feed_service = PriceFeedService()

    # Record current cluster IDs for DAP_50KG.
    dap_before = {
        c.id: c.label
        for c in db_session.scalars(
            select(Cluster).where(Cluster.is_active.is_(True), Cluster.comparable_group == "DAP_50KG")
        ).all()
    }
    assert len(dap_before) >= 1

    # Recompute without any price changes -> zero created/removed/moved noise.
    no_change = cluster_service.recompute(db_session)
    assert no_change.created_count == 0
    assert no_change.removed_count == 0
    assert no_change.member_moved_count == 0

    dap_after_noop = {
        c.id: c.label
        for c in db_session.scalars(
            select(Cluster).where(Cluster.is_active.is_(True), Cluster.comparable_group == "DAP_50KG")
        ).all()
    }
    assert set(dap_after_noop.keys()) == set(dap_before.keys())

    # Inject a sharp +9% supply spike in Hardoi for DAP_50KG to force a cluster split/move.
    quotes = feed_service.generate_simulated_quotes(
        db_session,
        shock_district="Hardoi",
        shock_group="DAP_50KG",
        shock_pct=9.0,
        seed=42,
    )
    res = feed_service.ingest_batch(db_session, quotes=quotes, source="test_spike", idempotency_key="spike:hardoi:1")
    spike_summary = cluster_service.recompute(db_session, run_id=res.run_id)

    assert spike_summary.member_moved_count >= 1 or spike_summary.created_count >= 1
    assert spike_summary.range_changed_count + spike_summary.created_count >= 1

    logs = db_session.scalars(select(ClusterChangeLog).where(ClusterChangeLog.run_id == res.run_id)).all()
    change_types = {log.change_type for log in logs}
    assert change_types & {"member_moved", "created", "range_changed"}


def test_live_tick_out_of_order_guard_and_cluster_endpoints(db_session: Session) -> None:
    """Verify real-time live ticks ignore stale timestamps and expose 24h cluster trend API."""
    seed_all(db_session)
    test_settings = Settings(app_env="test", auto_start_scheduler=False)
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session

    with TestClient(app) as client:
        clusters = client.get("/api/clusters").json()
        assert len(clusters) >= 17
        first_cluster_id = clusters[0]["id"]

        trend = client.get(f"/api/clusters/{first_cluster_id}/trend").json()
        assert len(trend) >= 1

        changes = client.get("/api/clusters/changes").json()
        assert len(changes) >= 1

        # Send live real-time tick for IFFCO DAP 50kg in Barabanki.
        now = utcnow()
        tick_resp = client.post(
            "/api/runs/live-tick",
            json={
                "ticks": [
                    {
                        "sku_code": "FERT-DAP-IFFCO-50",
                        "district": "Barabanki",
                        "price": 1410.0,
                        "event_ts": now.isoformat(),
                    }
                ],
                "source": "live_webhook",
            },
        )
        assert tick_resp.status_code == 200
        assert tick_resp.json()["ticks_applied"] == 1
        assert tick_resp.json()["affected_groups"] == ["DAP_50KG"]

        # Send stale tick dated 1 hour earlier -> must be ignored!
        stale_resp = client.post(
            "/api/runs/live-tick",
            json={
                "ticks": [
                    {
                        "sku_code": "FERT-DAP-IFFCO-50",
                        "district": "Barabanki",
                        "price": 1200.0,
                        "event_ts": (now - timedelta(hours=1)).isoformat(),
                    }
                ]
            },
        )
        assert stale_resp.status_code == 200
        assert stale_resp.json()["stale_ignored"] == 1
        assert stale_resp.json()["ticks_applied"] == 0

        prod = db_session.scalar(select(Product).where(Product.sku_code == "FERT-DAP-IFFCO-50"))
        loc = db_session.scalar(select(Location).where(Location.district == "Barabanki"))
        pc = db_session.scalar(
            select(PriceCurrent).where(PriceCurrent.sku_id == prod.id, PriceCurrent.location_id == loc.id)
        )
        assert Decimal(str(pc.price)) == Decimal("1410.00")
