# Gramik — WhatsApp Price Clusters for B2B Agri-Input Trading

Round 2 take-home build for the **AI/ML Executive** role. Structured directly around Section 6.2 of the assignment brief.

---

## 1. What I Built and Why

A live B2B agri-input pricing, clustering, WhatsApp bot, and human-agent console covering modules **M1–M6** (plus select bonuses and a lean dark-store delivery routing module):

- **M1 — Hourly price feed**: Generates or ingests CSV batches across `28` SKUs × `4` UP dark stores (`Barabanki`, `Lucknow`, `Sitapur`, `Hardoi` = `112` SKU-locations), storing both the latest price (`price_current`) and full history (`price_history`) with `idempotency_key` deduplication so re-runs never duplicate rows.
- **M2 — Price clustering**: Groups comparable SKU-locations dynamically using complete-linkage agglomerative clustering on price level and movement.
- **M3 — Automatic cluster update**: Re-computes clusters after every price run, preserves stable cluster IDs/owners via Hungarian matching, logs `created`, `removed`, `range_changed`, and `member_moved` events to `cluster_change_log`, and saves snapshots to `cluster_history`.
- **M4 — WhatsApp chat for retailers**: Supports Hindi/English onboarding, rate queries, a searchable `SKUs` selector sheet inside the simulator, order cart confirmation, and live `status` tracking — all routed through a Meta Cloud API-compatible webhook (`GET/POST /webhook/whatsapp`).
- **M5 — Price alerts to a cluster**: Detects moves exceeding `ALERT_THRESHOLD_PCT` (`2.0%` default) with cooldown (`ALERT_COOLDOWN_MINUTES=30`) and `UNIQUE(run_id, cluster_id, retailer_id)` anti-spam logging (`price_alert_log`), alerting only subscribed retailers.
- **M6 — Human agent handover**: Each cluster has an assigned agent. Asking for an agent, replying to a price alert, or placing an order (`pending_approval`) surfaces the chat in the inline Agent Desk inside **`Live Demo`** alongside live cluster prices and 24h trends. Replies and order Approve/Reject decisions are sent straight back to WhatsApp.
- **Why this design**:
  - **One FastAPI webhook pipeline**: `POST /api/simulator/whatsapp` wraps simulator messages in the official `MetaWebhookPayload` schema and calls the same `process_whatsapp_payload()` handler used by `POST /webhook/whatsapp` (with HMAC-SHA256 verification and `wa_message_id` dedup). Switching `WHATSAPP_MODE=meta` disables simulator endpoints (`403`) and sends replies via Meta Graph API.
  - **2-tab web console**: **`Live Demo`** (Retailer Phone simulator + inline Agent Desk) and **`Clusters & Feed`** (**Price Clusters**, **Price Runs & CSV**, **Alert Log**, **Dispatch Routes**).
  - **Automated chat, human-gated orders**: Hybrid rules + `rapidfuzz` + optional backend **Sarvam AI** (`deepseekv4.1-flash-1214`) handle rate comparisons and pack-size questions even during handover, keeping agents focused on order approvals and alert escalations.

### Tech Stack (Section 4)

| Layer | Choice | Why |
| :--- | :--- | :--- |
| **Backend & Scheduler** | Python, FastAPI, APScheduler (local) / Vercel Cron (`/api/runs/cron`) | Single lightweight service for webhook, clustering, alerts, routing, and console APIs |
| **Clustering** | `scikit-learn` (Agglomerative), `scipy` (Hungarian assignment) | Bounded intra-cluster spread with stable cluster IDs across hourly runs |
| **NLU** | Rules + `rapidfuzz` + optional Sarvam AI (`deepseekv4.1-flash-1214`) | Fast zero-latency Hindi/Hinglish matching with grounded LLM fallback on backend |
| **Database** | Supabase PostgreSQL (`psycopg3`, pooler + RLS) · SQLite fallback | Production persistence on Vercel + zero-config offline local run |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, Recharts | Clean 2-tab UI with WebSocket live updates + `12s` fallback polling |
| **WhatsApp** | Meta Cloud API webhook schema + built-in simulator | Works identically with simulator or a real Meta test number |

---

## 2. How to Run It

### Local Setup (Zero-Config SQLite)
```powershell
Copy-Item .env.example .env

# Terminal 1: Backend (creates DB + seeds 28 SKUs, 4 UP districts, 3 agents, 100 retailers, 24 hourly runs)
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
- App: `http://localhost:5173`
- Tests (`backend/`): `.\.venv\Scripts\python.exe -m pytest` (`19` tests)
- Production build (`frontend/`): `npm run build`

