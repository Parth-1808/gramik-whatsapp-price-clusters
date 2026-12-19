# Gramik — WhatsApp Price Clusters for B2B Agri-Input Trading

A focused, end-to-end system that ingests hourly agri-input prices across Uttar Pradesh dark stores, groups comparable SKU-locations into dynamic price clusters, pushes non-spam WhatsApp alerts when clusters move, lets retailers check rates and place orders inside WhatsApp (Annexure A format), and routes chats directly to each cluster's assigned human sales agent.

| Component | Stack |
| :--- | :--- |
| **API & Scheduler** | Python, FastAPI, APScheduler (local) / Vercel Schedules (`/api/runs/cron`) |
| **Clustering & NLU** | `scikit-learn` (Agglomerative), `scipy` (Hungarian assignment), `rapidfuzz` (Hindi/Hinglish) |
| **Database** | Supabase PostgreSQL (`psycopg3`, Supavisor pooler + RLS) · SQLite zero-config fallback |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, Recharts, WebSocket + 5s polling fallback |
| **WhatsApp** | Meta Cloud API-compatible webhook (`GET/POST /webhook/whatsapp`) + built-in simulator |

---

## 1. Why This Architecture

- **Single FastAPI backend**: Keeps the Meta-compatible webhook, clustering job, scheduler, SQLAlchemy models, and agent console APIs in one small, easy-to-walk-through codebase.
- **Postgres (Supabase) + SQLite fallback**: Persists state cleanly on Vercel via `DATABASE_URL` (`prepare_threshold=None` + `NullPool` for port `6543` Supavisor pooler), while reviewers can run locally offline with zero setup on `sqlite:///./gramik.db`.
- **One webhook pipeline**: `POST /api/simulator/whatsapp` wraps simulator messages in the official `MetaWebhookPayload` schema and routes through the same `process_whatsapp_payload()` handler used by `POST /webhook/whatsapp` (with HMAC-SHA256 verification and `wa_message_id` deduplication). Setting `WHATSAPP_MODE=meta` disables the simulator endpoint and sends text replies via Meta Graph API.
- **Strictly scoped to the brief**: Explicitly excludes Section 3.3 out-of-scope items (real payments/UPI QR, production Meta verification, delivery routing) so every table, endpoint, and screen maps directly to M1–M6 plus 2 focused bonuses.

```mermaid
flowchart LR
    Feed["Price Feed<br/>(Hourly Cron / 90s Timer / CSV)"] --> DB[("Supabase Postgres<br/>or SQLite")]
    DB --> Cluster["Clustering Job<br/>(Agglomerative + Hungarian IDs)"]
    Cluster --> Alerts["Alert Service<br/>(≥2% move, no spam)"]
    Alerts --> WA["WhatsApp Simulator<br/>or Meta Cloud API"]
    WA -->|"GET/POST /webhook/whatsapp"| Bot["Hinglish NLU + Bot<br/>(Annexure A1–A4)"]
    Bot --> WA
    Bot -->|"Handover"| Desk["Agent Desk Console<br/>(Live Prices + 24h Trend)"]
    Desk --> WA
```

### Repository Layout
```text
├── backend/
│   ├── app/
│   │   ├── api/            # catalog, clusters, console, retailers, runs, webhook, ws
│   │   ├── db/             # base.py (Postgres/SQLite), models.py (17 ORM tables)
│   │   ├── schemas/        # api.py, whatsapp.py (Meta Cloud API schema)
│   │   └── services/       # price_feed, clustering, alerts, nlu, whatsapp_bot, handover, transport
│   ├── scripts/seed_data.py# Idempotent seed: 28 SKUs, 4 UP districts, 3 agents, 100 retailers, 24 hourly runs
│   └── tests/              # pytest suite covering M1–M6, webhook HMAC/dedup, cron, Annexure A
├── frontend/src/
│   ├── App.tsx             # Header + Live Demo / Agent Desk / Clusters & Feed views
│   └── components/         # WhatsAppSimulator, AgentConsole, ClustersOps
├── supabase/migrations/    # 001_initial_schema.sql (Postgres DDL + RLS)
└── vercel.json             # Vercel Services (Vite + FastAPI) + hourly /api/runs/cron
```

---

## 2. How Clustering Works & Update Cadence

Raw K-Means across all INR prices mixes unrelated products (e.g., a ₹350 pesticide bottle with a ₹350 micronutrient packet), while static `GROUP BY product` misses district price spikes and member migrations.

