# Gramik · WhatsApp Price Clusters for B2B Agri-Input Trading

A production-oriented B2B agri-input pricing, clustering, WhatsApp commerce, and human agent handover platform built for Uttar Pradesh retailers and dark-store operations.

---

## 1. What We Built & Why

Agri-input rates (fertilisers, seeds, crop protection, nutrition) shift throughout the day by brand, pack size, and district dark-store supply. Sending rates manually over individual chats leaves retailers with stale quotes and overloads sales teams.

This system solves that end-to-end:
1. **M1 — Idempotent Price Feed & Real-Time Stream**: Runs periodic reconciliation batches (`FEED_INTERVAL_SECONDS`, `3600s` in production / `90s` in demo) **plus** a continuous real-time market ticker (`LIVE_TICK_INTERVAL_SECONDS=15`) and push webhook (`POST /api/runs/live-tick`) with monotonic timestamp ordering and `UNIQUE(sku_id, location_id, run_id)` deduplication.
2. **M2 & M3 — Domain-Aware ML Price Clustering + Diff Log**: Groups SKU-location prices by comparable agronomic market and clusters them by **current price band + 24h co-movement** using Complete-Linkage Agglomerative Clustering, preserving persistent cluster IDs across runs via **Hungarian (`linear_sum_assignment`) matching** and logging `created`, `removed`, `range_changed`, and `member_moved` events.
3. **M4 — Annexure-A WhatsApp Bot + Bonus NLU, STT & Price Lock**: Implements onboarding, live rate queries, cart/order confirmation, and status tracking over an **official Meta WhatsApp Cloud API webhook contract** (`GET/POST /webhook/whatsapp` with HMAC-SHA256 verification and `wa_message_id` idempotency) alongside a built-in WhatsApp Mobile Simulator.
4. **M5 — Non-Spam Cluster Price Alerts**: Fires targeted Annexure-A3 updates only to retailers subscribed to clusters whose average price crossed `ALERT_THRESHOLD_PCT` (`2.0%`), enforced by `UNIQUE(run_id, cluster_id, retailer_id)` and anti-flapping cooldown hysteresis (`ALERT_COOLDOWN_MINUTES=30`).
5. **M6 — Human Agent Handover + Load Balancing**: Routes agent requests, price-alert replies, UTR checks, and repeated bot fallbacks to the cluster's owning sales agent—automatically overflowing to the least-loaded active colleague when `MAX_ACTIVE_CHATS_PER_AGENT` (`4`) is reached.
6. **Sandbox Extensions (Per Section 3.3 Guardrails)**:
   - **Sandbox UPI QR & 12-Digit UTR Verification**: Generates scannable NPCI UPI SVG QR codes for exact order totals, guards against duplicate UTR reuse (`UNIQUE(utr_number)`), and lets agents verify/reject UTRs from the console.
   - **Simulated Dark-Store Delivery Routing**: Matches orders to UP dark stores (`Barabanki`, `Lucknow`, `Sitapur`, `Hardoi`), batches into morning/afternoon slots, sequences stops via nearest-neighbor Haversine distance, selects vehicle class (`E-Cart` / `Tata Ace` / `Bolero Pickup`), and computes ETAs.

---

## 2. Architecture

```mermaid
flowchart LR
    FEED["Hourly Reconciliation + Real-Time Live Ticks<br/>(APScheduler + POST /api/runs/live-tick + CSV)"] -->|Idempotent Write| DB[("Supabase PostgreSQL<br/>(or Local SQLite)")]
    DB -->|M2 + M3| CLUST["ML Clustering Engine<br/>(Market Grouping + Agglomerative + Hungarian IDs)"]
    CLUST -->|Sync Subscriptions & Diffs| DB
    CLUST -->|M5 Threshold + Cooldown| ALERTS["Non-Spam Alert Dispatcher"]
    ALERTS -->|Meta Cloud API / Simulator| WA["WhatsApp Mobile UI / Meta API"]
    WA -->|"GET/POST /webhook/whatsapp<br/>(HMAC + wa_message_id Dedup)"| BOT["Hinglish NLU + Voice STT +<br/>Annexure A Bot + Price Lock"]
    BOT -->|UPI QR / Status / Auto Reply| WA
    BOT -->|M6 Escalation + Load Balance| CONSOLE["Human Agent Web Console<br/>(24h Trends + UTR Verify + Reply)"]
    CONSOLE -->|Outbound Reply + Dispatch| WA
```