### Optional: Supabase PostgreSQL + Vercel Deploy
1. Run `supabase/migrations/001_initial_schema.sql` in the Supabase SQL Editor (creates all `19` tables with RLS enabled; `ap-south-1` recommended for India).
2. Set `DATABASE_URL` (Supavisor port `6543` with `?sslmode=require`), `CRON_SECRET`, and optional `SARVAM_API_KEY` / `WHATSAPP_*` variables in Vercel (see `.env.example`).
3. Deploy via Vercel (`vercel.json` serves Vite frontend, FastAPI backend, and hourly `POST /api/runs/cron`).
4. Run `python scripts/seed_data.py` once against your Supabase `DATABASE_URL`.

### Optional: Connect a Meta WhatsApp Cloud API Test Number
Set `WHATSAPP_MODE=meta`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_ACCESS_TOKEN`, then point Meta's webhook callback URL to `https://<your-domain>/webhook/whatsapp` (subscribed to `messages`).

### Core Endpoints
| Endpoint | Purpose |
| :--- | :--- |
| `GET` / `POST /webhook/whatsapp` | Meta Cloud API verification + HMAC-signed webhook |
| `POST /api/simulator/whatsapp` | Simulator input routed through the same webhook pipeline |
| `GET /api/catalog/locations`, `/products`, `/prices/current`, `/prices/history` | UP dark stores, 28 SKUs, live prices, and history |
| `GET /api/clusters`, `/changes`, `/{id}/trend`, `/{id}/retailers` | Active clusters, change log, 24h trend, subscribed retailers |
| `GET /api/runs`, `POST /trigger`, `/upload-csv`, `/cron`, `GET /alerts` | Price runs, trigger/spike, CSV upload, cron, alert log |
| `GET /api/console/agents`, `/queue` | Agents, waiting approvals/handovers, alerts, cluster context |
| `POST /api/console/orders/{order_id}/decision` | Approve/reject order (auto-assigns delivery route on approval) |
| `POST /api/console/chats/{id}/reply`, `/resolve` | Reply to retailer on WhatsApp / return chat to `IDLE` |
| `GET /api/routes`, `POST /api/routes/{route_id}/status` | Dark-store delivery routes + cascade status updates to WhatsApp |

---

## 3. Architecture Diagram

```mermaid
flowchart LR
    Feed["Price Feed<br/>(Hourly Cron / 90s Timer / CSV)"] --> DB[("Supabase Postgres<br/>or SQLite")]
    DB --> Cluster["Clustering Job<br/>(Agglomerative + Hungarian IDs)"]
    Cluster --> Alerts["Alert Service<br/>(≥2% move, no spam)"]
    Alerts --> WA["WhatsApp Simulator<br/>or Meta Cloud API"]
    WA -->|"GET/POST /webhook/whatsapp"| Bot["Rules + rapidfuzz<br/>+ Optional Sarvam AI"]
    Bot --> WA
    Bot -->|"Order Approval / Handover"| Desk["Agent Desk (Live Demo)<br/>Live Prices + 24h Trend"]
    Desk -->|"Approve Order"| Route["Delivery Routing<br/>(Nearest-Neighbor Batch)"]
    Route -->|"Route & ETA"| WA
    Desk --> WA
```

```text
├── backend/
│   ├── app/api/            # catalog, clusters, console, retailers, routes, runs, webhook, ws
│   ├── app/db/             # base.py (pool/NullPool/SQLite), models.py (19 ORM tables)
│   ├── app/schemas/        # api.py, whatsapp.py (Meta Cloud API payload)
│   ├── app/services/       # price_feed, clustering, alerts, nlu, whatsapp_bot, handover, routing, transport
│   ├── scripts/seed_data.py# Idempotent seed script (28 SKUs, 4 districts, 3 agents, 100 retailers, 24 runs)
│   └── tests/              # 19 pytest tests
├── frontend/src/           # App.tsx (Live Demo, Clusters & Feed) + WhatsAppSimulator, AgentConsole, ClustersOps
├── supabase/migrations/    # 001_initial_schema.sql (19 tables + RLS)
└── vercel.json             # Vite + FastAPI + hourly /api/runs/cron
```

---

## 4. Database Tables

Defined in `backend/app/db/models.py` and `supabase/migrations/001_initial_schema.sql` (**19 tables**, all with Row Level Security enabled in Postgres).

