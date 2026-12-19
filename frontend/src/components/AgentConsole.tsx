import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Headphones,
  Loader2,
  Send,
  Smartphone,
  TrendingDown,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, formatInr, formatTimeIst } from "../lib/api";
import { formatRsAxis, humanizeHandoverReason, parseErrorMessage } from "../lib/format";
import type { AgentItem, QueueItem } from "../types";

interface AgentConsoleProps {
  agents: AgentItem[];
  allQueue: QueueItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedRetailerPhone?: string;
  onSelectRetailerPhone?: (phone: string) => void;
  onOpenCluster?: (clusterId: number, skuId?: number, locationId?: number) => void;
  onOptimisticAgentReply: (conversationId: number, retailerPhone: string, agentName: string, body: string, tempId: number) => void;
  onAgentReplyCommitted: (
    conversationId: number,
    retailerPhone: string,
    tempId: number,
    saved: { message_id: number; wa_message_id: string; body: string; timestamp: string }
  ) => void;
  onAgentReplyFailed: (conversationId: number, retailerPhone: string, tempId: number) => void;
  onOrderDecided: (
    conversationId: number,
    retailerPhone: string,
    orderId: number,
    status: string,
    savedMsg: { message_id: number | null; wa_message_id: string | null; body: string; timestamp: string }
  ) => void;
  onResolved: (conversationId: number) => void;
  showOpenInPhoneButton?: boolean;
}

type QueueFilter = "approvals" | "alerts" | "all";

