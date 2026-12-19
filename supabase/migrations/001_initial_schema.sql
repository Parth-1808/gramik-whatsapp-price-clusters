BEGIN;

CREATE TABLE alembic_version (
    version_num VARCHAR(32) NOT NULL, 
    CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

-- Running upgrade  -> 8c906a28c161

CREATE TABLE agent (
    id SERIAL NOT NULL, 
    name VARCHAR(100) NOT NULL, 
    phone VARCHAR(30) NOT NULL, 
    email VARCHAR(120) NOT NULL, 
    active BOOLEAN NOT NULL, 
    max_concurrent_chats INTEGER NOT NULL, 
    primary_districts JSON NOT NULL, 
    PRIMARY KEY (id), 
    UNIQUE (phone)
);

CREATE TABLE location (
    id SERIAL NOT NULL, 
    name VARCHAR(120) NOT NULL, 
    district VARCHAR(80) NOT NULL, 
    state VARCHAR(80) NOT NULL, 
    dark_store_code VARCHAR(30) NOT NULL, 
    pin_codes JSON NOT NULL, 
    lat FLOAT NOT NULL, 
    lng FLOAT NOT NULL, 
    PRIMARY KEY (id), 
    UNIQUE (dark_store_code)
);

CREATE INDEX ix_location_district ON location (district);

CREATE TABLE price_run (
    id SERIAL NOT NULL, 
    started_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    finished_at TIMESTAMP WITH TIME ZONE, 
    source VARCHAR(40) NOT NULL, 
    status VARCHAR(30) NOT NULL, 
    rows_in INTEGER NOT NULL, 
    rows_changed INTEGER NOT NULL, 
    idempotency_key VARCHAR(120) NOT NULL, 
    error_message TEXT, 
    PRIMARY KEY (id)
);

CREATE UNIQUE INDEX ix_price_run_idempotency_key ON price_run (idempotency_key);

CREATE TABLE product (
    id SERIAL NOT NULL, 
    sku_code VARCHAR(40) NOT NULL, 
    name VARCHAR(160) NOT NULL, 
    aliases JSON NOT NULL, 
    category VARCHAR(60) NOT NULL, 
    brand VARCHAR(80) NOT NULL, 
    pack_size FLOAT NOT NULL, 
    unit VARCHAR(20) NOT NULL, 
    pack_weight_kg FLOAT NOT NULL, 
    comparable_group VARCHAR(80) NOT NULL, 
    base_price NUMERIC(10, 2) NOT NULL, 
    stock_status VARCHAR(30) NOT NULL, 
    PRIMARY KEY (id)
);

CREATE INDEX ix_product_category ON product (category);

CREATE INDEX ix_product_comparable_group ON product (comparable_group);

CREATE UNIQUE INDEX ix_product_sku_code ON product (sku_code);

CREATE TABLE retailer (
    id SERIAL NOT NULL, 
    phone VARCHAR(30) NOT NULL, 
    shop_name VARCHAR(160) NOT NULL, 
    owner_name VARCHAR(120) NOT NULL, 
    pin_code VARCHAR(12) NOT NULL, 
    district VARCHAR(80) NOT NULL, 
    language VARCHAR(10) NOT NULL, 
    preferred_skus JSON NOT NULL, 
    onboarded BOOLEAN NOT NULL, 
    lat FLOAT, 
    lng FLOAT, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id)
);

CREATE INDEX ix_retailer_district ON retailer (district);

CREATE UNIQUE INDEX ix_retailer_phone ON retailer (phone);

CREATE TABLE cluster (
    id SERIAL NOT NULL, 
    stable_key VARCHAR(120) NOT NULL, 
    label VARCHAR(220) NOT NULL, 
    method VARCHAR(80) NOT NULL, 
    comparable_group VARCHAR(80) NOT NULL, 
    min_price NUMERIC(10, 2) NOT NULL, 
    max_price NUMERIC(10, 2) NOT NULL, 
    avg_price NUMERIC(10, 2) NOT NULL, 
    agent_id INTEGER NOT NULL, 
    is_active BOOLEAN NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(agent_id) REFERENCES agent (id)
);

CREATE INDEX ix_cluster_agent_id ON cluster (agent_id);

