export function humanizeGroup(code: string): string {
  if (!code) return "Unknown Group";
  const parts = code.split("_").filter(Boolean);
  return parts
    .map((p) => {
      if (/^\d+(KG|G|ML|L)$/i.test(p)) return p.toLowerCase();
      if (["DAP", "NPK", "MOP", "SSP", "ZN", "SC", "EC", "WP", "WG", "SL"].includes(p.toUpperCase())) {
        return p.toUpperCase();
      }
      return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
    })
    .join(" ");
}

export function humanizeHandoverReason(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const raw = reason.trim();
  const lower = raw.toLowerCase();
  if (lower.startsWith("utr_verified:")) return "UTR verified";
  if (lower.startsWith("utr_rejected:")) return "UTR rejected";
  if (lower.startsWith("utr_submitted:")) return "UTR submitted";
  const map: Record<string, string> = {
    user_requested_agent: "Asked for agent",
    requested_agent: "Asked for agent",
    price_alert_reply: "Replied to alert",
    alert_reply: "Replied to alert",
    fallback_limit: "Bot fallback",
    bot_fallback: "Bot fallback",
    utr_submitted: "UTR verification",
    utr_dispute: "UTR review",
    payment_check: "Payment check",
    order_negotiation: "Order negotiation",
  };
  if (map[lower]) return map[lower];
  return raw
    .replace(/[:_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanizePaymentStatus(status: string | null | undefined): {
  label: string;
  tone: "emerald" | "amber" | "sky" | "rose" | "slate";
} {
  const s = (status ?? "").toLowerCase();
  switch (s) {
    case "verified":
    case "paid":
      return { label: "Verified", tone: "emerald" };
    case "utr_submitted":
      return { label: "UTR Submitted", tone: "amber" };
    case "cod":
    case "cod_selected":
      return { label: "COD", tone: "sky" };
    case "rejected":
    case "failed":
      return { label: "Rejected", tone: "rose" };
    case "pending":
    case "awaiting_payment":
    case "awaiting_utr":
      return { label: "Payment Pending", tone: "amber" };
    default:
      return {
        label: s ? s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Pending",
        tone: "slate",
      };
  }
}

export function humanizeSource(source: string): string {
  const map: Record<string, string> = {
    hourly_job: "Hourly Feed",
    scheduled: "Scheduled Feed",
    manual_trigger: "Manual Run",
    manual: "Manual Run",
    live_tick: "Live Ticker",
    csv_upload: "CSV Upload",
    seed: "Initial Seed",
  };
  return map[source.toLowerCase()] ?? source.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatRsAxis(value: number): string {
  if (!Number.isFinite(value)) return "";
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

export function formatRs(value: number): string {
  if (!Number.isFinite(value)) return "Rs. 0";
  return `Rs. ${Math.round(value).toLocaleString("en-IN")}`;
}

export function formatAvgShift(oldVal: number, newVal: number): { oldText: string; newText: string } {
  const sameRounded = Math.round(oldVal) === Math.round(newVal) && Math.abs(oldVal - newVal) > 0.001;
  if (sameRounded) {
    const fmt = (n: number) =>
      `Rs. ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return { oldText: fmt(oldVal), newText: fmt(newVal) };
  }
  return {
    oldText: `Rs. ${Math.round(oldVal).toLocaleString("en-IN")}`,
    newText: `Rs. ${Math.round(newVal).toLocaleString("en-IN")}`,
  };
}

export function formatDateTimeIst(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-IN", {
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
