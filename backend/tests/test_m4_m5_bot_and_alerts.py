from __future__ import annotations

from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.base import get_db
from app.db.models import (
    Location,
    Message,
    Order,
    PriceAlertLog,
    PriceCurrent,
    Product,
    Retailer,
    RetailerCluster,
)
from app.main import create_app
from app.services.alerts import AlertService
from app.services.clustering import ClusteringService
from app.services.price_feed import PriceFeedService, PriceQuoteInput
from scripts.seed_data import seed_all


def _make_client(db_session: Session) -> TestClient:
    test_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="simulator",
        sarvam_api_key="",
    )
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    return TestClient(app)


def test_annexure_a1_onboarding_rate_and_a2_order(db_session: Session) -> None:
    """Verify A1 onboarding, rate query, and clean A2 order confirmation + status."""
    seed_all(db_session)
    with _make_client(db_session) as client:
        new_phone = "+919800001111"

        r1 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "Namaste"})
        assert "Language chunein: 1. Hindi 2. English" in r1.json()["replies"][0]["body"]

        r2 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "1"})
        assert "dukaan ka naam" in r2.json()["replies"][0]["body"]

        r3 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "Avadh Khad Bhandar"})
        assert "Pin code" in r3.json()["replies"][0]["body"]

        r4 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "225001"})
        assert "Barabanki" in r4.json()["replies"][0]["body"]

        retailer = db_session.scalar(select(Retailer).where(Retailer.phone == new_phone))
        assert retailer is not None and retailer.onboarded is True
        assert retailer.district == "Barabanki"
        links = db_session.scalar(
            select(func.count(RetailerCluster.cluster_id)).where(RetailerCluster.retailer_id == retailer.id)
        )
        assert (links or 0) >= 1

        r5 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "DAP ka rate"})
        rate_msg = r5.json()["replies"][0]["body"]
        assert "IFFCO DAP 50kg - Rs." in rate_msg
        assert "1. Order karein 2. Aur products 3. Agent se baat karein" in rate_msg

        prod = db_session.scalar(select(Product).where(Product.sku_code == "FERT-DAP-IFFCO-50"))
        loc = db_session.scalar(select(Location).where(Location.district == "Barabanki"))
        current_pc = db_session.scalar(
            select(PriceCurrent).where(PriceCurrent.sku_id == prod.id, PriceCurrent.location_id == loc.id)
        )
        live_price = float(current_pc.price)

        r6 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "1"})
        assert r6.json()["replies"][0]["body"] == "Kitne bag?"

        r7 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "20"})
        cart_body = r7.json()["replies"][0]["body"]
        assert "Cart: IFFCO DAP 50kg x 20" in cart_body
        assert "1. Confirm 2. Edit 3. Cancel" in cart_body

        r8 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "1"})
        replies = r8.json()["replies"]
        assert len(replies) == 1
        assert "place ho gaya" in replies[0]["body"]
        assert "approval pending" in replies[0]["body"].lower()

        order = db_session.scalar(select(Order).where(Order.retailer_id == retailer.id))
        assert order is not None
        assert order.status == "pending_approval"
        assert Decimal(str(order.total)) == Decimal(f"{live_price * 20:.2f}")

        r9 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "status"})
        status_body = r9.json()["replies"][0]["body"]
        assert order.order_number in status_body
        assert "PENDING APPROVAL" in status_body

        # Agent approves order from Agent Desk -> confirmed + WhatsApp notified!
        queue = client.get("/api/console/queue", params={"include_all_active": True}).json()
        approval_item = next(q for q in queue if q["retailer"]["id"] == retailer.id)
        assert approval_item["state"] == "ORDER_APPROVAL"
        assert approval_item["latest_order"]["status"] == "pending_approval"
        dec = client.post(
            f"/api/console/orders/{order.id}/decision",
            json={"agent_id": approval_item["assigned_agent_id"], "approved": True},
        )
        assert dec.status_code == 200
        assert dec.json()["status"] == "confirmed"
        assert dec.json()["route_code"].startswith("RT-BBK-")
        assert "approve ho gaya" in dec.json()["body"]
        assert "Dispatch:" in dec.json()["body"]
        db_session.refresh(order)
        assert order.status == "confirmed"

        # Verify dark-store route created & status cascade works end-to-end
        routes = client.get("/api/routes").json()
        assert len(routes) == 1
        assert routes[0]["total_bags"] == 20
        assert routes[0]["total_weight_kg"] == 1000.0
        disp = client.post(f"/api/routes/{routes[0]['id']}/status", json={"status": "in_transit"})
        assert disp.status_code == 200
        db_session.refresh(order)
        assert order.status == "dispatched"

        r_status_after = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "status"})
        assert routes[0]["route_code"] in r_status_after.json()["replies"][0]["body"]