### Tech Stack & Why
- **Backend (`Python 3.14` + `FastAPI` + `APScheduler`)**: Keeps REST APIs, Meta webhook handling, `scikit-learn`/`scipy` ML clustering, and scheduled/streaming jobs in one cohesive, strictly typed service with minimal latency.
- **ML & NLU (`scikit-learn` + `scipy` + `numpy` + `rapidfuzz`)**: Deterministic, interpretable Agglomerative clustering, Hungarian ID matching, and offline Hindi/Hinglish fuzzy SKU matching with optional OpenAI/Gemini enhancement.
- **Database (`Supabase PostgreSQL` + `SQLAlchemy 2.0` + `Alembic` + `SQLite` fallback)**: Supavisor-safe Postgres (`psycopg3`, `prepare_threshold=None`, `NullPool`, RLS enabled in `supabase/migrations/001_initial_schema.sql`) for production & Vercel, with zero-config SQLite for instant offline review.
- **Frontend (`React 18` + `TypeScript` + `Vite` + `Tailwind v4` + `Recharts`)**: Lightweight real-time operator console and WhatsApp simulator connected via `/ws/live`, Supabase Realtime, and serverless polling fallback.

---

## 3. Quick Start (Run Locally in Minutes)

### Prerequisites
- Python `>=3.11` and Node.js `>=20`

### Option A: Local Zero-Config Run (SQLite default, auto-seeds on boot)
```powershell
# 1. Configure environment
Copy-Item .env.example .env

# 2. Backend setup & seed (28 SKUs, 4 UP districts, 100 retailers, 3 agents, 24 hourly runs)
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe scripts\seed_data.py
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000

# 3. In a second terminal, start the React Console + WhatsApp Simulator
cd frontend
npm install
npm run dev
```
Open **http://localhost:5173** — default view is **Split Demo** (WhatsApp Simulator on the left, Human Agent Console on the right).

