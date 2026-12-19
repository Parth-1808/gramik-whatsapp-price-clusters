# Gramik — WhatsApp Price Clusters for B2B Agri-Input Trading

Automated hourly & real-time agri-input price ingestion, market clustering, WhatsApp commerce, and human sales agent handover for Uttar Pradesh dark-store operations.

| Component | Implementation |
| :--- | :--- |
| **API & Workers** | Python 3.14, FastAPI, APScheduler (local) / Vercel Schedules (serverless) |
| **ML & NLU** | `scikit-learn` (Agglomerative), `scipy` (Hungarian assignment), `rapidfuzz` (Hinglish/Devanagari) |
| **Database** | Supabase PostgreSQL (`psycopg3`, Supavisor-compatible + RLS) · SQLite local fallback |
| **Web Console** | React 18, TypeScript, Vite, Tailwind CSS, Recharts, Leaflet, WebSockets + Supabase Realtime |
| **WhatsApp** | Meta Cloud API (`GET/POST /webhook/whatsapp`, HMAC-SHA256, `wa_message_id` dedup) + local UI runner |
| **Tests** | `pytest` (`19/19` passing) · `tsc -b && vite build` |

---

## 1. Why This Architecture

- **Python + FastAPI monolith**: Keeps Meta webhook handling, `scikit-learn`/`scipy` clustering, SQLAlchemy models, and scheduled feeds in one codebase with zero inter-service serialization overhead.
- **PostgreSQL (Supabase) + SQLite fallback**: Runs locally with zero setup (`sqlite:///./gramik.db`) and switches to Supabase Postgres via `DATABASE_URL` (`prepare_threshold=None` + `NullPool` for port `6543` Supavisor pooler).
- **Meta Webhook Contract First**: `POST /api/simulator/whatsapp` wraps local dev messages into official `MetaWebhookPayload` envelopes and routes through the same `process_whatsapp_payload` pipeline; when `WHATSAPP_MODE=meta`, simulator routes return `403`.

```mermaid
flowchart LR
    Feed["Price Feed<br/>(Hourly Cron + Live Ticks + CSV)"] --> DB[("Supabase Postgres / SQLite")]
    DB --> Cluster["Clustering Engine<br/>(Agglomerative + Hungarian IDs)"]
    Cluster --> Alerts["Alert Dispatcher<br/>(Threshold + Cooldown)"]
    Alerts --> WA["Meta Cloud API / Local UI"]
    WA -->|"GET/POST /webhook/whatsapp"| Bot["Hinglish NLU + STT + Bot<br/>(Annexure A + Price Lock + UPI QR)"]
    Bot --> WA
    Bot -->|"Handover + Load Balance"| Console["Agent Web Console<br/>(24h Trend + UTR Verify + Reply)"]
    Console --> WA
    Bot --> Routing["Dark-Store Route Batcher"]
    Routing --> DB
```

### Repository Layout
```text
├── backend/
│   ├── app/
│   │   ├── api/            # catalog.py, clusters.py, console.py, retailers.py, routes.py, runs.py, webhook.py, ws.py
│   │   ├── db/             # base.py (Postgres/SQLite + pooler), models.py (20 ORM tables), supabase_client.py
│   │   ├── schemas/        # api.py, whatsapp.py (Meta Cloud API webhook schema)
│   │   └── services/       # price_feed.py, clustering.py, alerts.py, nlu.py, stt.py, whatsapp_bot.py, handover.py, payment.py, routing.py, transport.py
│   ├── alembic/            # Schema migrations (8c906a28c161_initial_schema.py)
│   ├── scripts/seed_data.py# Seeds 28 SKUs, 4 UP dark stores, 3 agents, 100 retailers, 24 hourly runs
│   └── tests/              # 19 automated tests covering M1-M6, Meta media, Sarvam AI, cron, payments, routing
├── frontend/src/           # App.tsx, WhatsAppSimulator.tsx, AgentConsole.tsx, ClustersRoutingOps.tsx, DeliveryMap.tsx
├── supabase/migrations/    # 001_initial_schema.sql (Postgres DDL + Row Level Security)
├── vercel.json             # Vercel Services (Vite + FastAPI) + hourly /api/runs/cron schedule
└── docker-compose.yml      # Local multi-container stack
```

---

## 2. Clustering Method & Update Cadence

### Why Two-Stage Agglomerative + Hungarian Matching
Raw global K-Means on INR prices mixes incompatible products (e.g., a ₹350 pesticide bottle with a ₹350 micronutrient packet), while static `GROUP BY product` never detects district price spikes or member migrations.

