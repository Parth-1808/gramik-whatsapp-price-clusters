-- ==============================================================================
-- Gramik WhatsApp Price Clusters — Supabase PostgreSQL Initial Schema
-- Matches backend/app/db/models.py (19 tables: Annexure B + 24h trend + alert log + delivery routing)
-- ==============================================================================

CREATE TABLE product (
    id SERIAL PRIMARY KEY,
    sku_code VARCHAR(40) NOT NULL UNIQUE,
    name VARCHAR(160) NOT NULL,
    aliases JSON NOT NULL DEFAULT '[]'::json,
    category VARCHAR(60) NOT NULL,
    brand VARCHAR(80) NOT NULL,
    pack_size DOUBLE PRECISION NOT NULL,
    unit VARCHAR(20) NOT NULL,
    comparable_group VARCHAR(80) NOT NULL,
    base_price NUMERIC(10, 2) NOT NULL,
    stock_status VARCHAR(30) NOT NULL DEFAULT 'Available'
);
CREATE INDEX ix_product_category ON product (category);
CREATE INDEX ix_product_comparable_group ON product (comparable_group);

CREATE TABLE location (
    id SERIAL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    district VARCHAR(80) NOT NULL,
    state VARCHAR(80) NOT NULL DEFAULT 'Uttar Pradesh',
    dark_store_code VARCHAR(30) NOT NULL UNIQUE,
    pin_codes JSON NOT NULL DEFAULT '[]'::json
);
CREATE INDEX ix_location_district ON location (district);

CREATE TABLE price_run (
    id SERIAL PRIMARY KEY,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL,
    finished_at TIMESTAMP WITH TIME ZONE,
    source VARCHAR(40) NOT NULL DEFAULT 'simulator',
    status VARCHAR(30) NOT NULL DEFAULT 'running',
    rows_in INTEGER NOT NULL DEFAULT 0,
    rows_changed INTEGER NOT NULL DEFAULT 0,
    idempotency_key VARCHAR(120) NOT NULL UNIQUE,
    error_message TEXT
);

CREATE TABLE price_current (
    id SERIAL PRIMARY KEY,
    sku_id INTEGER NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES location (id) ON DELETE CASCADE,
    price NUMERIC(10, 2) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uq_price_current_sku_loc UNIQUE (sku_id, location_id)
);
CREATE INDEX ix_price_current_sku_id ON price_current (sku_id);
CREATE INDEX ix_price_current_location_id ON price_current (location_id);

CREATE TABLE price_history (
    id SERIAL PRIMARY KEY,
    sku_id INTEGER NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES location (id) ON DELETE CASCADE,
    price NUMERIC(10, 2) NOT NULL,
    run_id INTEGER NOT NULL REFERENCES price_run (id) ON DELETE CASCADE,
    recorded_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uq_price_history_sku_loc_run UNIQUE (sku_id, location_id, run_id)
);
CREATE INDEX ix_price_history_run_id ON price_history (run_id);
CREATE INDEX ix_price_history_sku_loc_time ON price_history (sku_id, location_id, recorded_at);

CREATE TABLE agent (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    phone VARCHAR(30) NOT NULL UNIQUE,
    email VARCHAR(120) NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    primary_districts JSON NOT NULL DEFAULT '[]'::json
);

