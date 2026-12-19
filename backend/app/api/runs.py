from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import Cluster, Location, PriceAlertLog, PriceRun, Product, Retailer
from app.schemas.api import CsvIngestRequest, PriceRunOut, TriggerPriceRunRequest
from app.services.alerts import AlertService
from app.services.clustering import ClusteringService
from app.services.locks import pipeline_lock
from app.services.price_feed import PriceFeedService, compute_hourly_slot_key
from app.services.transport import realtime_hub

router = APIRouter(prefix="/api/runs", tags=["price-runs"])


class LiveTickItem(BaseModel):
    sku_code: str | None = None
    sku_id: int | None = None
    district: str | None = None
    location_id: int | None = None
    price: float = Field(gt=0)
    event_ts: datetime | None = None


class LiveTickBatchRequest(BaseModel):
    ticks: list[LiveTickItem]
    source: str = "live_webhook"
    event_key: str | None = None


@router.get("", response_model=list[PriceRunOut])
def list_price_runs(
    limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[PriceRunOut]:
    """Return recent hourly, live-tick, or manual price ingestion runs."""
    runs = db.scalars(select(PriceRun).order_by(PriceRun.id.desc()).limit(limit)).all()
    return [
        PriceRunOut(
            id=r.id,
            started_at=r.started_at,
            finished_at=r.finished_at,
            source=r.source,
            status=r.status,
            rows_in=r.rows_in,
            rows_changed=r.rows_changed,
            idempotency_key=r.idempotency_key,
            error_message=r.error_message,
        )
        for r in runs
    ]


@router.post("/trigger")
def trigger_price_run(
    payload: TriggerPriceRunRequest | None = None,
    db: Session = Depends(get_db),
) -> dict:
    """Trigger an immediate price feed batch + M2/M3 clustering update."""
    req = payload or TriggerPriceRunRequest()
    service = PriceFeedService()
    cluster_service = ClusteringService()

    with pipeline_lock:
        quotes = service.generate_simulated_quotes(
            db=db,
            shock_district=req.shock_district,
            shock_group=req.shock_group,
            shock_pct=req.shock_pct,
        )
        if not quotes:
            raise HTTPException(status_code=400, detail="No products or locations found. Run seed script first.")

        result = service.ingest_batch(
            db=db,
            quotes=quotes,
            source="manual_trigger",
            idempotency_key=req.idempotency_key,
        )
        cluster_summary = None
        alert_summary = None
        if not result.duplicate_skipped:
            cluster_summary = cluster_service.recompute(db, run_id=result.run_id)
            alert_summary = AlertService().dispatch_for_run(
                db,
                run_id=result.run_id,
                candidate_cluster_ids=cluster_summary.changed_cluster_ids or None,
                ignore_cooldown=req.ignore_alert_cooldown,
            )
        realtime_hub.broadcast_sync(
            "cluster_updated",
            {
                "run_id": result.run_id,
                "active_clusters": cluster_summary.active_clusters,
                "created": cluster_summary.created_count,
                "removed": cluster_summary.removed_count,
                "range_changed": cluster_summary.range_changed_count,
                "member_moved": cluster_summary.member_moved_count,
            },
        )

    realtime_hub.broadcast_sync(
        "price_run_completed",
        {
            "run_id": result.run_id,
            "rows_in": result.rows_in,
            "rows_changed": result.rows_changed,
            "duplicate_skipped": result.duplicate_skipped,
        },
    )
    return {
        "run_id": result.run_id,
        "source": result.source,
        "status": result.status,
        "rows_in": result.rows_in,
        "rows_changed": result.rows_changed,
        "duplicate_skipped": result.duplicate_skipped,
        "idempotency_key": result.idempotency_key,
        "clustering": (
            {
                "active_clusters": cluster_summary.active_clusters,
                "created_count": cluster_summary.created_count,
                "removed_count": cluster_summary.removed_count,
                "range_changed_count": cluster_summary.range_changed_count,
                "member_moved_count": cluster_summary.member_moved_count,
            }
            if cluster_summary
            else None
        ),
        "alerts": (
            {
                "clusters_triggered": alert_summary.clusters_triggered,
                "alerts_sent": alert_summary.alerts_sent,
                "skipped_cooldown": alert_summary.skipped_cooldown,
            }
            if alert_summary
            else None
        ),
    }


@router.post("/live-tick")
def ingest_live_price_ticks(
    payload: LiveTickBatchRequest,
    db: Session = Depends(get_db),
) -> dict:
    """Real-time event-driven price tick ingestion with scoped sub-second re-clustering."""
    products_by_code = {p.sku_code.lower(): p for p in db.scalars(select(Product)).all()}
    locs_by_district = {loc.district.lower(): loc for loc in db.scalars(select(Location)).all()}

    resolved: list[tuple[int, int, Decimal, datetime | None]] = []
    for item in payload.ticks:
        sku_id = item.sku_id
        if sku_id is None and item.sku_code:
            prod = products_by_code.get(item.sku_code.strip().lower())
            sku_id = prod.id if prod else None
        location_id = item.location_id
        if location_id is None and item.district:
            loc = locs_by_district.get(item.district.strip().lower())
            location_id = loc.id if loc else None
        if sku_id is None or location_id is None:
            raise HTTPException(status_code=400, detail="Each live tick must identify a valid SKU and location/district.")
        resolved.append((sku_id, location_id, Decimal(str(item.price)), item.event_ts))

    with pipeline_lock:
        feed_service = PriceFeedService()
        tick_result = feed_service.ingest_live_ticks(
            db=db,
            ticks=resolved,
            source=payload.source,
            event_key=payload.event_key,
        )

        cluster_summary = None
        alert_summary = None
        if tick_result.run_id is not None and tick_result.affected_groups:
            cluster_summary = ClusteringService().recompute(
                db=db,
                run_id=tick_result.run_id,
                comparable_groups=tick_result.affected_groups,
            )
            alert_summary = AlertService().dispatch_for_run(
                db,
                run_id=tick_result.run_id,
                candidate_cluster_ids=cluster_summary.changed_cluster_ids or None,
            )
            realtime_hub.broadcast_sync(
                "cluster_updated",
                {
                    "run_id": tick_result.run_id,
                    "scoped_groups": tick_result.affected_groups,
                    "active_clusters": cluster_summary.active_clusters,
                    "range_changed": cluster_summary.range_changed_count,
                    "member_moved": cluster_summary.member_moved_count,
                },
            )

    realtime_hub.broadcast_sync(
        "live_tick_applied",
        {
            "run_id": tick_result.run_id,
            "ticks_applied": tick_result.ticks_applied,
            "stale_ignored": tick_result.stale_ignored,
            "affected_groups": tick_result.affected_groups,
        },
    )
    return {
        "run_id": tick_result.run_id,
        "ticks_received": tick_result.ticks_received,
        "ticks_applied": tick_result.ticks_applied,
        "stale_ignored": tick_result.stale_ignored,
        "affected_groups": tick_result.affected_groups,
        "clustering": (
            {
                "active_clusters": cluster_summary.active_clusters,
                "created_count": cluster_summary.created_count,
                "removed_count": cluster_summary.removed_count,
                "range_changed_count": cluster_summary.range_changed_count,
                "member_moved_count": cluster_summary.member_moved_count,
            }
            if cluster_summary
            else None
        ),
        "alerts": (
            {
                "clusters_triggered": alert_summary.clusters_triggered,
                "alerts_sent": alert_summary.alerts_sent,
                "skipped_cooldown": alert_summary.skipped_cooldown,
                "skipped_duplicate": alert_summary.skipped_duplicate,
            }
            if alert_summary
            else None
        ),
    }


@router.post("/upload-csv")
def upload_csv_prices(
    payload: CsvIngestRequest,
    db: Session = Depends(get_db),
) -> dict:
    """Ingest an idempotent CSV batch of SKU-district prices and recompute clusters."""
    service = PriceFeedService()
    try:
        result = service.ingest_csv_text(
            db=db,
            csv_text=payload.csv_text,
            idempotency_key=payload.idempotency_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not result.duplicate_skipped:
        summary = ClusteringService().recompute(db, run_id=result.run_id)
        AlertService().dispatch_for_run(
            db,
            run_id=result.run_id,
            candidate_cluster_ids=summary.changed_cluster_ids or None,
        )
        realtime_hub.broadcast_sync(
            "cluster_updated",
            {
                "run_id": result.run_id,
                "active_clusters": summary.active_clusters,
                "member_moved": summary.member_moved_count,
            },
        )

    realtime_hub.broadcast_sync(
        "price_run_completed",
        {
            "run_id": result.run_id,
            "rows_in": result.rows_in,
            "rows_changed": result.rows_changed,
            "duplicate_skipped": result.duplicate_skipped,
        },
    )
    return {
        "run_id": result.run_id,
        "source": result.source,
        "status": result.status,
        "rows_in": result.rows_in,
        "rows_changed": result.rows_changed,
        "duplicate_skipped": result.duplicate_skipped,
        "idempotency_key": result.idempotency_key,
    }


@router.post("/cron")
def run_scheduled_cron_price_feed(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    """Vercel Schedule / external cron entrypoint secured by CRON_SECRET."""
    if settings.cron_secret:
        if authorization != f"Bearer {settings.cron_secret}":
            raise HTTPException(status_code=401, detail="Unauthorized cron invocation")
    elif settings.is_serverless:
        raise HTTPException(status_code=401, detail="CRON_SECRET must be set in serverless deployments")

    with pipeline_lock:
        service = PriceFeedService()
        quotes = service.generate_simulated_quotes(db=db)
        if not quotes:
            return {"status": "skipped", "reason": "empty_catalog"}
        result = service.ingest_batch(
            db=db,
            quotes=quotes,
            source="vercel_cron",
            idempotency_key=compute_hourly_slot_key(prefix="cron"),
        )
        cluster_summary = None
        alert_summary = None
        if not result.duplicate_skipped:
            cluster_summary = ClusteringService().recompute(db, run_id=result.run_id)
            alert_summary = AlertService(settings=settings).dispatch_for_run(
                db,
                run_id=result.run_id,
                candidate_cluster_ids=cluster_summary.changed_cluster_ids or None,
            )
    return {
        "status": "ok",
        "run_id": result.run_id,
        "rows_in": result.rows_in,
        "rows_changed": result.rows_changed,
        "duplicate_skipped": result.duplicate_skipped,
        "alerts_sent": alert_summary.alerts_sent if alert_summary else 0,
    }


@router.get("/alerts")
def list_price_alerts(
    limit: int = Query(default=60, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Audit log of dispatched non-spam price alerts (M5)."""
    rows = db.execute(
        select(PriceAlertLog, Cluster.label, Retailer.shop_name, Retailer.district)
        .join(Cluster, PriceAlertLog.cluster_id == Cluster.id)
        .join(Retailer, PriceAlertLog.retailer_id == Retailer.id)
        .order_by(PriceAlertLog.id.desc())
        .limit(limit)
    ).all()
    return [
        {
            "id": log.id,
            "run_id": log.run_id,
            "cluster_id": log.cluster_id,
            "cluster_label": label,
            "retailer_id": log.retailer_id,
            "shop_name": shop_name,
            "district": district,
            "old_avg_price": float(log.old_avg_price),
            "new_avg_price": float(log.new_avg_price),
            "delta_pct": log.delta_pct,
            "message_id": log.message_id,
            "sent_at": log.sent_at,
        }
        for log, label, shop_name, district in rows
    ]