1. **Market Segmentation**: Partition SKU-locations by `comparable_group` (e.g., `DAP_50KG`, `UREA_45KG`, `GLYPHOSATE_1L`).
2. **Complete-Linkage Agglomerative Clustering** (`backend/app/services/clustering.py`):
   Pairwise distance combines current price band and 24-hour movement profile (`1h`, `3h`, `6h`, `24h` deltas):
   $$D(i, j) = \alpha \cdot \frac{|p_i - p_j|}{\text{median}(p)} + (1 - \alpha) \cdot \text{mean}_{h \in \{1,3,6,24\}} |\Delta_{i,h} - \Delta_{j,h}|$$
   Defaults: $\alpha = 0.70$ (`PRICE_WEIGHT_ALPHA`), `distance_threshold = 0.035` (`MAX_CLUSTER_SPREAD_PCT = 3.5%`). Complete linkage bounds intra-cluster spread strictly.
3. **Cluster ID Stability & Count**: Partitioning the `17` comparable groups with `3.5%` complete-linkage dynamically yields **~28–32 active clusters** (`1` pan-district cluster per stable group, splitting into `2–4` regional clusters when a district diverges, e.g., Barabanki DAP). `scipy.optimize.linear_sum_assignment` matches previous and new clusters by Jaccard member overlap + average price proximity so unchanged clusters keep stable IDs and agent ownership. Diffs log to `cluster_change_log` (`created`, `removed`, `range_changed`, `member_moved`).

### Update Frequency
| Trigger | Scope | Cadence |
| :--- | :--- | :--- |
| Scheduled Batch / `POST /api/runs/cron` | Full catalog (`112` SKU-locations) | Hourly in production (`3600s` / `0 * * * *`), `90s` in local demo |
| Live Market Ticks / `POST /api/runs/live-tick` | Affected `comparable_group` only (`<5ms`) | `15s` local background stream or real-time webhook push |
| CSV Upload / `POST /api/runs/upload-csv` | Full catalog | On demand |

---

## 3. Database Tables

Defined in `backend/app/db/models.py` and `supabase/migrations/001_initial_schema.sql`:

| Table | Key Columns & Uniqueness Constraints |
| :--- | :--- |
| `product` | `id`, `sku_code` (UQ), `name`, `aliases` (JSON), `category`, `brand`, `pack_size`, `unit`, `pack_weight_kg`, `comparable_group` |
| `location` | `id`, `name`, `district`, `state`, `dark_store_code` (UQ), `pin_codes` (JSON), `lat`, `lng` |
| `price_run` | `id`, `started_at`, `finished_at`, `source`, `status`, `rows_in`, `rows_changed`, `idempotency_key` (UQ) |
| `price_current` | `sku_id`, `location_id`, `price`, `updated_at` — `UNIQUE(sku_id, location_id)` |
| `price_history` | `sku_id`, `location_id`, `price`, `run_id`, `recorded_at` — `UNIQUE(sku_id, location_id, run_id)` |
| `cluster` | `id`, `stable_key` (UQ), `label`, `method`, `comparable_group`, `min_price`, `max_price`, `avg_price`, `agent_id`, `is_active` |
| `cluster_member` | `cluster_id`, `sku_id`, `location_id`, `since_run_id` — `UNIQUE(sku_id, location_id)` |
| `cluster_change_log` | `run_id`, `cluster_id`, `change_type` (`created`/`removed`/`range_changed`/`member_moved`), `details` (JSON) |
| `cluster_history` | `run_id`, `cluster_id`, `min_price`, `max_price`, `avg_price`, `member_count`, `recorded_at` — `UNIQUE(run_id, cluster_id)` |
| `retailer` / `retailer_cluster` | `phone` (UQ), `shop_name`, `owner_name`, `pin_code`, `district`, `language`, `preferred_skus`; PK `(retailer_id, cluster_id)` |
| `agent` | `id`, `name`, `phone` (UQ), `active`, `max_concurrent_chats`, `primary_districts` |
| `conversation` / `message` | `retailer_id` (UQ), `agent_id`, `primary_agent_id`, `state`, `is_load_balanced`; `wa_message_id` (UQ), `direction`, `body` |
| `price_alert_log` | `run_id`, `cluster_id`, `retailer_id`, `old_avg_price`, `new_avg_price`, `delta_pct` — `UNIQUE(run_id, cluster_id, retailer_id)` |
| `price_lock` | `retailer_id`, `sku_id`, `location_id`, `locked_price`, `status`, `expires_at` (`30` min TTL) |
| `order` / `order_item` | `order_number` (UQ), `retailer_id`, `price_lock_id`, `status`, `payment_status`, `total`; `sku_id`, `qty`, `unit_price` |
| `payment_transaction` | `order_id`, `amount`, `upi_uri`, `qr_svg`, `utr_number` (UQ), `status`, `verified_by_agent_id` |
| `delivery_route` / `delivery_stop` | `route_code` (UQ), `dark_store_id`, `vehicle_type`, `total_weight_kg`, `total_distance_km`; `order_id` (UQ), `stop_sequence`, `eta_window` |

---

## 4. Setup & Run