1. **Comparable-group segmentation**: Partition all `112` SKU-locations (`28` SKUs × `4` UP districts) into `17` comparable product/pack groups (e.g., `DAP_50KG`, `UREA_45KG`, `GLYPHOSATE_1L`).
2. **Complete-linkage agglomerative clustering** (`backend/app/services/clustering.py`):
   Pairwise distance blends current price level and recent movement (`1`, `3`, `6`, `24` step relative deltas):
   $$D(i, j) = \alpha \cdot \frac{|p_i - p_j|}{\text{median}(p)} + (1 - \alpha) \cdot \text{mean}_{h \in \{1,3,6,24\}} |\Delta_{i,h} - \Delta_{j,h}|$$
   Defaults: $\alpha = 0.70$, `distance_threshold = 0.035` (`3.5%` max spread). Complete linkage strictly bounds intra-cluster spread, so a district spike automatically splits into a separate cluster.
3. **Dynamic cluster count & stable IDs**: Across `17` groups, prices typically settle into **~25–32 active clusters** (1 shared cluster when districts move together, splitting into 2+ when a district diverges). `scipy.optimize.linear_sum_assignment` (Hungarian matching) matches new and previous clusters by Jaccard overlap + average price proximity so cluster IDs and assigned agents remain stable across runs. Every `created`, `removed`, `range_changed`, and `member_moved` event is written to `cluster_change_log`.

**Update frequency**: Runs automatically after every hourly price batch (`POST /api/runs/cron` in production via Vercel Schedules, every `FEED_INTERVAL_SECONDS=90` locally via APScheduler), and on demand via **Run Feed**, **Simulate Spike**, or CSV upload.

---

## 3. Database Tables (17 Tables)

Defined in `backend/app/db/models.py` and `supabase/migrations/001_initial_schema.sql` (Annexure B + `location`, `cluster_history`, `price_alert_log`):

| Table | Key Fields & Constraints |
| :--- | :--- |
| `product` | `id`, `sku_code` (UQ), `name`, `aliases` (JSON), `category`, `brand`, `pack_size`, `unit`, `comparable_group`, `base_price` |
| `location` | `id`, `name`, `district`, `state`, `dark_store_code` (UQ), `pin_codes` (JSON) |
| `price_run` | `id`, `started_at`, `finished_at`, `source`, `status`, `rows_in`, `rows_changed`, `idempotency_key` (UQ) |
| `price_current` | `sku_id`, `location_id`, `price`, `updated_at` — `UNIQUE(sku_id, location_id)` |
| `price_history` | `sku_id`, `location_id`, `price`, `run_id`, `recorded_at` — `UNIQUE(sku_id, location_id, run_id)` |
| `agent` | `id`, `name`, `phone` (UQ), `email`, `active`, `primary_districts` (JSON) |
| `cluster` | `id`, `stable_key` (UQ), `label`, `method`, `comparable_group`, `min_price`, `max_price`, `avg_price`, `agent_id`, `is_active` |
| `cluster_member` | `cluster_id`, `sku_id`, `location_id`, `since_run_id` — `UNIQUE(sku_id, location_id)` |
| `cluster_change_log` | `run_id`, `cluster_id`, `change_type` (`created`/`removed`/`range_changed`/`member_moved`), `details` (JSON) |
| `cluster_history` | `run_id`, `cluster_id`, `min_price`, `max_price`, `avg_price`, `member_count`, `recorded_at` — `UNIQUE(run_id, cluster_id)` |
| `retailer` / `retailer_cluster` | `phone` (UQ), `shop_name`, `owner_name`, `pin_code`, `district`, `language`, `preferred_skus`; PK `(retailer_id, cluster_id)` |
| `conversation` / `message` | `retailer_id` (UQ), `agent_id`, `cluster_id`, `state`, `handover_reason`; `wa_message_id` (UQ), `direction`, `body` |
| `price_alert_log` | `run_id`, `cluster_id`, `retailer_id`, `old_avg_price`, `new_avg_price`, `delta_pct` — `UNIQUE(run_id, cluster_id, retailer_id)` |
| `order` / `order_item` | `order_number` (UQ), `retailer_id`, `location_id`, `status`, `total`; `sku_id`, `qty`, `unit_price` |

---

## 4. Quick Start

### Local (Zero-Config SQLite)
```powershell
Copy-Item .env.example .env

# Terminal 1: Backend (auto-creates & seeds 28 SKUs, 4 districts, 100 retailers, 3 agents, 24 runs)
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
Open `http://localhost:5173`. Run tests inside `backend/` with `.\.venv\Scripts\python.exe -m pytest`.