### Annexure B Minimum Tables
| Table | Key Fields & Constraints |
| :--- | :--- |
| `product` | `id`, `sku_code` (UQ), `name`, `aliases` (JSON), `category`, `brand`, `pack_size`, `unit`, `comparable_group`, `base_price`, `stock_status` |
| `price_current` | `sku_id`, `location_id`, `price`, `updated_at` — `UNIQUE(sku_id, location_id)` |
| `price_history` | `sku_id`, `location_id`, `price`, `run_id`, `recorded_at` — `UNIQUE(sku_id, location_id, run_id)` |
| `price_run` | `id`, `started_at`, `finished_at`, `source`, `status`, `rows_in`, `rows_changed`, `idempotency_key` (UQ) |
| `cluster` | `id`, `stable_key` (UQ), `label`, `method`, `comparable_group`, `min_price`, `max_price`, `avg_price`, `agent_id`, `is_active`, `updated_at` |
| `cluster_member` | `cluster_id`, `sku_id`, `location_id`, `since_run_id` — `UNIQUE(sku_id, location_id)` |
| `cluster_change_log` | `run_id`, `cluster_id`, `change_type` (`created` / `removed` / `range_changed` / `member_moved`), `details` (JSON), `created_at` |
| `retailer` | `id`, `phone` (UQ), `shop_name`, `owner_name`, `pin_code`, `district`, `language`, `preferred_skus` (JSON), `onboarded` |
| `retailer_cluster` | `retailer_id`, `cluster_id`, `subscribed_at` — PK `(retailer_id, cluster_id)` |
| `agent` | `id`, `name`, `phone` (UQ), `email`, `active`, `primary_districts` (JSON) |
| `conversation` / `message` | `retailer_id` (UQ), `agent_id`, `cluster_id`, `state`, `handover_reason`; `wa_message_id` (UQ), `direction`, `body`, `metadata_json`, `timestamp` |
| `order` / `order_item` | `order_number` (UQ), `retailer_id`, `location_id`, `status`, `total`, `created_at`; `sku_id`, `qty`, `unit_price` |

### Additional Supporting Tables
| Table | Purpose & Key Fields |
| :--- | :--- |
| `location` | UP dark stores (`name`, `district`, `state`, `dark_store_code` UQ, `pin_codes`) |
| `cluster_history` | Per-run snapshots powering the 24h trend chart — `UNIQUE(run_id, cluster_id)` |
| `price_alert_log` | Alert audit log preventing duplicate sends — `UNIQUE(run_id, cluster_id, retailer_id)` |
| `delivery_route` | Hub dispatch batches (`route_code` UQ, `dark_store_id`, `vehicle_type`, `driver_name`, `total_bags`, `total_weight_kg`, `total_distance_km`, `status`) |
| `delivery_stop` | Ordered order stops (`route_id`, `order_id` UQ, `retailer_id`, `stop_sequence`, `pin_code`, `distance_from_prev_km`, `eta_window`, `status`) |

---

## 5. How Clustering Works and How Often It Updates

Raw K-Means across all INR prices mixes unrelated items (e.g., a Rs. 350 pesticide with a Rs. 350 nutrient packet), while static `GROUP BY product` fails to split when one district spikes.

1. **Comparable-group segmentation**: Split `112` SKU-locations (`28` SKUs × `4` UP districts) into `17` comparable product/pack groups (e.g., `DAP_50KG`, `UREA_45KG`, `GLYPHOSATE_1L`).
2. **Complete-linkage agglomerative clustering** (`backend/app/services/clustering.py`):
   Pairwise distance combines current price difference and recent movement (`1`, `3`, `6`, `24` step deltas):
   $$D(i, j) = \alpha \cdot \frac{|p_i - p_j|}{\text{median}(p)} + (1 - \alpha) \cdot \text{mean}_{h \in \{1,3,6,24\}} |\Delta_{i,h} - \Delta_{j,h}|$$
   With defaults `PRICE_WEIGHT_ALPHA=0.70` and `MAX_CLUSTER_SPREAD_PCT=3.5` (`distance_threshold=0.035`), complete linkage caps intra-cluster spread so a diverging district automatically splits into its own cluster.
3. **Number of clusters & stable IDs**: Across `17` groups, active count is **dynamic (typically ~25–32 clusters)**. Between runs, `scipy.optimize.linear_sum_assignment` (Hungarian matching) aligns new clusters with previous ones so `stable_key` and assigned agents stay consistent. Every diff is written to `cluster_change_log`.

**Update frequency**:
- **Production (Vercel)**: Every hour via `POST /api/runs/cron` (`vercel.json`).
- **Local dev**: Every `90` seconds (`FEED_INTERVAL_SECONDS=90`) via APScheduler.
- **On demand**: Clicking **Run Feed**, **Simulate Spike**, uploading a CSV (`POST /api/runs/upload-csv`), or calling `POST /api/clusters/recompute`.

---

## 6. WhatsApp Chat Format Used (Annexure A)

Short lines, Hindi-first (English option in onboarding), numbered choices, prices in `Rs.`:

