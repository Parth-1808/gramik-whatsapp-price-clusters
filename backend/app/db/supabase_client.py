from functools import lru_cache
from typing import Any

from app.config import get_settings


@lru_cache(maxsize=1)
def get_supabase_client() -> Any | None:
    """Return an initialized Supabase client if URL and key are configured, else None.

    Postgres remains the authoritative persistence layer via SQLAlchemy (`DATABASE_URL`),
    while this optional client enables Supabase REST/Realtime/Storage operations if needed.
    """
    settings = get_settings()
    key = settings.supabase_service_role_key or settings.supabase_anon_key
    if not settings.supabase_url or not key or "your-project-ref" in settings.supabase_url:
        return None

    try:
        from supabase import create_client

        return create_client(settings.supabase_url, key)
    except Exception:
        return None