### Deploy (Supabase PostgreSQL + Vercel)
1. Execute `supabase/migrations/001_initial_schema.sql` in the Supabase SQL Editor (creates all 17 tables with RLS enabled).
2. Set `DATABASE_URL` (Supavisor pooler port `6543` with `?sslmode=require`), `CRON_SECRET`, and optional `WHATSAPP_*` variables in Vercel project settings.
3. Deploy the repo via Vercel — `vercel.json` serves the Vite frontend, FastAPI backend, and hourly `POST /api/runs/cron` schedule.
4. Run `python scripts/seed_data.py` once against the Supabase `DATABASE_URL`.

### Connect a Live Meta WhatsApp Test Number (Optional)
Set `WHATSAPP_MODE=meta`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_ACCESS_TOKEN` in `.env` (or Vercel env vars), then point the Meta webhook callback to `https://<your-domain>/webhook/whatsapp` (subscribed to `messages`). When `WHATSAPP_MODE=meta`, simulator routes return `403`.

### Core API Endpoints
| Endpoint | Purpose |
| :--- | :--- |
| `GET` / `POST /webhook/whatsapp` | Meta Cloud API verification challenge + signed webhook handler |
| `POST /api/simulator/whatsapp` | Local simulator wrapper feeding the same webhook pipeline |
| `GET /api/catalog/locations`, `/products`, `/prices/current`, `/prices/history` | UP dark stores, 28 SKUs, current prices, and full price history |
| `GET /api/clusters`, `/api/clusters/changes`, `/api/clusters/{id}/trend` | Active clusters, change log, and 24h trend series |
| `GET /api/runs`, `POST /api/runs/trigger`, `/upload-csv`, `/cron` | Price run history, manual trigger/spike, CSV batch ingest, hourly cron |
| `GET /api/runs/alerts` | Anti-spam price alert audit log |
| `GET /api/console/agents`, `/queue`, `POST /chats/{id}/reply`, `/resolve` | Agent queue with live cluster context, replies to WhatsApp, resolve |

---

## 5. WhatsApp Chat Format (Annexure A)

Short lines, Hindi-first (English option during onboarding), numbered choices, prices in `Rs.`:

```text
# A1 Onboarding & Rate Query
Bot: Gramik mein swagat hai! Language chunein: 1. Hindi 2. English
Bot: IFFCO DAP 50kg - Rs. 1,350/bag - Stock: Available
     Rate updated: 11:30 AM (Barabanki)
     1. Order karein 2. Aur products 3. Agent se baat karein

# A2 Order
Bot: Kitne bag?
Bot: Cart: IFFCO DAP 50kg x 20 = Rs. 27,000. 1. Confirm 2. Edit 3. Cancel
Bot: Order #GRM-1024 place ho gaya. Status ke liye 'status' likhein.

# A3 Cluster Price Alert & A4 Handover
Bot: Rate update - DAP 50kg, Barabanki & Lucknow, Rs. 1,340-1,360
     IFFCO DAP 50kg: Rs. 1,350 -> Rs. 1,420 (+Rs. 70)
     Updated: 11:30 AM IST
     1. Order karein 2. Agent se baat karein
Bot: Aapko Rahul Verma se jod rahe hain. Wo jaldi reply karenge.
```

---

## 6. Status, Known Issues & AI Disclosure

| Area | Details |
| :--- | :--- |
| **Done** | M1–M6 complete end-to-end; 2 working bonus items (**24h cluster trend chart** in Agent Desk, **Hindi/Devanagari + fuzzy Hinglish NLU** via `rapidfuzz`); Meta-compatible webhook + HMAC + dedup; idempotent batch/CSV/cron ingestion; Supabase SQL migration with RLS; `vercel.json`; **18/18 pytest passing** & clean `tsc -b && vite build`. |
| **Not Done (Out of Scope §3.3 / Optional)** | Real payments/UPI QR, Meta Business verification, delivery routing; optional voice-note STT, LLM fallback, load balancing, and price lock were intentionally excluded to keep the core build rock-solid and easy to walk through. |
| **Known Issues** | On Vercel serverless, APScheduler is disabled (`VERCEL=1`) in favor of `/api/runs/cron` and 5s HTTP polling fallback instead of long-lived WebSockets. Price feed uses a realistic synthetic simulator rather than an external live mandi ERP feed. |
| **Where AI Was Used** | AI coding assistance helped scaffold FastAPI/React boilerplate, synthetic UP SKU/retailer seed fixtures, and pytest tests, and later helped simplify out-of-scope modules. Clustering logic, Hungarian ID matching, DB uniqueness constraints, webhook idempotency, and Annexure A state transitions were reviewed and verified end-to-end. |
