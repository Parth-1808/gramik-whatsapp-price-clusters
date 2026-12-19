from __future__ import annotations

import asyncio
import logging
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TYPE_CHECKING

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, select

if TYPE_CHECKING:
    from apscheduler.schedulers.background import BackgroundScheduler

from app.api import catalog, clusters, console, retailers, routes, runs, webhook, ws
from app.config import Settings, get_settings
from app.db.base import SessionLocal, check_db_health, init_db
from app.db.models import Product
from app.services.alerts import AlertService
from app.services.clustering import ClusteringService
from app.services.locks import pipeline_lock
from app.services.price_feed import PriceFeedService, compute_hourly_slot_key
from app.services.transport import realtime_hub

logger = logging.getLogger(__name__)
settings = get_settings()


def _scheduled_price_feed_job() -> None:
    """Periodic M1 price feed job -> M2/M3 clustering -> M5 price alerts."""
    try:
        with pipeline_lock, SessionLocal() as db:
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
                        "range_changed": summary.range_changed_count,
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
    except Exception:
        logger.exception("Scheduled M1 price feed run failed")


def create_app(custom_settings: Settings | None = None) -> FastAPI:
    """Build and configure the FastAPI application."""
    cfg = custom_settings or settings

    @asynccontextmanager
    async def app_lifespan(_app: FastAPI):
        if cfg.app_env != "test" and not cfg.is_serverless:
            init_db()
            with SessionLocal() as db:
                if (db.scalar(select(func.count(Product.id))) or 0) == 0:
                    from scripts.seed_data import seed_all

                    summary = seed_all(db)
                    logger.info("Auto-seeded empty database on startup: %s", summary)
        realtime_hub.bind_loop(asyncio.get_running_loop())

        scheduler: BackgroundScheduler | None = None
        if cfg.auto_start_scheduler and cfg.app_env != "test" and not cfg.is_serverless:
            from apscheduler.schedulers.background import BackgroundScheduler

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
            logger.info("Started M1 price feed scheduler (%ss interval)", cfg.feed_interval_seconds)

        try:
            yield
        finally:
            if scheduler is not None:
                scheduler.shutdown(wait=False)

    app = FastAPI(
        title=cfg.app_name,
        version="1.0.0",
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
        return {
            "status": "ok",
            "app": cfg.app_name,
            "environment": cfg.app_env,
            "whatsapp_mode": cfg.whatsapp_mode,
            "feed_interval_seconds": cfg.feed_interval_seconds,
            "database": check_db_health(),
        }

    app.include_router(catalog.router)
    app.include_router(clusters.router)
    app.include_router(console.router)
    app.include_router(routes.router)
    app.include_router(runs.router)
    app.include_router(retailers.router)
    app.include_router(webhook.router)
    app.include_router(ws.router)

    return app


app = create_app()
