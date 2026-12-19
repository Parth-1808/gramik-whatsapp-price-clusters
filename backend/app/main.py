from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import get_settings
from app.db.base import check_db_health
from app.db.supabase_client import get_supabase_client

settings = get_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Manage startup and shutdown lifecycle for DB, scheduler, and realtime hub."""
    yield


def create_app() -> FastAPI:
    """Build and configure the FastAPI application."""
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description="WhatsApp Price Clusters for B2B Agri-Input Trading",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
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
            "app": settings.app_name,
            "environment": settings.app_env,
            "whatsapp_mode": settings.whatsapp_mode,
            "database": db_status,
            "supabase_sdk_configured": supabase_sdk_configured,
        }

    return app


app = create_app()
