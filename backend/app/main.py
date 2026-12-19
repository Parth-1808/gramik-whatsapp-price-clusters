from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import catalog, retailers, runs, webhook, ws
from app.config import Settings, get_settings
from app.db.base import SessionLocal, check_db_health, init_db
from app.db.supabase_client import get_supabase_client
from app.services.price_feed import PriceFeedService, compute_hourly_slot_key
from app.services.transport import realtime_hub

logger = logging.getLogger(__name__)
settings = get_settings()


def _scheduled_price_feed_job() -> None:
    """Periodic M1 price feed job invoked by APScheduler."""
    try:
        with SessionLocal() as db:
            service = PriceFeedService()
            quotes = service.generate_simulated_quotes(db)
            if not quotes:
                return
            result = service.ingest_batch(
                db=db,
                quotes=quotes,
                source="scheduler",
                idempotency_key=compute_hourly_slot_key(prefix="sched"),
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
    except Exception:
        logger.exception("Scheduled M1 price feed run failed")


def create_app(custom_settings: Settings | None = None) -> FastAPI:
    """Build and configure the FastAPI application."""
    cfg = custom_settings or settings

    @asynccontextmanager
    async def app_lifespan(_app: FastAPI):
        if cfg.app_env != "test":
            init_db()
        realtime_hub.bind_loop(asyncio.get_running_loop())

        scheduler: BackgroundScheduler | None = None
        if cfg.auto_start_scheduler and cfg.app_env != "test":
            scheduler = BackgroundScheduler()
            scheduler.add_job(
                _scheduled_price_feed_job,
                "interval",
                seconds=cfg.feed_interval_seconds,
                id="gramik_price_feed",
                max_instances=1,
                coalesce=True,
            )
            scheduler.start()
            logger.info("Started M1 price feed scheduler every %ss", cfg.feed_interval_seconds)

        try:
            yield
        finally:
            if scheduler is not None:
                scheduler.shutdown(wait=False)

    app = FastAPI(
        title=cfg.app_name,
        version="0.1.0",
        description="WhatsApp Price Clusters for B2B Agri-Input Trading",
        lifespan=app_lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health", tags=["system"])
    def health_check() -> dict:
        """Health endpoint verifying database connectivity and runtime modes."""
        db_status = check_db_health()
        supabase_sdk_configured = get_supabase_client() is not None
        return {
            "status": "ok",
            "app": cfg.app_name,
            "environment": cfg.app_env,
            "whatsapp_mode": cfg.whatsapp_mode,
            "feed_interval_seconds": cfg.feed_interval_seconds,
            "database": db_status,
            "supabase_sdk_configured": supabase_sdk_configured,
        }

    app.include_router(catalog.router)
    app.include_router(runs.router)
    app.include_router(retailers.router)
    app.include_router(webhook.router)
    app.include_router(ws.router)

    return app


app = create_app()
