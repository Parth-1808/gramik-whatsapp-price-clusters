export interface LocationItem {
  id: number;
  name: string;
  district: string;
  state: string;
  dark_store_code: string;
  pin_codes: string[];
}

export interface ClusterMemberItem {
  sku_id: number;
  sku_code: string;
  sku_name: string;
  brand: string;
  category: string;
  location_id: number;
  district: string;
  dark_store_code: string;
  price: number;
  since_run_id: number;
}

export interface ClusterItem {
  id: number;
  stable_key: string;
  label: string;
  method: string;
  comparable_group: string;
  min_price: number;
  max_price: number;
  avg_price: number;
  agent_id: number;
  agent_name: string;
  member_count: number;
  retailer_count: number;
  trend_delta_pct: number;
  sparkline: number[];
  members: ClusterMemberItem[];
  updated_at: string;
}

export interface ClusterRetailerItem {
  id: number;
  phone: string;
  shop_name: string;
  owner_name: string;
  district: string;
  pin_code: string;
  language: string;
}

export interface ClusterChangeItem {
  id: number;
  run_id: number;
  cluster_id: number | null;
  change_type: "created" | "removed" | "range_changed" | "member_moved";
  details: Record<string, unknown>;
  created_at: string;
}

export interface PriceRunItem {
  id: number;
  started_at: string;
  finished_at: string | null;
  source: string;
  status: string;
  rows_in: number;
  rows_changed: number;
  idempotency_key: string;
  error_message?: string | null;
}

export interface PriceHistoryPoint {
  run_id: number;
  price: number;
  recorded_at: string;
}

export interface AlertLogItem {
  id: number;
  run_id: number;
  cluster_id: number;
  cluster_label: string;
  retailer_id: number;
  shop_name: string;
  district: string;
  old_avg_price: number;
  new_avg_price: number;
  delta_pct: number;
  message_id: number | null;
  sent_at: string;
}

export interface ProductPriceItem {
  sku_id: number;
  sku_code: string;
  name: string;
  category: string;
  brand: string;
  pack_size: number;
  unit: string;
  comparable_group: string;
  stock_status: string;
  location_id: number;
  district: string;
  dark_store_code: string;
  price: number;
  updated_at: string;
}

export interface RetailerItem {
  id: number;
  phone: string;
  shop_name: string;
  owner_name: string;
  pin_code: string;
  district: string;
  language: string;
  onboarded: boolean;
  preferred_skus: number[];
}

export interface MessageItem {
  id: number;
  conversation_id: number;
  retailer_id: number;
  agent_id: number | null;
  state: string;
  direction: "inbound" | "outbound_bot" | "outbound_agent" | "outbound_alert";
  msg_type: string;
  body: string;
  wa_message_id: string;
  metadata_json: Record<string, unknown>;
  timestamp: string;
  pending?: boolean;
}

export interface SimulatorSendResponse {
  status: string;
  processed: number;
  duplicates_skipped: number;
  conversation_state: string | null;
  retailer: RetailerItem | null;
  inbound_message: MessageItem | null;
  replies: MessageItem[];
}

export interface AgentItem {
  id: number;
  name: string;
  phone: string;
  email: string;
  active: boolean;
  primary_districts: string[];
  active_queue_count: number;
  owned_clusters_count: number;
}

export interface QueueTrendPoint {
  run_id: number;
  avg_price: number;
  min_price: number;
  max_price: number;
  recorded_at: string;
}

export interface QueueItem {
  conversation_id: number;
  state: string;
  handover_reason: string | null;
  assigned_agent_id: number | null;
  assigned_agent_name: string | null;
  updated_at: string;
  retailer: {
    id: number;
    phone: string;
    shop_name: string;
    owner_name: string;
    pin_code: string;
    district: string;
    language: string;
  };
  cluster: {
    id: number;
    label: string;
    min_price: number;
    max_price: number;
    avg_price: number;
    members: Array<{
      sku_id: number;
      location_id: number;
      sku_name: string;
      district: string;
      price: number;
    }>;
    trend_24h: QueueTrendPoint[];
  } | null;
  latest_order: {
    id: number;
    order_number: string;
    total: number;
    status: string;
    hub_name: string;
    route_code: string | null;
    stop_sequence: number | null;
    eta_window: string | null;
    items: Array<{ sku_name: string; qty: number; unit_price: number }>;
  } | null;
  messages: Array<{
    id: number;
    direction: string;
    msg_type: string;
    body: string;
    timestamp: string;
    pending?: boolean;
  }>;
}

export interface DeliveryStopItem {
  id: number;
  stop_sequence: number;
  order_id: number;
  order_number: string;
  order_total: number;
  order_status: string;
  items_summary: string;
  retailer_id: number;
  shop_name: string;
  phone: string;
  pin_code: string;
  distance_from_prev_km: number;
  eta_window: string;
  status: string;
}

export interface DeliveryRouteItem {
  id: number;
  route_code: string;
  dark_store_name: string;
  district: string;
  dispatch_slot: string;
  vehicle_type: string;
  driver_name: string;
  driver_phone: string;
  total_bags: number;
  total_weight_kg: number;
  total_distance_km: number;
  status: "planned" | "in_transit" | "completed";
  created_at: string;
  stops: DeliveryStopItem[];
}

export interface WhatsAppConfigStatus {
  mode: "simulator" | "meta";
  simulator_enabled: boolean;
  live_ready: boolean;
  missing_env_vars: string[];
  webhook_path: string;
  api_version: string;
  hmac_signature_enforced: boolean;
}