CREATE INDEX ix_cluster_comparable_group ON cluster (comparable_group);

CREATE INDEX ix_cluster_is_active ON cluster (is_active);

CREATE UNIQUE INDEX ix_cluster_stable_key ON cluster (stable_key);

CREATE TABLE delivery_route (
    id SERIAL NOT NULL, 
    route_code VARCHAR(40) NOT NULL, 
    dark_store_id INTEGER NOT NULL, 
    dispatch_slot VARCHAR(60) NOT NULL, 
    vehicle_type VARCHAR(40) NOT NULL, 
    driver_name VARCHAR(80) NOT NULL, 
    driver_phone VARCHAR(30) NOT NULL, 
    total_weight_kg FLOAT NOT NULL, 
    total_distance_km FLOAT NOT NULL, 
    status VARCHAR(30) NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(dark_store_id) REFERENCES location (id)
);

CREATE INDEX ix_delivery_route_dark_store_id ON delivery_route (dark_store_id);

CREATE UNIQUE INDEX ix_delivery_route_route_code ON delivery_route (route_code);

CREATE TABLE price_current (
    id SERIAL NOT NULL, 
    sku_id INTEGER NOT NULL, 
    location_id INTEGER NOT NULL, 
    price NUMERIC(10, 2) NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(location_id) REFERENCES location (id) ON DELETE CASCADE, 
    FOREIGN KEY(sku_id) REFERENCES product (id) ON DELETE CASCADE, 
    CONSTRAINT uq_price_current_sku_loc UNIQUE (sku_id, location_id)
);

CREATE INDEX ix_price_current_location_id ON price_current (location_id);

CREATE INDEX ix_price_current_sku_id ON price_current (sku_id);

CREATE TABLE price_history (
    id SERIAL NOT NULL, 
    sku_id INTEGER NOT NULL, 
    location_id INTEGER NOT NULL, 
    price NUMERIC(10, 2) NOT NULL, 
    run_id INTEGER NOT NULL, 
    recorded_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(location_id) REFERENCES location (id) ON DELETE CASCADE, 
    FOREIGN KEY(run_id) REFERENCES price_run (id) ON DELETE CASCADE, 
    FOREIGN KEY(sku_id) REFERENCES product (id) ON DELETE CASCADE, 
    CONSTRAINT uq_price_history_sku_loc_run UNIQUE (sku_id, location_id, run_id)
);

CREATE INDEX ix_price_history_run_id ON price_history (run_id);

CREATE INDEX ix_price_history_sku_loc_time ON price_history (sku_id, location_id, recorded_at);

CREATE TABLE price_lock (
    id SERIAL NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    sku_id INTEGER NOT NULL, 
    location_id INTEGER NOT NULL, 
    locked_price NUMERIC(10, 2) NOT NULL, 
    status VARCHAR(20) NOT NULL, 
    locked_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(location_id) REFERENCES location (id) ON DELETE CASCADE, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE, 
    FOREIGN KEY(sku_id) REFERENCES product (id) ON DELETE CASCADE
);

CREATE INDEX ix_price_lock_retailer_id ON price_lock (retailer_id);

CREATE TABLE cluster_change_log (
    id SERIAL NOT NULL, 
    run_id INTEGER NOT NULL, 
    cluster_id INTEGER, 
    change_type VARCHAR(40) NOT NULL, 
    details JSON NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(cluster_id) REFERENCES cluster (id) ON DELETE SET NULL, 
    FOREIGN KEY(run_id) REFERENCES price_run (id) ON DELETE CASCADE
);

CREATE INDEX ix_cluster_change_log_change_type ON cluster_change_log (change_type);

CREATE INDEX ix_cluster_change_log_cluster_id ON cluster_change_log (cluster_id);

CREATE INDEX ix_cluster_change_log_run_id ON cluster_change_log (run_id);

CREATE TABLE cluster_history (
    id SERIAL NOT NULL, 
    run_id INTEGER NOT NULL, 
    cluster_id INTEGER NOT NULL, 
    min_price NUMERIC(10, 2) NOT NULL, 
    max_price NUMERIC(10, 2) NOT NULL, 
    avg_price NUMERIC(10, 2) NOT NULL, 
    member_count INTEGER NOT NULL, 
    recorded_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(cluster_id) REFERENCES cluster (id) ON DELETE CASCADE, 
    FOREIGN KEY(run_id) REFERENCES price_run (id) ON DELETE CASCADE, 
    CONSTRAINT uq_cluster_history_run_cluster UNIQUE (run_id, cluster_id)
);