def test_edit_cancel_devanagari_and_fuzzy_hinglish_nlu(db_session: Session) -> None:
    """Verify Edit/Cancel flows, Devanagari normalization, and fuzzy Hinglish typo matching."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).order_by(Retailer.id))
    assert retailer is not None

    with _make_client(db_session) as client:
        r_dev = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "डीएपी का रेट"})
        assert "IFFCO DAP 50kg" in r_dev.json()["replies"][0]["body"]

        r_fuzzy = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "yuria ka bhav"})
        assert "Urea" in r_fuzzy.json()["replies"][0]["body"]

        r_menu = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "2"})
        assert "1. " in r_menu.json()["replies"][0]["body"]

        r_pick = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "1"})
        assert "1. Order karein" in r_pick.json()["replies"][0]["body"]

        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "1"})
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "10"})
        r_edit = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "2"})
        assert r_edit.json()["replies"][0]["body"] == "Kitne bag?"

        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "15"})
        r_cancel = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "3"})
        assert "cancel" in r_cancel.json()["replies"][0]["body"].lower()


def test_m5_price_alerts_target_only_affected_cluster_without_spam(db_session: Session) -> None:
    """Verify M5 alerts notify only affected cluster retailers and never spam on repeat/cooldown."""
    seed_all(db_session)
    prod = db_session.scalar(select(Product).where(Product.sku_code == "FERT-UREA-IFFCO-45"))
    loc = db_session.scalar(select(Location).where(Location.district == "Lucknow"))
    assert prod is not None and loc is not None
    pc = db_session.scalar(select(PriceCurrent).where(PriceCurrent.sku_id == prod.id, PriceCurrent.location_id == loc.id))
    assert pc is not None
    old_px = float(pc.price)

    feed = PriceFeedService()
    clustering = ClusteringService()
    alerts = AlertService()

    # Sharp +8% jump ONLY on Lucknow IFFCO Neem Urea 45kg.
    res = feed.ingest_batch(
        db_session,
        quotes=[PriceQuoteInput(sku_id=prod.id, location_id=loc.id, price=Decimal(str(round(old_px * 1.08))))],
        source="test_alert",
        idempotency_key="alert:test:1",
    )
    csum = clustering.recompute(db_session, run_id=res.run_id, comparable_groups=["UREA_45KG"])
    asum = alerts.dispatch_for_run(db_session, run_id=res.run_id, candidate_cluster_ids=csum.changed_cluster_ids or None)
    assert asum.alerts_sent >= 1

    logs = db_session.scalars(select(PriceAlertLog).where(PriceAlertLog.run_id == res.run_id)).all()
    assert len(logs) == asum.alerts_sent

    alerted_retailer_ids = {log.retailer_id for log in logs}
    alerted_cluster_ids = {log.cluster_id for log in logs}
    subs = db_session.scalars(select(RetailerCluster).where(RetailerCluster.cluster_id.in_(alerted_cluster_ids))).all()
    assert alerted_retailer_ids.issubset({s.retailer_id for s in subs})

    alert_msg = db_session.get(Message, logs[0].message_id)
    assert alert_msg is not None
    assert alert_msg.direction == "outbound_alert"
    assert "Rate update -" in alert_msg.body
    assert "1. Order" in alert_msg.body

    # Re-dispatching the same run must send 0 duplicate alerts.
    dup = alerts.dispatch_for_run(db_session, run_id=res.run_id, ignore_cooldown=True)
    assert dup.alerts_sent == 0
    assert dup.skipped_duplicate == len(logs)

    # Small follow-up move inside 30m cooldown must skip alerts (no flapping).
    res2 = feed.ingest_batch(
        db_session,
        quotes=[PriceQuoteInput(sku_id=prod.id, location_id=loc.id, price=Decimal(str(round(old_px * 1.105))))],
        source="test_alert",
        idempotency_key="alert:test:2",
    )
    csum2 = clustering.recompute(db_session, run_id=res2.run_id, comparable_groups=["UREA_45KG"])
    asum2 = alerts.dispatch_for_run(db_session, run_id=res2.run_id, candidate_cluster_ids=csum2.changed_cluster_ids or None)
    assert asum2.alerts_sent == 0
