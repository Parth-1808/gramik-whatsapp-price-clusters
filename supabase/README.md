# Supabase PostgreSQL Setup

This folder holds the clean PostgreSQL migration (`migrations/001_initial_schema.sql`) matching `backend/app/db/models.py` (17 tables with Row Level Security enabled).

## Options

1. **Hosted Supabase (for Vercel deployment)**:
   - Run `supabase/migrations/001_initial_schema.sql` in the Supabase SQL Editor.
   - Set `DATABASE_URL` in `.env` (or Vercel env vars) to your Supabase connection string (Supavisor pooler port `6543` or direct port `5432`).
   - Run `python scripts/seed_data.py` inside `backend/`.

2. **Local SQLite fallback (zero config)**:
   - Leave `DATABASE_URL=sqlite:///./gramik.db` in `.env` — the backend creates tables and seeds automatically on startup.
