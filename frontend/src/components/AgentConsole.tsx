import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronRight,
  Clock,
  Headphones,
  Loader2,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Truck,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, formatInr, formatTimeIst } from "../lib/api";
import {
  formatRsAxis,
  humanizeHandoverReason,
  humanizePaymentStatus,
  parseErrorMessage,
} from "../lib/format";
import type { AgentItem, QueueItem } from "../types";

interface AgentConsoleProps {
  agents: AgentItem[];
  allQueue: QueueItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedRetailerPhone?: string;
  onSelectRetailerPhone?: (phone: string) => void;
  onDataMutated: () => void;
  compactSplit?: boolean;
}

type QueueFilter = "action" | "utr" | "alerts" | "all";

function getQueuePriority(item: QueueItem): number {
  if (item.payment?.status === "utr_submitted") return 0;
  if (item.state === "HUMAN_HANDOVER") return 1;
  if (item.state === "AWAITING_UTR") return 2;
  return 3;
}

function toneBadgeClasses(tone: "emerald" | "amber" | "sky" | "rose" | "slate"): string {
  switch (tone) {
    case "emerald":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "amber":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "sky":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "rose":
      return "border-rose-200 bg-rose-50 text-rose-800";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function AgentConsole({
  agents,
  allQueue,
  loading,
  error,
  onRetry,
  selectedRetailerPhone,
  onSelectRetailerPhone,
  onDataMutated,
  compactSplit = false,
}: AgentConsoleProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("action");
  const [selectedConvId, setSelectedConvId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showContext, setShowContext] = useState(true);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const agentScopedQueue = useMemo(() => {
    if (selectedAgentId === null) return allQueue;
    return allQueue.filter((q) => q.assigned_agent_id === selectedAgentId);
  }, [allQueue, selectedAgentId]);

  const counts = useMemo(() => {
    let action = 0;
    let utr = 0;
    let alerts = 0;
    for (const q of agentScopedQueue) {
      const isUtr = q.payment?.status === "utr_submitted";
      if (isUtr) utr += 1;
      if (q.state === "HUMAN_HANDOVER" || isUtr || q.state === "AWAITING_UTR") action += 1;
      if (q.state === "PRICE_ALERT_SENT") alerts += 1;
    }
    return { action, utr, alerts, all: agentScopedQueue.length };
  }, [agentScopedQueue]);

  const filteredQueue = useMemo(() => {
    const base = agentScopedQueue.filter((item) => {
      const isUtr = item.payment?.status === "utr_submitted";
      if (queueFilter === "utr") return isUtr;
      if (queueFilter === "alerts") return item.state === "PRICE_ALERT_SENT";
      if (queueFilter === "action") {
        return item.state === "HUMAN_HANDOVER" || isUtr || item.state === "AWAITING_UTR";
      }
      return true;
    });
    return [...base].sort((a, b) => {
      const diff = getQueuePriority(a) - getQueuePriority(b);
      if (diff !== 0) return diff;
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });
  }, [agentScopedQueue, queueFilter]);

  useEffect(() => {
    if (filteredQueue.length === 0) {
      setSelectedConvId(null);
      return;
    }
    const stillExists = filteredQueue.some((q) => q.conversation_id === selectedConvId);
    if (!stillExists) {
      setSelectedConvId(filteredQueue[0].conversation_id);
    }
  }, [filteredQueue, selectedConvId]);

  const activeChat = filteredQueue.find((q) => q.conversation_id === selectedConvId) ?? filteredQueue[0] ?? null;

  // Scroll only inside the message thread when switching chats or receiving new messages
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeChat?.conversation_id, activeChat?.messages.length]);

  const actingAgentId = activeChat?.assigned_agent_id ?? selectedAgentId ?? agents[0]?.id ?? 1;

  const trendStats = useMemo(() => {
    const pts = activeChat?.cluster?.trend_24h ?? [];
    if (pts.length < 2) return null;
    const first = pts[0].avg_price;
    const last = pts[pts.length - 1].avg_price;
    const deltaPct = first > 0 ? ((last - first) / first) * 100 : 0;
    return { deltaPct, rising: deltaPct >= 0 };
  }, [activeChat?.cluster?.trend_24h]);

  const handleSendReply = async (text?: string) => {
    if (!activeChat) return;
    const msg = (text ?? replyText).trim();
    if (!msg) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.sendAgentReply(activeChat.conversation_id, actingAgentId, msg);
      if (!text) setReplyText("");
      onDataMutated();
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Failed to send reply."));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPayment = async (approved: boolean) => {
    if (!activeChat?.payment) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.verifyPayment(
        activeChat.payment.id,
        actingAgentId,
        approved,
        approved ? "UTR verified via Agent Desk" : "UTR mismatch"
      );
      onDataMutated();
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Payment verification failed."));
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!activeChat) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.resolveChat(activeChat.conversation_id);
      onDataMutated();
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Could not resolve conversation."));
    } finally {
      setBusy(false);
    }
  };

  const filterTabs: Array<{ id: QueueFilter; label: string; count: number; urgent?: boolean }> = [
    { id: "action", label: "Needs Action", count: counts.action, urgent: counts.action > 0 },
    { id: "utr", label: "UTR Check", count: counts.utr, urgent: counts.utr > 0 },
    { id: "alerts", label: "Alerts Sent", count: counts.alerts },
    { id: "all", label: "All", count: counts.all },
  ];

  const activeCluster = activeChat?.cluster ?? null;
  const activePaymentTone = activeChat?.latest_order
    ? humanizePaymentStatus(activeChat.latest_order.payment_status)
    : null;

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-sm">
      {/* Top Bar: Agent Workload Pills + Queue Priority Tabs */}
      <div className="border-b border-slate-200 bg-slate-50/80 px-3.5 py-2.5 space-y-2 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Headphones className="h-4 w-4 text-[#166534]" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Agent Desk
            </h2>
            <span className="hidden sm:inline text-[11px] text-slate-500">
              · Handover queue &amp; live cluster pricing
            </span>
          </div>

          {/* Agent Switcher with Visual Load Meters */}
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
            {agents.map((a) => {
              const selected = selectedAgentId === a.id;
              const pct = a.max_concurrent_chats > 0
                ? Math.min(100, Math.round((a.active_queue_count / a.max_concurrent_chats) * 100))
                : 0;
              const barColor =
                pct >= 100 ? "bg-rose-500" : pct >= 75 ? "bg-amber-500" : "bg-emerald-500";
              return (
                <button
                  key={a.id}
                  type="button"
                  title={`${a.name} · ${a.owned_clusters_count} clusters · Districts: ${a.primary_districts.join(", ") || "All"}`}
                  onClick={() => setSelectedAgentId(a.id)}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                    selected
                      ? "border-[#166534] bg-emerald-50 text-[#166534] ring-1 ring-[#166534]/20"
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                  }`}
                >
                  <span className="font-semibold">{a.name.split(" ")[0]}</span>
                  <span className="hidden 2xl:inline text-slate-500 font-normal">
                    {a.name.split(" ").slice(1).join(" ")}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono tabular-nums text-slate-500">
                    <span className="inline-block h-1.5 w-6 rounded-full bg-slate-200 overflow-hidden">
                      <span className={`block h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                    </span>
                    {a.active_queue_count}/{a.max_concurrent_chats}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Segmented Queue Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/60 p-0.5">
            {filterTabs.map((tab) => {
              const active = queueFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setQueueFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    active
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0 text-[10px] font-bold tabular-nums ${
                      tab.urgent && !active
                        ? "bg-amber-500 text-white"
                        : active && tab.urgent
                        ? "bg-emerald-100 text-[#166534]"
                        : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <span className="hidden md:inline text-[11px] text-slate-500">
            {queueFilter === "action"
              ? "Showing only retailers needing human reply or UTR check"
              : queueFilter === "alerts"
              ? "Automated M5 broadcast recipients (no agent needed unless they reply)"
              : queueFilter === "utr"
              ? "Pending 12-digit UPI UTR verification"
              : "All active conversations including alert recipients"}
          </span>
        </div>
      </div>

      {/* 3-Column Body */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* Column 1: Prioritized Queue */}
        <div
          className={`w-full ${
            compactSplit ? "lg:w-[215px] 2xl:w-[260px]" : "lg:w-[260px] 2xl:w-[300px]"
          } shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40 overflow-y-auto thin-scroll p-2.5 space-y-1.5 max-h-[220px] lg:max-h-none`}
        >
          {loading && allQueue.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-center space-y-2 mt-1">
              <Loader2 className="mx-auto h-5 w-5 animate-spin text-[#166534]" />
              <p className="text-xs font-semibold text-slate-700">Loading queue…</p>
            </div>
          ) : error && allQueue.length === 0 ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-center space-y-2 mt-1">
              <AlertCircle className="mx-auto h-5 w-5 text-rose-600" />
              <p className="text-xs font-semibold text-rose-900">Couldn&apos;t load queue</p>
              <p className="text-[11px] text-rose-700 leading-relaxed">{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800 transition"
              >
                <RefreshCw className="h-3 w-3" /> Retry
              </button>
            </div>
          ) : filteredQueue.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-center space-y-2 mt-1">
              <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-500" />
              <p className="text-xs font-semibold text-slate-800">
                {queueFilter === "action"
                  ? "Queue is all caught up"
                  : queueFilter === "utr"
                  ? "No UTRs awaiting review"
                  : "No matching chats"}
              </p>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                {queueFilter === "action"
                  ? "Reply '3' (or reply to a price alert) in Retailer Phone to trigger handover."
                  : "Switch filter tabs above to inspect other conversations."}
              </p>
              {queueFilter === "action" && counts.alerts > 0 && (
                <button
                  type="button"
                  onClick={() => setQueueFilter("alerts")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 transition"
                >
                  View {counts.alerts} alert chats <ChevronRight className="h-3 w-3" />
                </button>
              )}
            </div>
          ) : (
            filteredQueue.map((item) => {
              const selected = activeChat?.conversation_id === item.conversation_id;
              const syncedWithPhone =
                Boolean(selectedRetailerPhone) && item.retailer.phone === selectedRetailerPhone;
              const isUtrPending = item.payment?.status === "utr_submitted";
              const isHandover = item.state === "HUMAN_HANDOVER";
              const reasonLabel = humanizeHandoverReason(item.handover_reason);
              const lastMsg = item.messages[item.messages.length - 1];
              const preview = lastMsg ? lastMsg.body.replace(/\s+/g, " ").trim() : "No messages yet";

              return (
                <button
                  key={item.conversation_id}
                  type="button"
                  onClick={() => {
                    setSelectedConvId(item.conversation_id);
                    onSelectRetailerPhone?.(item.retailer.phone);
                  }}
                  className={`w-full text-left rounded-xl border p-2.5 transition relative ${
                    selected
                      ? "border-emerald-300 bg-white shadow-sm ring-1 ring-emerald-200/60 border-l-[3px] border-l-[#166534]"
                      : "border-slate-200/80 bg-white/80 hover:bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <p className="text-xs font-semibold text-slate-900 leading-snug">
                      {item.retailer.shop_name || item.retailer.phone}
                    </p>
                    <span className="shrink-0 text-[10px] text-slate-500 tabular-nums pt-0.5">
                      {formatTimeIst(item.updated_at)}
                    </span>
                  </div>

                  <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                    {item.retailer.district || "UP"} ·{" "}
                    {item.assigned_agent_name ? (
                      <span className="font-medium text-slate-700">
                        {item.assigned_agent_name.split(" ")[0]}
                      </span>
                    ) : (
                      <span>Auto-bot</span>
                    )}
                    {syncedWithPhone && (
                      <span className="ml-1 text-[10px] font-semibold text-[#166534]">· In phone</span>
                    )}
                  </p>

                  <p className="mt-1 text-[11px] text-slate-600 line-clamp-1">{preview}</p>

                  <div className="mt-2 flex flex-wrap gap-1">
                    {isUtrPending && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                        UTR Review
                      </span>
                    )}
                    {isHandover && !isUtrPending && (
                      <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
                        Needs Agent
                      </span>
                    )}
                    {item.state === "AWAITING_UTR" && !isUtrPending && (
                      <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                        Awaiting UTR
                      </span>
                    )}
                    {item.state === "PRICE_ALERT_SENT" && !isUtrPending && (
                      <span className="rounded-full border border-amber-200/70 bg-amber-50/60 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                        Alert Sent
                      </span>
                    )}
                    {item.is_load_balanced && (
                      <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                        <Scale className="h-2.5 w-2.5" /> Overflow
                      </span>
                    )}
                    {reasonLabel && isHandover && (
                      <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                        {reasonLabel}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Column 2: Active Conversation & Reply Composer */}
        <div className="flex-1 min-w-0 flex flex-col border-b lg:border-b-0 border-slate-200 min-h-0 bg-white">
          {activeChat ? (
            <>
              {/* Thread Header */}
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2.5 bg-white shrink-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-[13.5px] font-bold text-slate-900 truncate">
                      {activeChat.retailer.shop_name || activeChat.retailer.phone}
                    </h3>
                    {activeChat.latest_order && (
                      <span className="rounded-md bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-700">
                        #{activeChat.latest_order.order_number}
                      </span>
                    )}
                    {activeChat.is_load_balanced && activeChat.primary_agent_name && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        <Scale className="h-2.5 w-2.5" />
                        Overflow from {activeChat.primary_agent_name.split(" ")[0]}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                    {activeChat.retailer.owner_name || "Retailer"} · {activeChat.retailer.district || "UP"} (PIN{" "}
                    {activeChat.retailer.pin_code || "—"})
                    {activeChat.handover_reason && (
                      <> · {humanizeHandoverReason(activeChat.handover_reason)}</>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {activeChat.state === "HUMAN_HANDOVER" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleResolve()}
                      title="Close handover and return conversation to the bot"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-[#166534] hover:bg-emerald-100 transition disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Resolve
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowContext((v) => !v)}
                    title={showContext ? "Hide pricing sidebar" : "Show pricing sidebar"}
                    className="hidden lg:inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 transition"
                  >
                    {showContext ? (
                      <PanelRightClose className="h-3.5 w-3.5" />
                    ) : (
                      <PanelRightOpen className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden 2xl:inline">Context</span>
                  </button>
                </div>
              </div>

              {/* Unmissable UTR Verification Banner */}
              {activeChat.payment && activeChat.payment.status === "utr_submitted" && (
                <div className="mx-3 mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 shrink-0">
                  <div className="text-xs leading-snug">
                    <p className="font-bold text-amber-900">
                      Verify UPI Payment · UTR{" "}
                      <code className="rounded bg-white px-1.5 py-0.5 font-mono text-amber-950 border border-amber-200">
                        {activeChat.payment.utr_number}
                      </code>
                    </p>
                    <p className="text-[11px] text-amber-800 mt-0.5 tabular-nums">
                      {formatInr(activeChat.payment.amount)} for order #{activeChat.payment.order_number}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyPayment(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#14532D] transition disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Verify &amp; Dispatch
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyPayment(false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 transition disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                </div>
              )}

              {/* Scrollable Message Thread */}
              <div
                ref={chatScrollRef}
                className="flex-1 min-h-0 overflow-y-auto thin-scroll px-3.5 py-3 space-y-2.5 bg-[#F8FAF8]"
              >
                {activeChat.messages.map((m) => {
                  const fromRetailer = m.direction === "inbound";
                  const isAlert = m.direction === "outbound_alert";
                  const isAgent = m.direction === "outbound_agent";
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${fromRetailer ? "items-start" : "items-end"}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[12.5px] leading-[1.45] shadow-[0_1px_1px_rgba(15,23,42,0.04)] ${
                          fromRetailer
                            ? "rounded-tl-sm border border-slate-200 bg-white text-slate-900"
                            : isAgent
                            ? "rounded-tr-sm border border-emerald-200 bg-[#ECFDF3] text-slate-900 border-r-[3px] border-r-[#166534]"
                            : isAlert
                            ? "rounded-tr-sm border border-amber-200 bg-[#FFFBEB] text-slate-900 border-r-[3px] border-r-amber-500"
                            : "rounded-tr-sm border border-slate-200 bg-slate-100 text-slate-800"
                        }`}
                      >
                        <div className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide">
                          {fromRetailer ? (
                            <span className="text-slate-500">
                              {activeChat.retailer.owner_name || "Retailer"}
                            </span>
                          ) : isAgent ? (
                            <span className="inline-flex items-center gap-1 text-[#166534]">
                              <Headphones className="h-3 w-3" /> Sales Agent
                            </span>
                          ) : isAlert ? (
                            <span className="inline-flex items-center gap-1 text-amber-700">
                              <Zap className="h-3 w-3" /> Auto Price Alert
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <Bot className="h-3 w-3" /> Gramik Bot
                            </span>
                          )}
                        </div>
                        <p className="whitespace-pre-wrap break-words">{m.body}</p>
                        <p className="mt-1 text-[10px] text-slate-500 text-right tabular-nums">
                          {formatTimeIst(m.timestamp)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Inline Error */}
              {errorMsg && (
                <div className="flex items-center justify-between gap-2 border-t border-rose-200 bg-rose-50 px-3.5 py-1.5 text-[11px] text-rose-800 shrink-0">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                    {errorMsg}
                  </span>
                  <button
                    type="button"
                    onClick={() => setErrorMsg(null)}
                    aria-label="Dismiss error"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Quick Templates & Reply Input */}
              <div className="border-t border-slate-200 bg-white px-3.5 py-2.5 space-y-2 shrink-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px] font-semibold text-slate-500 mr-0.5">
                    One-click send:
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void handleSendReply(
                        `Namaste ${activeChat.retailer.owner_name || "ji"}, ${
                          activeChat.cluster?.members[0]?.sku_name ?? "DAP 50kg"
                        } ka aaj ka best rate Rs. ${Math.round(
                          activeChat.cluster?.min_price ?? 1345
                        )} hai. Kitna chahiye?`
                      )
                    }
                    className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-[#166534] hover:bg-emerald-100 transition disabled:opacity-50"
                  >
                    Quote best rate ({formatInr(activeChat.cluster?.min_price ?? 1345)})
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void handleSendReply("Aapka order morning dispatch slot mein priority par rakh diya hai.")
                    }
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 transition disabled:opacity-50"
                  >
                    Confirm morning dispatch
                  </button>
                </div>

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
                    placeholder="Type WhatsApp reply…"
                    className="flex-1 min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
                  />
                  <button
                    type="submit"
                    disabled={busy || !replyText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#166534] px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#14532D] transition disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Reply
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center space-y-2 bg-[#F8FAF8]">
              <Headphones className="h-8 w-8 text-slate-300" />
              <p className="text-sm font-semibold text-slate-700">No conversation selected</p>
              <p className="max-w-xs text-xs text-slate-500">
                Choose a waiting retailer from the queue, or send{" "}
                <strong className="text-slate-700">3</strong> in Retailer Phone to request a live agent.
              </p>
            </div>
          )}
        </div>

        {/* Column 3: Live Pricing & Logistics Context */}
        {showContext && (
          <div
            className={`w-full ${
              compactSplit ? "lg:w-[250px] 2xl:w-[300px]" : "lg:w-[300px] 2xl:w-[340px]"
            } shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 bg-slate-50/60 overflow-y-auto thin-scroll p-3 space-y-3`}
          >
            {activeCluster ? (
              <>
                {/* Cluster Price Summary */}
                <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                      Price Cluster #{activeCluster.id}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Active
                    </span>
                  </div>
                  <p className="mt-1 text-[13px] font-bold text-slate-900 leading-snug">
                    {activeCluster.label}
                  </p>

                  <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 py-1.5 px-1">
                      <p className="text-[10px] font-medium text-slate-500">Min</p>
                      <p className="text-xs font-bold text-slate-800 tabular-nums">
                        {formatInr(activeCluster.min_price)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 py-1.5 px-1">
                      <p className="text-[10px] font-semibold text-[#166534]">Avg</p>
                      <p className="text-xs font-bold text-[#166534] tabular-nums">
                        {formatInr(activeCluster.avg_price)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 py-1.5 px-1">
                      <p className="text-[10px] font-medium text-slate-500">Max</p>
                      <p className="text-xs font-bold text-slate-800 tabular-nums">
                        {formatInr(activeCluster.max_price)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* 24-Hour Cluster Trend */}
                <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                      24-Hour Trend
                    </p>
                    {trendStats && (
                      <span
                        className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                          trendStats.rising
                            ? "bg-amber-50 text-amber-800 border border-amber-200"
                            : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        }`}
                      >
                        {trendStats.rising ? (
                          <TrendingUp className="h-2.5 w-2.5" />
                        ) : (
                          <TrendingDown className="h-2.5 w-2.5" />
                        )}
                        {trendStats.deltaPct > 0 ? "+" : ""}
                        {trendStats.deltaPct.toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <div className="h-32 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={activeCluster.trend_24h}
                        margin={{ top: 4, right: 4, left: -6, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient id="gramikLightGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#166534" stopOpacity={0.22} />
                            <stop offset="95%" stopColor="#166534" stopOpacity={0.02} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                        <XAxis
                          dataKey="recorded_at"
                          tickFormatter={(v) => formatTimeIst(String(v))}
                          tick={{ fontSize: 9.5, fill: "#64748b" }}
                          axisLine={false}
                          tickLine={false}
                          minTickGap={26}
                        />
                        <YAxis
                          domain={["dataMin - 15", "dataMax + 15"]}
                          tickFormatter={(v) => formatRsAxis(Number(v))}
                          tick={{ fontSize: 9.5, fill: "#64748b" }}
                          width={46}
                          axisLine={false}
                          tickLine={false}
                          tickCount={4}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "#ffffff",
                            border: "1px solid #cbd5e1",
                            borderRadius: "10px",
                            boxShadow: "0 4px 12px rgba(15,23,42,0.08)",
                            fontSize: "11px",
                            color: "#0f172a",
                          }}
                          labelFormatter={(v) => formatTimeIst(String(v))}
                          formatter={(val, name) => {
                            const label =
                              name === "avg_price"
                                ? "Avg"
                                : name === "min_price"
                                ? "Min"
                                : "Max";
                            return [formatInr(Number(val)), label];
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="avg_price"
                          stroke="#166534"
                          strokeWidth={2}
                          fill="url(#gramikLightGrad)"
                          activeDot={{ r: 3.5, fill: "#166534" }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Live SKU-Location Rates */}
                <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                      Live Cluster Rates
                    </p>
                    <span className="text-[10px] text-slate-400 tabular-nums">
                      {activeCluster.members.length} SKU{activeCluster.members.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  {activeCluster.members.length === 0 ? (
                    <p className="rounded-lg bg-slate-50 border border-dashed border-slate-200 px-2.5 py-2 text-[11px] text-slate-500">
                      Cluster was re-balanced on the latest run — check Clusters &amp; Ops for active band members.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto thin-scroll">
                      {activeCluster.members.map((m, idx) => (
                        <div
                          key={`${m.sku_id}-${m.district}-${idx}`}
                          className="flex items-center justify-between gap-2 py-1.5 text-[11.5px]"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-800 truncate">{m.sku_name}</p>
                            <p className="text-[10px] text-slate-500">{m.district}</p>
                          </div>
                          <span className="font-mono font-semibold text-[#166534] tabular-nums shrink-0">
                            {formatInr(m.price)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-3 text-xs text-slate-500">
                No price cluster attached to this chat yet.
              </div>
            )}

            {/* Price Lock */}
            {activeChat?.active_price_lock && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs">
                <div>
                  <span className="inline-flex items-center gap-1 font-bold text-[#166534] tabular-nums">
                    <Lock className="h-3.5 w-3.5" />
                    {formatInr(activeChat.active_price_lock.locked_price)}
                  </span>
                  <p className="text-[10px] text-emerald-800 truncate max-w-[140px]">
                    {activeChat.active_price_lock.sku_name}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10.5px] font-semibold text-[#166534] border border-emerald-200 tabular-nums">
                  <Clock className="h-3 w-3" />
                  {Math.ceil(activeChat.active_price_lock.seconds_remaining / 60)}m left
                </span>
              </div>
            )}

            {/* Order & Dispatch Info */}
            {activeChat?.latest_order && activePaymentTone && (
              <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
                    <Truck className="h-3.5 w-3.5 text-[#166534] shrink-0" />
                    <span>{activeChat.latest_order.dark_store || "UP Dark Store"}</span>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold shrink-0 ${toneBadgeClasses(
                      activePaymentTone.tone
                    )}`}
                  >
                    <ShieldCheck className="h-3 w-3" /> {activePaymentTone.label}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 tabular-nums">
                  Order <strong>#{activeChat.latest_order.order_number}</strong> ·{" "}
                  <strong className="text-slate-900">{formatInr(activeChat.latest_order.total)}</strong>
                </p>
                {activeChat.latest_order.route_code && (
                  <p className="text-[11px] font-medium text-[#166534]">
                    Route {activeChat.latest_order.route_code} (Stop #{activeChat.latest_order.stop_sequence}) ·{" "}
                    {activeChat.latest_order.eta_window}
                  </p>
                )}
              </div>
            )}

            {/* Expandable Technical Details for Reviewers & Engineers */}
            {activeChat && (
              <details className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600">
                <summary className="cursor-pointer font-semibold text-slate-700 select-none">
                  Technical metadata
                </summary>
                <div className="mt-2 space-y-1 font-mono text-[10.5px] text-slate-600 border-t border-slate-100 pt-2">
                  <p>conv_id: {activeChat.conversation_id}</p>
                  <p>state: {activeChat.state}</p>
                  <p>reason: {activeChat.handover_reason ?? "none"}</p>
                  <p>phone: {activeChat.retailer.phone}</p>
                  <p>assigned_agent_id: {activeChat.assigned_agent_id ?? "null"}</p>
                  <p>primary_agent_id: {activeChat.primary_agent_id ?? "null"}</p>
                  <p>load_balanced: {String(activeChat.is_load_balanced)}</p>
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