```text
# A1. Onboarding & Rate Query
Bot: Gramik mein swagat hai! Language chunein: 1. Hindi 2. English
Bot: KRIBHCO DAP 50kg - Rs. 1,468/bag - Stock: Available
     Rate updated: 9:27 PM (Barabanki)
     1. Order karein 2. Aur products 3. Agent se baat karein

# A2. Order (pending agent approval -> auto delivery route on approval)
Bot: Kitne bag?
Bot: Cart: IFFCO DAP 50kg x 10 = Rs. 13,960. 1. Confirm 2. Edit 3. Cancel
Bot: Order #GRM-1027 place ho gaya (Agent approval pending). Status ke liye 'status' likhein.
Agent (Rahul Verma): Order #GRM-1027 approve ho gaya! Total: Rs. 13,960.
     Dispatch: RT-BBK-001 (Stop #2 · Mini Pickup (800kg)) · ETA: Today 4:30-6:00 PM.

# A3. Price Alert to a Cluster
Bot: Rate update - Hybrid Paddy 3kg, All 4 UP Districts, Rs. 993-1,034
     Bayer Arize 6444 Gold Paddy 3kg: Rs. 1,018 -> Rs. 1,022 (+Rs. 4)
     Updated: 9:27 PM IST
     1. Order karein 2. Agent se baat karein

# A4. Handover to a Human Agent
Bot: Aapko Priya Tiwari se jod rahe hain. Wo jaldi reply karenge.
Agent (Priya Tiwari): Namaste Pradeep Pal, aaj ka best rate Rs. 1,010 hai. Kitna chahiye?
```

---

## 7. What Is Done, What Is Not Done, Known Issues

### Done
- **M1–M6 (Must Have)**: Hourly/timer/CSV price feed with history & dedup; dynamic Agglomerative clustering with Hungarian ID matching; automatic re-clustering + change log; Annexure A WhatsApp onboarding, rate queries, `SKUs` selector, orders & `status`; anti-spam cluster price alerts; agent handover & console replies with live cluster prices.
- **Bonus items (Section 3.2)**: **24-hour price trend per cluster** in the Agent Desk; **Hindi / Hinglish understanding beyond fixed keywords** (`rapidfuzz` + optional Sarvam AI backend fallback).
- **Additional added**: **Order Approval gate** (`pending_approval` → Approve/Reject); lean dark-store **Delivery Routing** (`backend/app/services/routing.py`, Haversine nearest-neighbor batching without map tiles, cascading `in_transit` / `completed` WhatsApp notifications).
- **Verification**: `19/19 pytest` passing; `tsc -b && vite build` passing; secrets excluded via `.env.example`.

### Not Done
- **Bonus items not implemented (Section 3.2)**: Agent load balancing, voice-note orders (speech-to-text), and price lock.
- **Out of scope items (Section 3.3)**: Real payments (UPI QR / payment gateway) and production WhatsApp Business verification are not built. *(Note: Delivery routing is listed as out of scope in Section 3.3, but a lightweight dark-store batching module was added for end-to-end demo completeness.)*

### Known Issues
- **Synthetic price feed**: Uses a seeded simulator / CSV uploader rather than a live external mandi ERP feed.
- **Serverless scheduling & live updates**: On Vercel (`VERCEL=1`), APScheduler is disabled in favor of hourly `/api/runs/cron`, and the frontend uses `12s` HTTP polling fallback when WebSockets are unavailable.
- **Supabase cross-region latency**: Querying an `eu-west-1` Supabase database from India adds ~150–200ms RTT per request and can hit transient pooler drops on unstable Wi-Fi (use `ap-south-1` or local SQLite when recording demos).
- **Delivery coordinates**: `routing.py` uses fixed dark-store coordinates plus deterministic pin-code offsets rather than live GPS/road-network routing.
- **AI rate-lookup badge**: Only conversational Sarvam AI fallbacks display the `Gramik AI` badge; Sarvam-routed rate queries use the standard Annexure A1 template without a badge.

---

## 8. Where I Used AI

- **Development assistance**: AI coding tools were used to scaffold FastAPI/React boilerplate, synthetic UP SKU/retailer seed fixtures, pytest tests, and documentation edits. Core clustering math, Hungarian matching, database uniqueness constraints, webhook HMAC/deduplication, state transitions, order approval, and routing logic were reviewed and verified against tests and the live UI.
- **Optional runtime AI**: `backend/app/services/nlu.py` optionally calls **Sarvam AI** (`deepseekv4.1-flash-1214`, backend-only via `SARVAM_API_KEY`) grounded in live district catalog prices for natural Hinglish comparison queries and pack-size clarifications; if `SARVAM_API_KEY` is unset or unreachable, it falls back to offline rules + `rapidfuzz`.
