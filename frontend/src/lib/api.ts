import type {
  AgentItem,
  AlertLogItem,
  ClusterChangeItem,
  ClusterItem,
  DeliveryRouteItem,
  LocationItem,
  MessageItem,
  PriceRunItem,
  QueueItem,
  RetailerItem,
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
  getClusters: () => apiJson<ClusterItem[]>("/api/clusters"),
  getClusterChanges: (limit = 40) => apiJson<ClusterChangeItem[]>(`/api/clusters/changes?limit=${limit}`),
  getRuns: (limit = 20) => apiJson<PriceRunItem[]>(`/api/runs?limit=${limit}`),
  getAlerts: (limit = 40) => apiJson<AlertLogItem[]>(`/api/runs/alerts?limit=${limit}`),
  triggerPriceRun: (body?: {
    shock_district?: string;
    shock_group?: string;
    shock_pct?: number;
    ignore_alert_cooldown?: boolean;
  }) =>
    apiJson<{
      run_id: number;
      rows_changed: number;
      clustering?: { active_clusters: number; member_moved_count: number; created_count: number } | null;
      alerts?: { alerts_sent: number; clusters_triggered: number } | null;
    }>("/api/runs/trigger", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  uploadCsv: (csv_text: string, idempotency_key: string) =>
    apiJson<{ run_id: number; rows_in: number; rows_changed: number }>("/api/runs/upload-csv", {
      method: "POST",
      body: JSON.stringify({ csv_text, idempotency_key }),
    }),
  getRetailers: (search = "", limit = 100) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (search.trim()) q.set("search", search.trim());
    return apiJson<RetailerItem[]>(`/api/retailers?${q.toString()}`);
  },
  getRetailerMessages: (retailerId: number) =>
    apiJson<MessageItem[]>(`/api/retailers/${retailerId}/messages`),
  sendSimulatorWhatsApp: (payload: {
    phone: string;
    body: string;
    msg_type?: string;
    profile_name?: string;
    audio_transcript_hint?: string;
    audio_base64?: string;
  }) =>
    apiJson<{
      processed: number;
      replies: Array<{ retailer_id: number; state: string; body: string; msg_type: string }>;
    }>("/api/simulator/whatsapp", {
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
    apiJson<{ status: string; body: string }>(`/api/console/chats/${conversationId}/reply`, {
      method: "POST",
      body: JSON.stringify({ agent_id: agentId, body }),
    }),
  resolveChat: (conversationId: number) =>
    apiJson<{ status: string }>(`/api/console/chats/${conversationId}/resolve`, {
      method: "POST",
    }),
  verifyPayment: (paymentId: number, agentId: number, approved: boolean, notes = "") =>
    apiJson<{ payment_id: number; status: string; route_code: string | null }>(
      `/api/console/payments/${paymentId}/verify`,
      {
        method: "POST",
        body: JSON.stringify({ agent_id: agentId, approved, notes }),
      }
    ),
  getRoutes: () => apiJson<DeliveryRouteItem[]>("/api/routes"),
  updateRouteStatus: (routeId: number, status: "planned" | "in_transit" | "completed") =>
    apiJson<{ id: number; status: string }>(`/api/routes/${routeId}/status`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
};

export function formatInr(amount: number): string {
  return `Rs. ${Math.round(amount).toLocaleString("en-IN")}`;
}

export function formatTimeIst(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}