### Local Run (Zero-Config SQLite)
```powershell
Copy-Item .env.example .env

# Terminal 1: Backend (auto-creates & seeds 28 SKUs, 4 districts, 100 retailers, 3 agents, 24h runs)
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe scripts\seed_data.py
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000

# Terminal 2: Frontend
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Run tests with `.\.venv\Scripts\python.exe -m pytest` inside `backend/`.

### Supabase PostgreSQL Setup
1. Execute `supabase/migrations/001_initial_schema.sql` in Supabase SQL Editor (creates all tables and enables RLS).
2. Update `.env` with `DATABASE_URL=postgresql+psycopg://postgres.[REF]:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres?sslmode=require`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY`.
3. Run `.\.venv\Scripts\python.exe scripts\seed_data.py`.

### Vercel + GitHub Deployment
- `vercel.json` defines `frontend` (`Vite`) and `backend` (`FastAPI`) under Vercel Services plus an hourly `/api/runs/cron` schedule.
- Connect the GitHub repository in Vercel and configure `DATABASE_URL`, `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `WHATSAPP_*` variables.

### Meta WhatsApp Cloud API Setup
Set `WHATSAPP_MODE=meta`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_ACCESS_TOKEN` in `.env` (plus `OPENAI_API_KEY` for `.ogg` voice-note transcription). Point Meta Webhooks to `https://<domain>/webhook/whatsapp` (`messages` field).

---

## 5. WhatsApp Format & Core APIs

Bot messages follow **Annexure A** (short lines, Hindi/Hinglish default + English option, numbered choices, `Rs.` pricing):

```text
# A1 Onboarding & Rate Query
Bot: Gramik mein swagat hai! Language chunein: 1. Hindi 2. English
Bot: IFFCO DAP 50kg - Rs. 1,350/bag - Stock: Available
     Rate updated: 11:30 AM (Barabanki)
     1. Order karein 2. Aur products 3. Agent se baat karein

# A2 Order, Price Lock & UPI QR
Bot: Kitne bag?
Bot: Cart: IFFCO DAP 50kg x 20 = Rs. 27,000 (Rate locked 30m).
     1. Confirm 2. Edit 3. Cancel
Bot: Order #GRM-1024 place ho gaya. Status ke liye 'status' likhein.
Bot: [UPI QR Image] Scan QR and send 12-digit UTR (or 'cod').

# A3 Cluster Price Alert & A4 Handover
Bot: Rate update - DAP 50kg, Barabanki & Lucknow, Rs. 1,340-1,360
     IFFCO DAP 50kg: Rs. 1,350 -> Rs. 1,420 (+Rs. 70)
     1. Order karein 2. Agent se baat karein
Bot: Aapko Rahul Verma se jod rahe hain. Wo jaldi reply karenge.
```

| Endpoint | Purpose |
| :--- | :--- |
| `GET` / `POST /webhook/whatsapp` | Meta Cloud API challenge verification + signed webhook ingestion |
| `GET /api/clusters`, `/api/clusters/changes`, `/api/clusters/{id}/trend` | Active clusters, diff log, and 24h cluster trend series |
| `POST /api/runs/trigger`, `/api/runs/live-tick`, `/api/runs/upload-csv`, `/api/runs/cron` | Batch, real-time tick, CSV, and scheduled price ingestion |
| `GET /api/console/queue`, `POST /api/console/chats/{id}/reply`, `/payments/{id}/verify` | Agent queue with live cluster context, WhatsApp replies, and UTR verification |
| `GET /api/routes`, `POST /api/routes/{id}/status` | Dark-store Haversine multi-stop dispatch routes |

---

## 6. Done, Not Done, Known Issues & AI Usage

| Status | Details |
| :--- | :--- |
| **Done** | M1–M6 pipeline; all 5 bonus features (24h cluster trends, Devanagari/Hinglish NLU + Sarvam/OpenAI/Gemini fallback, overflow load balancing, Sarvam `saaras:v4`/Whisper STT, 30m price lock); UPI QR + duplicate-UTR guard; dark-store Haversine routing + Leaflet map; Supabase RLS SQL; `vercel.json`; 19 pytest cases. |
| **Not Done (Section 3.3 Out of Scope)** | Live bank/NPCI settlement (uses Sandbox UPI URI `gramik.sandbox@okicici` + agent UTR approval); Meta Business verification; live GPS telematics / external mandi ERP integration. |
| **Known Issues** | Real `.ogg` audio transcription and LLM fallback require `SARVAM_API_KEY` (`deepseekv4.1-flash-1214` + `saaras:v4`), `OPENAI_API_KEY`, or `GEMINI_API_KEY`; on Vercel serverless, `APScheduler` disables (`VERCEL=1`) in favor of `/api/runs/cron` and 5s polling / Supabase Realtime fallback. |
| **Where AI Was Used** | AI coding assistance was used for boilerplate FastAPI/React scaffolding, synthetic UP SKU/retailer seed fixtures, and pytest generation. Clustering math, Hungarian assignment, DB uniqueness constraints, and state-machine transitions were reviewed and verified end-to-end. |
