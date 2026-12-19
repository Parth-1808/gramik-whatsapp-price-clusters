import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    """Application settings loaded from environment variables and .env files."""

    model_config = SettingsConfigDict(
        env_file=(str(ROOT_DIR / ".env"), str(BACKEND_DIR / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Application
    app_name: str = "Gramik WhatsApp Price Clusters"
    app_env: Literal["development", "staging", "production", "test"] = "development"
    log_level: str = "INFO"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    # Database (Supabase PostgreSQL primary, SQLite zero-config fallback)
    database_url: str = "sqlite:///./gramik.db"
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""

    # WhatsApp (Meta Cloud API webhook + Simulator mode)
    whatsapp_mode: Literal["simulator", "meta"] = "simulator"
    whatsapp_verify_token: str = "gramik_verify_token_change_me"
    whatsapp_app_secret: str = ""
    whatsapp_phone_number_id: str = ""
    whatsapp_access_token: str = ""
    whatsapp_api_version: str = "v21.0"

    # Price Feed & Clustering Scheduler
    feed_interval_seconds: int = Field(default=90, ge=10)
    live_tick_interval_seconds: int = Field(default=15, ge=3)
    auto_start_scheduler: bool = True
    cron_secret: str = ""
    max_cluster_spread_pct: float = Field(default=3.5, gt=0.1, le=50.0)
    price_weight_alpha: float = Field(default=0.70, ge=0.0, le=1.0)
    alert_threshold_pct: float = Field(default=2.0, ge=0.1, le=50.0)
    alert_cooldown_minutes: int = Field(default=30, ge=0)

    # Handover, Load Balancing & Price Lock
    max_active_chats_per_agent: int = Field(default=4, ge=1)
    price_lock_minutes: int = Field(default=30, ge=1)

    # Optional AI / Voice-Note STT providers
    sarvam_api_key: str = ""
    sarvam_chat_model: str = "deepseekv4.1-flash-1214"
    sarvam_stt_model: str = "saaras:v4"
    openai_api_key: str = ""
    gemini_api_key: str = ""
    stt_provider: str = "auto"
    nlu_provider: str = "auto"

    @field_validator("database_url", mode="before")
    @classmethod
    def normalize_database_url(cls, value: str) -> str:
        """Normalize Postgres URLs (e.g. Supabase postgres://) to SQLAlchemy psycopg3 dialect."""
        if not value:
            return "sqlite:///./gramik.db"
        url = value.strip()
        if url.startswith("postgres://"):
            return "postgresql+psycopg://" + url[len("postgres://") :]
        if url.startswith("postgresql://"):
            return "postgresql+psycopg://" + url[len("postgresql://") :]
        return url

    @property
    def cors_origin_list(self) -> list[str]:
        """Parse comma-separated CORS origins."""
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_postgres(self) -> bool:
        """Return True when backed by PostgreSQL / Supabase."""
        return self.database_url.startswith("postgresql")

    @property
    def is_serverless(self) -> bool:
        """Detect serverless deployment (Vercel) where long-lived schedulers are replaced by cron."""
        return os.getenv("VERCEL") == "1"

    @property
    def is_supabase_pooler(self) -> bool:
        """Detect Supavisor transaction/session pooler URLs (port 6543 or pooler.supabase.com)."""
        return self.is_postgres and ("pooler.supabase.com" in self.database_url or ":6543/" in self.database_url)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached settings singleton."""
    return Settings()