CREATE INDEX ix_cluster_history_cluster_id ON cluster_history (cluster_id);

CREATE INDEX ix_cluster_history_run_id ON cluster_history (run_id);

CREATE TABLE cluster_member (
    id SERIAL NOT NULL, 
    cluster_id INTEGER NOT NULL, 
    sku_id INTEGER NOT NULL, 
    location_id INTEGER NOT NULL, 
    since_run_id INTEGER NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(cluster_id) REFERENCES cluster (id) ON DELETE CASCADE, 
    FOREIGN KEY(location_id) REFERENCES location (id) ON DELETE CASCADE, 
    FOREIGN KEY(since_run_id) REFERENCES price_run (id), 
    FOREIGN KEY(sku_id) REFERENCES product (id) ON DELETE CASCADE, 
    CONSTRAINT uq_cluster_member_sku_loc UNIQUE (sku_id, location_id)
);

CREATE INDEX ix_cluster_member_cluster_id ON cluster_member (cluster_id);

CREATE TABLE conversation (
    id SERIAL NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    agent_id INTEGER, 
    primary_agent_id INTEGER, 
    cluster_id INTEGER, 
    state VARCHAR(40) NOT NULL, 
    handover_reason VARCHAR(160), 
    is_load_balanced BOOLEAN NOT NULL, 
    context_json JSON NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(agent_id) REFERENCES agent (id) ON DELETE SET NULL, 
    FOREIGN KEY(cluster_id) REFERENCES cluster (id) ON DELETE SET NULL, 
    FOREIGN KEY(primary_agent_id) REFERENCES agent (id) ON DELETE SET NULL, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE, 
    UNIQUE (retailer_id)
);

CREATE INDEX ix_conversation_agent_id ON conversation (agent_id);

CREATE INDEX ix_conversation_state ON conversation (state);