export function AgentConsole({
  agents,
  allQueue,
  loading,
  error,
  onRetry,
  selectedRetailerPhone,
  onSelectRetailerPhone,
  onOpenCluster,
  onOptimisticAgentReply,
  onAgentReplyCommitted,
  onAgentReplyFailed,
  onOrderDecided,
  onResolved,
  showOpenInPhoneButton = false,
}: AgentConsoleProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("approvals");
  const [selectedConvId, setSelectedConvId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const agentScopedQueue = useMemo(
    () => (selectedAgentId === null ? allQueue : allQueue.filter((q) => q.assigned_agent_id === selectedAgentId)),
    [allQueue, selectedAgentId]
  );

  const counts = useMemo(
    () => ({
      approvals: agentScopedQueue.filter(
        (q) => q.state === "ORDER_APPROVAL" || q.state === "HUMAN_HANDOVER"
      ).length,
      alerts: agentScopedQueue.filter((q) => q.state === "PRICE_ALERT_SENT").length,
      all: agentScopedQueue.length,
    }),
    [agentScopedQueue]
  );

  const filteredQueue = useMemo(() => {
    const base = agentScopedQueue.filter((item) => {
      if (queueFilter === "approvals") {
        return item.state === "ORDER_APPROVAL" || item.state === "HUMAN_HANDOVER";
      }
      if (queueFilter === "alerts") return item.state === "PRICE_ALERT_SENT";
      return true;
    });
    return [...base].sort((a, b) => {
      const pa = a.state === "ORDER_APPROVAL" ? 0 : a.state === "HUMAN_HANDOVER" ? 1 : 2;
      const pb = b.state === "ORDER_APPROVAL" ? 0 : b.state === "HUMAN_HANDOVER" ? 1 : 2;
      if (pa !== pb) return pa - pb;
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });
  }, [agentScopedQueue, queueFilter]);

  useEffect(() => {
    if (filteredQueue.length === 0) {
      setSelectedConvId(null);
      return;
    }
    if (!filteredQueue.some((q) => q.conversation_id === selectedConvId)) {
      const matchingPhone = selectedRetailerPhone
        ? filteredQueue.find((q) => q.retailer.phone === selectedRetailerPhone)
        : null;
      setSelectedConvId((matchingPhone ?? filteredQueue[0]).conversation_id);
    }
  }, [filteredQueue, selectedConvId, selectedRetailerPhone]);

  const activeChat = filteredQueue.find((q) => q.conversation_id === selectedConvId) ?? filteredQueue[0] ?? null;

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeChat?.conversation_id, activeChat?.messages.length]);

  const actingAgentId = activeChat?.assigned_agent_id ?? selectedAgentId ?? agents[0]?.id ?? 1;
  const actingAgentName =
    agents.find((a) => a.id === actingAgentId)?.name ?? activeChat?.assigned_agent_name ?? "Agent";

  const trendStats = useMemo(() => {
    const pts = activeChat?.cluster?.trend_24h ?? [];
    if (pts.length < 2) return null;
    const first = pts[0].avg_price;
    const last = pts[pts.length - 1].avg_price;
    const deltaPct = first > 0 ? ((last - first) / first) * 100 : 0;
    return { deltaPct, rising: deltaPct >= 0 };
  }, [activeChat?.cluster?.trend_24h]);

  const handleSendReply = async (text?: string) => {
    if (!activeChat || busy) return;
    const msg = (text ?? replyText).trim();
    if (!msg) return;
    const convId = activeChat.conversation_id;
    const phone = activeChat.retailer.phone;
    const tempId = -Date.now();
    const formattedPreview = `Agent (${actingAgentName}): ${msg}`;

    if (!text) setReplyText("");
    setErrorMsg(null);
    setBusy(true);
    onOptimisticAgentReply(convId, phone, actingAgentName, formattedPreview, tempId);

    try {
      const res = await api.sendAgentReply(convId, actingAgentId, msg);
      onAgentReplyCommitted(convId, phone, tempId, res);
    } catch (err) {
      onAgentReplyFailed(convId, phone, tempId);
      if (!text) setReplyText(msg);
      setErrorMsg(parseErrorMessage(err, "Failed to send reply."));
    } finally {
      setBusy(false);
    }
  };

  const handleOrderDecision = async (approved: boolean) => {
    if (!activeChat?.latest_order || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.decideOrder(activeChat.latest_order.id, actingAgentId, approved);
      onOrderDecided(activeChat.conversation_id, activeChat.retailer.phone, res.order_id, res.status, res);
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Could not update order status."));
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!activeChat || busy) return;
    const convId = activeChat.conversation_id;
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.resolveChat(convId);
      onResolved(convId);
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Could not resolve chat."));
    } finally {
      setBusy(false);
    }
  };

  const activeCluster = activeChat?.cluster ?? null;

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
      {/* Top Bar */}
      <div className="border-b border-slate-200 bg-slate-50/80 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2">
          <Headphones className="h-4 w-4 text-[#166534]" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">Agent Desk</h2>
          <div className="ml-2 inline-flex rounded-lg bg-slate-200/70 p-0.5 text-[11px] font-semibold">
            {(
              [
                { id: "approvals", label: "Needs Action", count: counts.approvals },
                { id: "alerts", label: "Alerts Sent", count: counts.alerts },
                { id: "all", label: "All", count: counts.all },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setQueueFilter(tab.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  queueFilter === tab.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {tab.label}
                <span className="tabular-nums text-[10px] text-slate-500">({tab.count})</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedAgentId(null)}
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
              selectedAgentId === null
                ? "border-[#166534] bg-[#166534] text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            All Agents
          </button>
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setSelectedAgentId(a.id)}
              title={`${a.name} · ${a.owned_clusters_count} clusters · ${a.primary_districts.join(", ")}`}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                selectedAgentId === a.id
                  ? "border-[#166534] bg-emerald-50 text-[#166534]"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span>{a.name.split(" ")[0]}</span>
              <span className="rounded-full bg-slate-100 px-1.5 text-[10px] font-semibold tabular-nums text-slate-600">
                {a.active_queue_count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      {loading && allQueue.length === 0 ? (
        <div className="flex-1 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading agent queue…
        </div>
      ) : error ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <AlertCircle className="h-6 w-6 text-rose-500" />
          <p className="text-sm text-slate-700">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#14532D]"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Queue List */}
          <div className="w-full lg:w-[235px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 thin-scroll overflow-y-auto bg-slate-50/40 max-h-[200px] lg:max-h-none">
            {filteredQueue.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-500 space-y-1.5">
                <p className="font-semibold text-slate-700">
                  {queueFilter === "approvals" ? "No approvals waiting" : "No chats here"}
                </p>
                <p className="leading-relaxed">
                  {queueFilter === "approvals"
                    ? "Gramik AI handles queries automatically. Chats land here when an order needs approval or a retailer asks for you."
                    : "Trigger a Simulate Spike to send live price alerts to affected cluster retailers."}
                </p>
              </div>
            ) : (
              filteredQueue.map((item) => {
                const selected = activeChat?.conversation_id === item.conversation_id;
                const reason = humanizeHandoverReason(item.handover_reason);
                const lastMsg = item.messages[item.messages.length - 1];
                return (
                  <button
                    key={item.conversation_id}
                    type="button"
                    onClick={() => {
                      setSelectedConvId(item.conversation_id);
                      onSelectRetailerPhone?.(item.retailer.phone);
                    }}
                    className={`w-full text-left px-3 py-2.5 border-b border-slate-100 transition ${
                      selected ? "bg-emerald-50/80 border-l-[3px] border-l-[#166534]" : "hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-slate-900">
                        {item.retailer.shop_name || item.retailer.phone}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold ${
                          item.state === "ORDER_APPROVAL"
                            ? "bg-emerald-100 text-[#166534]"
                            : item.state === "HUMAN_HANDOVER"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-sky-100 text-sky-800"
                        }`}
                      >
                        {item.state === "ORDER_APPROVAL"
                          ? "Approve"
                          : item.state === "HUMAN_HANDOVER"
                          ? "Waiting"
                          : "Alert"}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-slate-500">
                      {item.retailer.district || "UP"} · {item.assigned_agent_name ?? "Unassigned"}
                    </p>
                    {reason && <p className="mt-0.5 text-[10.5px] font-medium text-[#166534]">{reason}</p>}
                    {lastMsg && <p className="mt-1 truncate text-[11px] text-slate-600">{lastMsg.body}</p>}
                  </button>
                );
              })
            )}
          </div>

          {/* Active Conversation + Context */}
          {!activeChat ? (
            <div className="flex-1 flex items-center justify-center p-8 text-center text-xs text-slate-500">
              Select a retailer chat from the left queue to inspect live cluster prices and reply.
            </div>
          ) : (
            <div className="flex-1 min-w-0 min-h-0 flex flex-col xl:flex-row overflow-hidden">
              {/* Thread */}
              <div className="flex-1 min-w-0 min-h-0 flex flex-col border-b xl:border-b-0 xl:border-r border-slate-200">
                <div className="px-4 py-2.5 border-b border-slate-200 bg-white flex items-center justify-between gap-2 shrink-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {activeChat.retailer.shop_name || activeChat.retailer.phone}
                    </p>
                    <p className="truncate text-[11px] text-slate-500">
                      {activeChat.retailer.owner_name || "Retailer"} · {activeChat.retailer.district} (
                      {activeChat.retailer.pin_code || "—"}) · Agent:{" "}
                      <span className="font-medium text-slate-700">{activeChat.assigned_agent_name ?? "—"}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {showOpenInPhoneButton && onSelectRetailerPhone && (
                      <button
                        type="button"
                        onClick={() => onSelectRetailerPhone(activeChat.retailer.phone)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 transition"
                      >
                        <Smartphone className="h-3.5 w-3.5 text-[#166534]" />
                        Open in Phone
                      </button>
                    )}
                    {activeChat.state === "HUMAN_HANDOVER" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolve()}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 transition"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        Resolve
                      </button>
                    )}
                  </div>
                </div>

                {activeChat.latest_order && activeChat.latest_order.status === "pending_approval" && (
                  <div className="px-4 py-2.5 border-b border-emerald-200 bg-emerald-50/90 flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#166534]">
                        Order Approval Required · #{activeChat.latest_order.order_number}
                      </p>
                      <p className="text-[11px] text-slate-700 truncate">
                        {activeChat.latest_order.items.map((it) => `${it.sku_name} × ${it.qty}`).join(", ") || "Agri-input order"}{" "}
                        · <strong className="tabular-nums">{formatInr(activeChat.latest_order.total)}</strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleOrderDecision(false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleOrderDecision(true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#166534] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#14532D] disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve Order
                      </button>
                    </div>
                  </div>
                )}

                <div
                  ref={chatScrollRef}
                  className="thin-scroll flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2 bg-slate-50/40"
                >
                  {activeChat.messages.map((m) => {
                    const isRetailer = m.direction === "inbound";
                    const isAgent = m.direction === "outbound_agent";
                    const isAlert = m.direction === "outbound_alert";
                    return (
                      <div key={m.id} className={`flex ${isRetailer ? "justify-start" : "justify-end"}`}>
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed border ${
                            m.pending ? "opacity-75" : ""
                          } ${
                            isRetailer
                              ? "bg-white border-slate-200 text-slate-900 rounded-tl-sm"
                              : isAgent
                              ? "bg-[#166534] border-[#166534] text-white rounded-tr-sm"
                              : isAlert
                              ? "bg-amber-50 border-amber-200 text-amber-950 rounded-tr-sm"
                              : "bg-slate-100 border-slate-200 text-slate-800 rounded-tr-sm"
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words">{m.body}</p>
                          <p
                            className={`mt-1 flex items-center gap-1 text-[10px] ${
                              isAgent ? "text-emerald-100" : "text-slate-400"
                            }`}
                          >
                            <span>
                              {isRetailer ? "Retailer" : isAgent ? "Agent" : isAlert ? "Alert" : "Bot"} ·{" "}
                              {formatTimeIst(m.timestamp)}
                            </span>
                            {m.pending && <Clock className="h-2.5 w-2.5" />}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {errorMsg && (
                  <div className="px-4 py-1.5 text-[11px] bg-rose-50 text-rose-700 border-t border-rose-200 shrink-0">
                    {errorMsg}
                  </div>
                )}

                <div className="p-3 border-t border-slate-200 bg-white space-y-2 shrink-0">
                  {activeCluster && (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleSendReply(
                            `Namaste ${activeChat.retailer.owner_name || "ji"}, aaj ka best rate ${formatInr(
                              activeCluster.avg_price
                            )} hai. Kitna chahiye?`
                          )
                        }
                        className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-[#166534] hover:bg-emerald-100 transition"
                      >
                        Quote {formatInr(activeCluster.avg_price)}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleSendReply("Stock available hai. Quantity confirm karein, order book kar deta hoon.")
                        }
                        className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 transition"
                      >
                        Confirm stock
                      </button>
                    </div>
                  )}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendReply();
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Reply to retailer on WhatsApp…"
                      className="flex-1 min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#166534] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || !replyText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#166534] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#14532D] transition disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send
                    </button>
                  </form>
                </div>
              </div>

              {/* Right Context: Cluster Prices + 24h Trend + Latest Order */}
              <div className="w-full xl:w-[295px] shrink-0 thin-scroll overflow-y-auto bg-white p-3.5 space-y-3.5 max-h-[340px] xl:max-h-none">
                {activeCluster ? (
                  <>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#166534]">
                          Live Cluster Prices
                        </p>
                        {onOpenCluster && (
                          <button
                            type="button"
                            onClick={() => onOpenCluster(activeCluster.id)}
                            className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-[#166534] hover:underline"
                          >
                            Inspect <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-slate-900 leading-snug">{activeCluster.label}</p>
                      <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
                        <div className="rounded-lg bg-white p-1.5 border border-emerald-100">
                          <p className="text-[10px] text-slate-500">Min</p>
                          <p className="text-xs font-bold text-slate-900 tabular-nums">
                            {formatInr(activeCluster.min_price)}
                          </p>
                        </div>
                        <div className="rounded-lg bg-white p-1.5 border border-emerald-200">
                          <p className="text-[10px] text-[#166534] font-medium">Avg</p>
                          <p className="text-xs font-bold text-[#166534] tabular-nums">
                            {formatInr(activeCluster.avg_price)}
                          </p>
                        </div>
                        <div className="rounded-lg bg-white p-1.5 border border-emerald-100">
                          <p className="text-[10px] text-slate-500">Max</p>
                          <p className="text-xs font-bold text-slate-900 tabular-nums">
                            {formatInr(activeCluster.max_price)}
                          </p>
                        </div>
                      </div>
                    </div>

                    {activeCluster.trend_24h.length >= 2 && (
                      <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <p className="text-[11px] font-semibold text-slate-700">24h Cluster Trend</p>
                          {trendStats && (
                            <span
                              className={`inline-flex items-center gap-0.5 text-[11px] font-bold tabular-nums ${
                                trendStats.rising ? "text-rose-600" : "text-emerald-700"
                              }`}
                            >
                              {trendStats.rising ? (
                                <TrendingUp className="h-3 w-3" />
                              ) : (
                                <TrendingDown className="h-3 w-3" />
                              )}
                              {trendStats.deltaPct >= 0 ? "+" : ""}
                              {trendStats.deltaPct.toFixed(1)}%
                            </span>
                          )}
                        </div>
                        <div className="h-[116px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <AreaChart
                              data={activeCluster.trend_24h}
                              margin={{ top: 4, right: 4, left: -12, bottom: 0 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                              <XAxis dataKey="run_id" hide />
                              <YAxis
                                domain={["dataMin - 5", "dataMax + 5"]}
                                tickFormatter={formatRsAxis}
                                tick={{ fontSize: 10, fill: "#64748b" }}
                                axisLine={false}
                                tickLine={false}
                              />
                              <Tooltip
                                formatter={(value: number) => [formatInr(value), "Avg"]}
                                labelFormatter={(lbl) => `Run #${String(lbl)}`}
                                contentStyle={{ fontSize: "11px", borderRadius: "8px" }}
                              />
                              <Area
                                type="monotone"
                                dataKey="avg_price"
                                stroke="#166534"
                                strokeWidth={2}
                                fill="#dcfce7"
                                isAnimationActive={false}
                              />
                            </AreaChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    )}

                    <div className="rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-700">
                        SKUs in Cluster ({activeCluster.members.length})
                      </div>
                      <div className="divide-y divide-slate-100">
                        {activeCluster.members.map((m) => (
                          <button
                            key={`${m.sku_id}-${m.district}`}
                            type="button"
                            onClick={() => onOpenCluster?.(activeCluster.id, m.sku_id, m.location_id)}
                            className="w-full text-left px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-emerald-50/60 transition"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-medium text-slate-800">{m.sku_name}</p>
                              <p className="text-[10px] text-slate-500">{m.district}</p>
                            </div>
                            <span className="font-semibold text-slate-900 tabular-nums shrink-0">
                              {formatInr(m.price)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-slate-500">No active cluster linked yet.</p>
                )}

                {activeChat.latest_order && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">Latest Order</p>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-bold ${
                          activeChat.latest_order.status === "pending_approval"
                            ? "bg-amber-100 text-amber-800"
                            : activeChat.latest_order.status === "confirmed"
                            ? "bg-emerald-100 text-[#166534]"
                            : "bg-rose-100 text-rose-700"
                        }`}
                      >
                        {activeChat.latest_order.status.replace("_", " ").toUpperCase()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between font-semibold text-slate-900">
                      <span>#{activeChat.latest_order.order_number}</span>
                      <span className="tabular-nums">{formatInr(activeChat.latest_order.total)}</span>
                    </div>
                    {activeChat.latest_order.items.map((it, idx) => (
                      <p key={idx} className="text-[11px] text-slate-600">
                        {it.sku_name} × {it.qty} ({formatInr(it.unit_price)} each)
                      </p>
                    ))}
                    <p className="text-[10.5px] text-slate-500">{activeChat.latest_order.hub_name}</p>
                    {activeChat.latest_order.route_code && (
                      <p className="text-[10.5px] font-medium text-[#166534]">
                        Route: {activeChat.latest_order.route_code} (Stop #{activeChat.latest_order.stop_sequence}) ·{" "}
                        {activeChat.latest_order.eta_window}
                      </p>
                    )}
                    {activeChat.latest_order.status === "pending_approval" && (
                      <div className="flex gap-1.5 pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleOrderDecision(true)}
                          className="flex-1 rounded-lg bg-[#166534] py-1.5 text-[11px] font-semibold text-white hover:bg-[#14532D] disabled:opacity-50"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleOrderDecision(false)}
                          className="flex-1 rounded-lg border border-rose-200 bg-white py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
