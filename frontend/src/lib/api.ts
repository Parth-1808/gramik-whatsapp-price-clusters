import type {
  AgentItem,
  AlertLogItem,
  ClusterChangeItem,
  ClusterItem,
  ClusterRetailerItem,
  DeliveryRouteItem,
  LocationItem,
  MessageItem,
  PriceHistoryPoint,
  PriceRunItem,
  ProductPriceItem,
  QueueItem,
  QueueTrendPoint,
  RetailerItem,
  SimulatorSendResponse,
  WhatsAppConfigStatus,
} from "../types";

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getWhatsAppConfig: () => apiJson<WhatsAppConfigStatus>("/api/whatsapp/config"),
  getLocations: () => apiJson<LocationItem[]>("/api/catalog/locations"),
  getCurrentPrices: (district?: string) => {
    const q = district ? `?district=${encodeURIComponent(district)}` : "";
    return apiJson<ProductPriceItem[]>(`/api/catalog/prices/current${q}`);
  },
  getPriceHistory: (skuId: number, locationId: number, limit = 30) =>
    apiJson<PriceHistoryPoint[]>(
      `/api/catalog/prices/history?sku_id=${skuId}&location_id=${locationId}&limit=${limit}`
    ),
  getClusters: () => apiJson<ClusterItem[]>("/api/clusters"),
  getClusterTrend: (clusterId: number, limit = 30) =>
    apiJson<QueueTrendPoint[]>(`/api/clusters/${clusterId}/trend?limit=${limit}`),
  getClusterRetailers: (clusterId: number) =>
    apiJson<ClusterRetailerItem[]>(`/api/clusters/${clusterId}/retailers`),
  getClusterChanges: (limit = 50) =>
    apiJson<ClusterChangeItem[]>(`/api/clusters/changes?limit=${limit}`),
  getRuns: (limit = 24) => apiJson<PriceRunItem[]>(`/api/runs?limit=${limit}`),
  getAlerts: (limit = 60) => apiJson<AlertLogItem[]>(`/api/runs/alerts?limit=${limit}`),
  triggerPriceRun: (body?: {
    shock_district?: string;
    shock_group?: string;
    shock_pct?: number;
    ignore_alert_cooldown?: boolean;
  }) =>
    apiJson<{
      run_id: number;
      rows_changed: number;
      duplicate_skipped: boolean;
      clustering?: { active_clusters: number; member_moved_count: number; created_count: number } | null;
      alerts?: { alerts_sent: number; clusters_triggered: number; alerted_retailer_ids?: number[] } | null;
    }>("/api/runs/trigger", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  uploadCsv: (csv_text: string, idempotency_key: string) =>
    apiJson<{ run_id: number; rows_in: number; rows_changed: number; duplicate_skipped: boolean }>(
      "/api/runs/upload-csv",
      {
        method: "POST",
        body: JSON.stringify({ csv_text, idempotency_key }),
      }
    ),
  getRetailers: (search = "", limit = 100) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (search.trim()) q.set("search", search.trim());
    return apiJson<RetailerItem[]>(`/api/retailers?${q.toString()}`);
  },
  getRetailerMessages: (retailerId: number) =>
    apiJson<MessageItem[]>(`/api/retailers/${retailerId}/messages`),
  sendSimulatorWhatsApp: (payload: { phone: string; body: string; profile_name?: string }) =>
    apiJson<SimulatorSendResponse>("/api/simulator/whatsapp", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getAgents: () => apiJson<AgentItem[]>("/api/console/agents"),
  getQueue: (agentId: number | null, includeAllActive = true) => {
    const q = new URLSearchParams({ include_all_active: String(includeAllActive) });
    if (agentId !== null) q.set("agent_id", String(agentId));
    return apiJson<QueueItem[]>(`/api/console/queue?${q.toString()}`);
  },
  sendAgentReply: (conversationId: number, agentId: number, body: string) =>
    apiJson<{ status: string; message_id: number; wa_message_id: string; body: string; timestamp: string }>(
      `/api/console/chats/${conversationId}/reply`,
      {
        method: "POST",
        body: JSON.stringify({ agent_id: agentId, body }),
      }
    ),
  decideOrder: (orderId: number, agentId: number, approved: boolean, note = "") =>
    apiJson<{
      order_id: number;
      order_number: string;
      status: string;
      route_code: string | null;
      stop_sequence: number | null;
      eta_window: string | null;
      body: string;
      message_id: number | null;
      wa_message_id: string | null;
      timestamp: string;
    }>(`/api/console/orders/${orderId}/decision`, {
      method: "POST",
      body: JSON.stringify({ agent_id: agentId, approved, note }),
    }),
  resolveChat: (conversationId: number) =>
    apiJson<{ status: string }>(`/api/console/chats/${conversationId}/resolve`, {
      method: "POST",
    }),
  getRoutes: () => apiJson<DeliveryRouteItem[]>("/api/routes"),
  updateRouteStatus: (routeId: number, status: "planned" | "in_transit" | "completed") =>
    apiJson<{ id: number; route_code: string; status: string }>(`/api/routes/${routeId}/status`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
};

export function formatInr(amount: number): string {
  return `Rs. ${Math.round(amount).toLocaleString("en-IN")}`;
}

export function formatTimeIst(iso: string): string {
  try {
    const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`;
    return new Date(normalized).toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}