CREATE TABLE cluster (
    id SERIAL PRIMARY KEY,
    stable_key VARCHAR(120) NOT NULL UNIQUE,
    label VARCHAR(220) NOT NULL,
    method VARCHAR(80) NOT NULL,
    comparable_group VARCHAR(80) NOT NULL,
    min_price NUMERIC(10, 2) NOT NULL,
    max_price NUMERIC(10, 2) NOT NULL,
    avg_price NUMERIC(10, 2) NOT NULL,
    agent_id INTEGER NOT NULL REFERENCES agent (id),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_cluster_comparable_group ON cluster (comparable_group);
CREATE INDEX ix_cluster_agent_id ON cluster (agent_id);
CREATE INDEX ix_cluster_is_active ON cluster (is_active);

CREATE TABLE cluster_member (
    id SERIAL PRIMARY KEY,
    cluster_id INTEGER NOT NULL REFERENCES cluster (id) ON DELETE CASCADE,
    sku_id INTEGER NOT NULL REFERENCES product (id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES location (id) ON DELETE CASCADE,
    since_run_id INTEGER NOT NULL REFERENCES price_run (id),
    CONSTRAINT uq_cluster_member_sku_loc UNIQUE (sku_id, location_id)
);
CREATE INDEX ix_cluster_member_cluster_id ON cluster_member (cluster_id);

CREATE TABLE cluster_change_log (
    id SERIAL PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES price_run (id) ON DELETE CASCADE,
    cluster_id INTEGER REFERENCES cluster (id) ON DELETE SET NULL,
    change_type VARCHAR(40) NOT NULL,
    details JSON NOT NULL DEFAULT '{}'::json,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_cluster_change_log_run_id ON cluster_change_log (run_id);
CREATE INDEX ix_cluster_change_log_cluster_id ON cluster_change_log (cluster_id);
CREATE INDEX ix_cluster_change_log_change_type ON cluster_change_log (change_type);

CREATE TABLE cluster_history (
    id SERIAL PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES price_run (id) ON DELETE CASCADE,
    cluster_id INTEGER NOT NULL REFERENCES cluster (id) ON DELETE CASCADE,
    min_price NUMERIC(10, 2) NOT NULL,
    max_price NUMERIC(10, 2) NOT NULL,
    avg_price NUMERIC(10, 2) NOT NULL,
    member_count INTEGER NOT NULL DEFAULT 0,
    recorded_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uq_cluster_history_run_cluster UNIQUE (run_id, cluster_id)
);
CREATE INDEX ix_cluster_history_run_id ON cluster_history (run_id);
CREATE INDEX ix_cluster_history_cluster_id ON cluster_history (cluster_id);

CREATE TABLE retailer (
    id SERIAL PRIMARY KEY,
    phone VARCHAR(30) NOT NULL UNIQUE,
    shop_name VARCHAR(160) NOT NULL DEFAULT '',
    owner_name VARCHAR(120) NOT NULL DEFAULT '',
    pin_code VARCHAR(12) NOT NULL DEFAULT '',
    district VARCHAR(80) NOT NULL DEFAULT '',
    language VARCHAR(10) NOT NULL DEFAULT 'hi',
    preferred_skus JSON NOT NULL DEFAULT '[]'::json,
    onboarded BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_retailer_district ON retailer (district);

CREATE TABLE retailer_cluster (
    retailer_id INTEGER NOT NULL REFERENCES retailer (id) ON DELETE CASCADE,
    cluster_id INTEGER NOT NULL REFERENCES cluster (id) ON DELETE CASCADE,
    subscribed_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (retailer_id, cluster_id)
);

CREATE TABLE conversation (
    id SERIAL PRIMARY KEY,
    retailer_id INTEGER NOT NULL UNIQUE REFERENCES retailer (id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agent (id) ON DELETE SET NULL,
    cluster_id INTEGER REFERENCES cluster (id) ON DELETE SET NULL,
    state VARCHAR(40) NOT NULL DEFAULT 'NEW',
    handover_reason VARCHAR(160),
    context_json JSON NOT NULL DEFAULT '{}'::json,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_conversation_agent_id ON conversation (agent_id);
CREATE INDEX ix_conversation_state ON conversation (state);

CREATE TABLE message (
    id SERIAL PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    retailer_id INTEGER NOT NULL REFERENCES retailer (id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agent (id) ON DELETE SET NULL,
    state VARCHAR(40) NOT NULL,
    direction VARCHAR(30) NOT NULL,
    msg_type VARCHAR(30) NOT NULL DEFAULT 'text',
    body TEXT NOT NULL,
    wa_message_id VARCHAR(120) NOT NULL UNIQUE,
    metadata_json JSON NOT NULL DEFAULT '{}'::json,
    timestamp TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_message_conversation_id ON message (conversation_id);
CREATE INDEX ix_message_retailer_id ON message (retailer_id);
CREATE INDEX ix_message_timestamp ON message (timestamp);

CREATE TABLE price_alert_log (
    id SERIAL PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES price_run (id) ON DELETE CASCADE,
    cluster_id INTEGER NOT NULL REFERENCES cluster (id) ON DELETE CASCADE,
    retailer_id INTEGER NOT NULL REFERENCES retailer (id) ON DELETE CASCADE,
    old_avg_price NUMERIC(10, 2) NOT NULL,
    new_avg_price NUMERIC(10, 2) NOT NULL,
    delta_pct DOUBLE PRECISION NOT NULL,
    message_id INTEGER REFERENCES message (id) ON DELETE SET NULL,
    sent_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uq_alert_run_cluster_retailer UNIQUE (run_id, cluster_id, retailer_id)
);
CREATE INDEX ix_price_alert_log_run_id ON price_alert_log (run_id);
CREATE INDEX ix_price_alert_log_cluster_id ON price_alert_log (cluster_id);
CREATE INDEX ix_price_alert_log_retailer_id ON price_alert_log (retailer_id);

CREATE TABLE "order" (
    id SERIAL PRIMARY KEY,
    order_number VARCHAR(30) NOT NULL UNIQUE,
    retailer_id INTEGER NOT NULL REFERENCES retailer (id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES location (id),
    status VARCHAR(30) NOT NULL DEFAULT 'confirmed',
    total NUMERIC(12, 2) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_order_retailer_id ON "order" (retailer_id);

CREATE TABLE order_item (
    id SERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES "order" (id) ON DELETE CASCADE,
    sku_id INTEGER NOT NULL REFERENCES product (id),
    qty INTEGER NOT NULL,
    unit_price NUMERIC(10, 2) NOT NULL
);
CREATE INDEX ix_order_item_order_id ON order_item (order_id);

CREATE TABLE delivery_route (
    id SERIAL PRIMARY KEY,
    route_code VARCHAR(40) NOT NULL UNIQUE,
    dark_store_id INTEGER NOT NULL REFERENCES location (id),
    dispatch_slot VARCHAR(60) NOT NULL,
    vehicle_type VARCHAR(40) NOT NULL,
    driver_name VARCHAR(80) NOT NULL,
    driver_phone VARCHAR(30) NOT NULL,
    total_bags INTEGER NOT NULL DEFAULT 0,
    total_weight_kg DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    total_distance_km DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    status VARCHAR(30) NOT NULL DEFAULT 'planned',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX ix_delivery_route_dark_store_id ON delivery_route (dark_store_id);

CREATE TABLE delivery_stop (
    id SERIAL PRIMARY KEY,
    route_id INTEGER NOT NULL REFERENCES delivery_route (id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL UNIQUE REFERENCES "order" (id) ON DELETE CASCADE,
    retailer_id INTEGER NOT NULL REFERENCES retailer (id) ON DELETE CASCADE,
    stop_sequence INTEGER NOT NULL,
    pin_code VARCHAR(12) NOT NULL DEFAULT '',
    distance_from_prev_km DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    eta_window VARCHAR(60) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'pending'
);
CREATE INDEX ix_delivery_stop_route_id ON delivery_stop (route_id);

-- Enable Row Level Security on every table (FastAPI connects via privileged Postgres role).
ALTER TABLE product ENABLE ROW LEVEL SECURITY;
ALTER TABLE location ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_current ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_cluster ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation ENABLE ROW LEVEL SECURITY;
ALTER TABLE message ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_alert_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_route ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_stop ENABLE ROW LEVEL SECURITY;