### Option B: Connect Supabase PostgreSQL
1. Run `supabase/migrations/001_initial_schema.sql` in your Supabase SQL Editor (or run `alembic upgrade head` inside `backend/`).
2. Set `DATABASE_URL=postgresql+psycopg://postgres.[REF]:[PASS]@aws-0-...pooler.supabase.com:6543/postgres?sslmode=require` (plus optional `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) in `.env`.
3. Run `python scripts/seed_data.py` and start `uvicorn app.main:app`.

### Option C: Live Meta WhatsApp Cloud API Mode
Set in `.env`:
- `WHATSAPP_MODE=meta`
- `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`
- Point your Meta App Webhook Callback URL to `https://<your-domain>/webhook/whatsapp` (and subscribe to `messages`). QR images upload via Meta Media API as PNG, and voice notes download `.ogg` audio for Whisper/Gemini transcription.

### Option D: Docker Compose or Vercel Deployment
- **Docker**: `Copy-Item .env.example .env; docker compose up --build`
- **Vercel + Supabase**: Import the GitHub repo in Vercel (`vercel.json` uses Vercel Services to deploy `frontend/` + `backend/` + hourly `/api/runs/cron` schedule), add `DATABASE_URL`, `CRON_SECRET`, and optional `SUPABASE_*` / `WHATSAPP_*` environment variables in Vercel Project Settings.

### Run Automated Tests
```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest
```

---

## 4. Database Tables

All Annexure-B tables plus production extensions (defined in `backend/app/db/models.py` and `supabase/migrations/001_initial_schema.sql`):

| Table | Purpose | Key Constraints / Fields |
| :--- | :--- | :--- |
| `product` | 28 UP agri-input SKUs | `sku_code` (unique), `aliases` (Hindi/Hinglish), `pack_weight_kg`, `comparable_group` |
| `location` | 4 UP dark stores (`Barabanki`, `Lucknow`, `Sitapur`, `Hardoi`) | `dark_store_code` (unique), `pin_codes`, `lat`, `lng` |
| `price_run` | Batch / live-tick run audit | `idempotency_key` (unique), `source`, `status`, `rows_in`, `rows_changed` |
| `price_current` | Latest price per SKU-location | `UNIQUE(sku_id, location_id)` |
| `price_history` | Append-only historical prices | `UNIQUE(sku_id, location_id, run_id)` (prevents duplicate history on re-runs) |
| `cluster` | Active dynamic price clusters | `stable_key`, `label`, `method`, `min_price`, `max_price`, `avg_price`, `agent_id` |
| `cluster_member` | Active SKU-location membership | `UNIQUE(sku_id, location_id)` (every pair belongs to 1 cluster) |
| `cluster_change_log` | Cluster lifecycle diffs | `change_type` (`created` / `removed` / `range_changed` / `member_moved`), `details` |
| `cluster_history` | 24h min/avg/max trend snapshots | `UNIQUE(run_id, cluster_id)` |
| `retailer` | 100 UP retailers | `phone` (unique), `shop_name`, `pin_code`, `district`, `language`, `preferred_skus` |
| `retailer_cluster` | Retailer-to-cluster subscriptions | PK `(retailer_id, cluster_id)` |
| `agent` | 3 human sales agents | `phone` (unique), `active`, `max_concurrent_chats`, `primary_districts` |
| `conversation` / `message` | Chat state machine & message log | `wa_message_id` (unique), `state`, `direction`, `is_load_balanced`, `metadata_json` |
| `price_alert_log` | Non-spam M5 alert ledger | `UNIQUE(run_id, cluster_id, retailer_id)` |
| `price_lock` | 30-min quoted rate lock | `locked_price`, `status`, `expires_at` |
| `order` / `order_item` | Confirmed orders & line items | `order_number` (unique), `price_lock_id`, `payment_status`, `total` |
| `payment_transaction` | Sandbox UPI QR + UTR verification | `utr_number` (unique when set), `upi_uri`, `qr_svg`, `status` |
| `delivery_route` / `delivery_stop` | Dark-store multi-stop routes | `route_code`, `vehicle_type`, `total_weight_kg`, `stop_sequence`, `eta_window` |

---

## 5. How Clustering Works & Update Cadence

Why not global K-Means on raw INR prices? A Rs. 350 herbicide and a Rs. 350 micronutrient packet serve unrelated farm needs, while static `GROUP BY product` fails to separate districts experiencing supply spikes.

**Two-Stage Pipeline (`backend/app/services/clustering.py`)**:
1. **Market Segmentation**: Partition SKU-locations by `comparable_group` (e.g., `DAP_50KG`, `UREA_45KG`, `GLYPHOSATE_1L`).
2. **Weighted Complete-Linkage Agglomerative Clustering**:
   For each pair $(i, j)$ in a market group, compute pairwise distance:
   $$D(i, j) = \alpha \cdot \frac{|p_i - p_j|}{\text{median}(p)} + (1 - \alpha) \cdot \text{mean}_{h \in \{1,3,6,24\}} |\Delta_{i,h} - \Delta_{j,h}|$$
   with $\alpha = 0.70$ (`PRICE_WEIGHT_ALPHA`) and `distance_threshold = 0.035` (`MAX_CLUSTER_SPREAD_PCT = 3.5%`). Complete linkage guarantees every member in a cluster sits within the bounded price/co-movement band.
3. **Hungarian ID Matching (`linear_sum_assignment`)**: Matches old and new clusters by Jaccard member overlap + price proximity so cluster IDs and agent ownership remain stable across runs; only genuine splits, merges, or price band shifts appear in `cluster_change_log`.
4. **Update Frequency**:
   - **Full recomputation** after every hourly/scheduled batch (`FEED_INTERVAL_SECONDS`) and manual/CSV run.
   - **Scoped sub-second recomputation** on real-time market ticks (`LIVE_TICK_INTERVAL_SECONDS=15` or `POST /api/runs/live-tick`), recomputing only the affected `comparable_group`.

---

## 6. WhatsApp Chat Format (Annexure A)

All bot messages keep lines short for low-end phones, Hindi-first (Hinglish default + English option), numbered actions, and prices in `Rs.`:
- **Onboarding (A1)**: `Gramik mein swagat hai! Language chunein: 1. Hindi 2. English` → shop name → 6-digit UP PIN code (auto-links district dark store & clusters).
- **Rate Query (A1)**: `IFFCO DAP 50kg - Rs. 1,350/bag - Stock: Available` / `Rate updated: 11:30 AM (Barabanki)` / `1. Order karein 2. Aur products 3. Agent se baat karein`.
- **Order + Lock + QR (A2)**: `Kitne bag?` → `Cart: IFFCO DAP 50kg x 20 = Rs. 27,000 (Rate locked 30m). 1. Confirm 2. Edit 3. Cancel` → `Order #GRM-1024 place ho gaya. Status ke liye 'status' likhein.` + inline Sandbox UPI QR & UTR prompt.
- **Cluster Price Alert (A3)**: `Rate update - [cluster label]` / `[SKU]: Rs. [old] -> Rs. [new] ([+/- Rs.])` / `1. Order karein 2. Agent se baat karein`.
- **Handover (A4)**: `Aapko [agent name] se jod rahe hain. Wo jaldi reply karenge.`

---

## 7. What Is Done, What Is Not Done & Known Issues

- **What is done**:
  - Full M1–M6 pipeline (idempotent hourly + real-time price stream, two-stage Agglomerative + Hungarian clustering, change log, Annexure-A WhatsApp bot over Meta webhook + simulator, non-spam threshold/cooldown alerts, cluster agent handover).
  - All 5 Section 3.2 bonus items (24h cluster trend charts, Devanagari/Hinglish fuzzy NLU + optional LLM fallback, overflow load balancing, voice-note STT ordering, 30-min price lock).
  - Sandbox UPI QR (SVG in UI, PNG upload in Meta API) + 12-digit UTR verification with duplicate-UTR check, Dark-Store multi-stop Haversine delivery routing, Supabase RLS SQL migration, `vercel.json` deployment config, and 18 passing pytest cases.
- **What is not done (out of scope / intentionally simulated per Section 3.3)**:
  - Live bank/NPCI settlement (uses Sandbox UPI URI `gramik.sandbox@okicici` + agent/manual UTR verification).
  - Production Meta WhatsApp Business verification (built for Meta Cloud API test number + webhook).
  - Live GPS fleet tracking / external mandi ERP feeds (uses simulated dark-store coordinates + simulated/CSV price feeds).
- **Known issues**:
  - Voice-note `.ogg` audio transcription from real WhatsApp phones requires setting `OPENAI_API_KEY` or `GEMINI_API_KEY` in `.env` (simulator voice presets use transcript hints offline).
  - On serverless Vercel deployments, in-process APScheduler is disabled (`VERCEL=1`); hourly price runs execute via Vercel Schedules (`/api/runs/cron`) and live UI updates use 5s polling / Supabase Realtime rather than persistent WebSockets.

---

## 8. Where AI Was Used

AI coding tools were used to accelerate boilerplate generation (FastAPI route scaffolding, React/Tailwind UI components, initial seed fixture data, and pytest test scaffolding). All clustering math, Hungarian matching, state-machine transitions, database constraints, and API contracts were reviewed, tested, and verified locally.
