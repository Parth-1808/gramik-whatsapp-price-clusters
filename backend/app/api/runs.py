from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import PriceRun
from app.schemas.api import CsvIngestRequest, PriceRunOut, TriggerPriceRunRequest
from app.services.price_feed import PriceFeedService
from app.services.transport import realtime_hub

router = APIRouter(prefix="/api/runs", tags=["price-runs"])


@router.get("", response_model=list[PriceRunOut])
def list_price_runs(
    limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[PriceRunOut]:
    """Return recent hourly or manual price ingestion runs."""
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
    """Trigger an immediate simulated price feed batch (M1)."""
    req = payload or TriggerPriceRunRequest()
    service = PriceFeedService()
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


@router.post("/upload-csv")
def upload_csv_prices(
    payload: CsvIngestRequest,
    db: Session = Depends(get_db),
) -> dict:
    """Ingest an idempotent CSV batch of SKU-district prices."""
    service = PriceFeedService()
    try:
        result = service.ingest_csv_text(
            db=db,
            csv_text=payload.csv_text,
            idempotency_key=payload.idempotency_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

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
