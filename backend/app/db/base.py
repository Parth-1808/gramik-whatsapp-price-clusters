from collections.abc import Generator
from typing import Any

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.config import get_settings


class Base(DeclarativeBase):
    """Base SQLAlchemy 2.0 ORM class for all Gramik models."""


def _build_engine(database_url: str, is_supabase_pooler: bool) -> Engine:
    """Create a SQLAlchemy engine tuned for Supabase Postgres or local SQLite."""
    if database_url.startswith("sqlite"):
        engine = create_engine(
            database_url,
            connect_args={"check_same_thread": False},
            pool_pre_ping=True,
        )

        @event.listens_for(engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection: Any, _connection_record: Any) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.close()

        return engine

    # PostgreSQL / Supabase configuration
    connect_args: dict[str, Any] = {}
    engine_kwargs: dict[str, Any] = {
        "pool_pre_ping": True,
    }

    if "sslmode=" not in database_url and "localhost" not in database_url and "127.0.0.1" not in database_url:
        connect_args["sslmode"] = "require"

    if is_supabase_pooler:
        # Supavisor transaction mode (port 6543) does not support server-side prepared statements
        # across pooled backend connections; disable prepare threshold and let Supabase pool.
        connect_args["prepare_threshold"] = None
        engine_kwargs["poolclass"] = NullPool
    else:
        engine_kwargs["pool_size"] = 10
        engine_kwargs["max_overflow"] = 20

    if connect_args:
        engine_kwargs["connect_args"] = connect_args

    return create_engine(database_url, **engine_kwargs)


settings = get_settings()
engine = _build_engine(settings.database_url, settings.is_supabase_pooler)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db(target_engine: Engine | None = None) -> None:
    """Create all schema tables if they do not exist (used for local dev & tests)."""
    import app.db.models  # noqa: F401

    Base.metadata.create_all(bind=target_engine or engine)


def check_db_health() -> dict[str, Any]:
    """Verify database connectivity and return dialect metadata."""
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    return {
        "connected": True,
        "dialect": engine.dialect.name,
        "supabase_pooler": settings.is_supabase_pooler,
    }
