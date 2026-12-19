export function humanizeGroup(code: string): string {
  if (!code) return "Unknown Group";
  return code
    .split("_")
    .filter(Boolean)
    .map((p) => {
      if (/^\d+(KG|G|ML|L)$/i.test(p)) return p.toLowerCase();
      if (["DAP", "NPK", "MOP", "SSP", "WSF"].includes(p.toUpperCase())) return p.toUpperCase();
      return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
    })
    .join(" ");
}

export function humanizeHandoverReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const raw = reason.trim();
  if (raw.toLowerCase().startsWith("order_approval:")) {
    return `Approve ${raw.split(":", 2)[1]}`;
  }
  const map: Record<string, string> = {
    retailer_requested_agent: "Asked for agent",
    replied_to_price_alert: "Replied to alert",
    rate_menu_option_3: "Asked for agent",
    idle_option_3: "Asked for agent",
    bot_unable_to_answer: "Bot fallback",
  };
  return map[raw.toLowerCase()] ?? raw.replace(/_/g, " ");
}

export function humanizeSource(source: string): string {
  const map: Record<string, string> = {
    scheduler: "Scheduled",
    vercel_cron: "Hourly Cron",
    manual_trigger: "Manual Run",
    csv_upload: "CSV Upload",
    seed: "Initial Seed",
  };
  return map[source.toLowerCase()] ?? source.replace(/_/g, " ");
}

export function formatRsAxis(value: number): string {
  return Number.isFinite(value) ? `₹${Math.round(value).toLocaleString("en-IN")}` : "";
}

export function formatDateTimeIst(iso: string): string {
  try {
    const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`;
    return new Date(normalized).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}

export function parseErrorMessage(err: unknown, fallback = "Something went wrong"): string {
  if (!(err instanceof Error)) return fallback;
  try {
    const parsed = JSON.parse(err.message) as { detail?: string };
    if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail;
  } catch {
    // not JSON
  }
  return err.message || fallback;
}