CREATE TABLE "order" (
    id SERIAL NOT NULL, 
    order_number VARCHAR(30) NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    location_id INTEGER NOT NULL, 
    price_lock_id INTEGER, 
    status VARCHAR(30) NOT NULL, 
    payment_status VARCHAR(30) NOT NULL, 
    total NUMERIC(12, 2) NOT NULL, 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(location_id) REFERENCES location (id), 
    FOREIGN KEY(price_lock_id) REFERENCES price_lock (id) ON DELETE SET NULL, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX ix_order_order_number ON "order" (order_number);

CREATE INDEX ix_order_retailer_id ON "order" (retailer_id);

CREATE TABLE retailer_cluster (
    retailer_id INTEGER NOT NULL, 
    cluster_id INTEGER NOT NULL, 
    subscribed_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (retailer_id, cluster_id), 
    FOREIGN KEY(cluster_id) REFERENCES cluster (id) ON DELETE CASCADE, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE
);

CREATE TABLE delivery_stop (
    id SERIAL NOT NULL, 
    route_id INTEGER NOT NULL, 
    order_id INTEGER NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    stop_sequence INTEGER NOT NULL, 
    distance_from_prev_km FLOAT NOT NULL, 
    eta_window VARCHAR(60) NOT NULL, 
    lat FLOAT NOT NULL, 
    lng FLOAT NOT NULL, 
    status VARCHAR(30) NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(order_id) REFERENCES "order" (id) ON DELETE CASCADE, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE, 
    FOREIGN KEY(route_id) REFERENCES delivery_route (id) ON DELETE CASCADE, 
    UNIQUE (order_id)
);

CREATE INDEX ix_delivery_stop_route_id ON delivery_stop (route_id);

CREATE TABLE message (
    id SERIAL NOT NULL, 
    conversation_id INTEGER NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    agent_id INTEGER, 
    state VARCHAR(40) NOT NULL, 
    direction VARCHAR(30) NOT NULL, 
    msg_type VARCHAR(30) NOT NULL, 
    body TEXT NOT NULL, 
    wa_message_id VARCHAR(120) NOT NULL, 
    metadata_json JSON NOT NULL, 
    timestamp TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(agent_id) REFERENCES agent (id) ON DELETE SET NULL, 
    FOREIGN KEY(conversation_id) REFERENCES conversation (id) ON DELETE CASCADE, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE
);

CREATE INDEX ix_message_conversation_id ON message (conversation_id);

CREATE INDEX ix_message_retailer_id ON message (retailer_id);

CREATE INDEX ix_message_timestamp ON message (timestamp);

CREATE UNIQUE INDEX ix_message_wa_message_id ON message (wa_message_id);

CREATE TABLE order_item (
    id SERIAL NOT NULL, 
    order_id INTEGER NOT NULL, 
    sku_id INTEGER NOT NULL, 
    qty INTEGER NOT NULL, 
    unit_price NUMERIC(10, 2) NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(order_id) REFERENCES "order" (id) ON DELETE CASCADE, 
    FOREIGN KEY(sku_id) REFERENCES product (id)
);

CREATE INDEX ix_order_item_order_id ON order_item (order_id);

CREATE TABLE payment_transaction (
    id SERIAL NOT NULL, 
    order_id INTEGER NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    amount NUMERIC(12, 2) NOT NULL, 
    upi_vpa VARCHAR(80) NOT NULL, 
    upi_uri TEXT NOT NULL, 
    qr_svg TEXT NOT NULL, 
    utr_number VARCHAR(32), 
    status VARCHAR(30) NOT NULL, 
    verified_by_agent_id INTEGER, 
    notes VARCHAR(240), 
    created_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(order_id) REFERENCES "order" (id) ON DELETE CASCADE, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE, 
    FOREIGN KEY(verified_by_agent_id) REFERENCES agent (id) ON DELETE SET NULL
);

CREATE INDEX ix_payment_transaction_order_id ON payment_transaction (order_id);

CREATE INDEX ix_payment_transaction_retailer_id ON payment_transaction (retailer_id);

CREATE INDEX ix_payment_transaction_status ON payment_transaction (status);

CREATE UNIQUE INDEX ix_payment_transaction_utr_number ON payment_transaction (utr_number);

CREATE TABLE price_alert_log (
    id SERIAL NOT NULL, 
    run_id INTEGER NOT NULL, 
    cluster_id INTEGER NOT NULL, 
    retailer_id INTEGER NOT NULL, 
    old_avg_price NUMERIC(10, 2) NOT NULL, 
    new_avg_price NUMERIC(10, 2) NOT NULL, 
    delta_pct FLOAT NOT NULL, 
    message_id INTEGER, 
    sent_at TIMESTAMP WITH TIME ZONE NOT NULL, 
    PRIMARY KEY (id), 
    FOREIGN KEY(cluster_id) REFERENCES cluster (id) ON DELETE CASCADE, 
    FOREIGN KEY(message_id) REFERENCES message (id) ON DELETE SET NULL, 
    FOREIGN KEY(retailer_id) REFERENCES retailer (id) ON DELETE CASCADE, 
    FOREIGN KEY(run_id) REFERENCES price_run (id) ON DELETE CASCADE, 
    CONSTRAINT uq_alert_run_cluster_retailer UNIQUE (run_id, cluster_id, retailer_id)
);

CREATE INDEX ix_price_alert_log_cluster_id ON price_alert_log (cluster_id);

CREATE INDEX ix_price_alert_log_retailer_id ON price_alert_log (retailer_id);

CREATE INDEX ix_price_alert_log_run_id ON price_alert_log (run_id);

INSERT INTO alembic_version (version_num) VALUES ('8c906a28c161') RETURNING alembic_version.version_num;

-- Enable Row Level Security on all tables (backend connects via DATABASE_URL Postgres role; blocks public anon PostgREST access)
ALTER TABLE alembic_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent ENABLE ROW LEVEL SECURITY;
ALTER TABLE location ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE product ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_route ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_current ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_lock ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_cluster ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_stop ENABLE ROW LEVEL SECURITY;
ALTER TABLE message ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_alert_log ENABLE ROW LEVEL SECURITY;

COMMIT;

