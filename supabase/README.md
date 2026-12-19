# Supabase Backend Configuration

This folder contains PostgreSQL migrations designed for **Supabase** (Postgres 15+).

## Setup Options

1. **Hosted Supabase Project (Recommended for Production / Demo)**:
   - Create a project on Supabase.
   - Copy your Postgres connection string (Transaction Pooler port `6543` or Direct port `5432`) into `.env` as `DATABASE_URL`.
   - Optionally copy `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` into `.env`.
   - Apply the schema migration in `supabase/migrations/` via the Supabase SQL Editor or `supabase db push` (or run `alembic upgrade head` from `backend/`).

2. **Zero-Config Local Evaluation**:
   - Leaving `DATABASE_URL=sqlite:///./gramik.db` in `.env` uses local SQLite with identical SQLAlchemy models so tests and demos work offline out-of-the-box.
