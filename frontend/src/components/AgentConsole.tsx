import { useEffect, useState } from "react";
import { CheckCircle2, Clock, Headphones, Lock, Scale, Send, ShieldCheck, Truck, XCircle } from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, formatInr, formatTimeIst } from "../lib/api";
import type { AgentItem, QueueItem } from "../types";

interface AgentConsoleProps {
  refreshSignal: number;
  onSelectRetailerPhone?: (phone: string) => void;
  onDataMutated: () => void;
}

export function AgentConsole({
  refreshSignal,
  onSelectRetailerPhone,
  onDataMutated,
}: AgentConsoleProps) {
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [includeAllActive, setIncludeAllActive] = useState(true);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);

  const loadConsole = async () => {
    try {
      const [agentList, queueList] = await Promise.all([
        api.getAgents(),
        api.getQueue(selectedAgentId, includeAllActive),
      ]);
      setAgents(agentList);
      setQueue(queueList);
      if (queueList.length > 0) {
        const stillExists = queueList.some((q) => q.conversation_id === selectedConvId);
        if (!stillExists) setSelectedConvId(queueList[0].conversation_id);
      } else {
        setSelectedConvId(null);
      }
    } catch {
      // keep existing UI state on transient poll error
    }
  };

  useEffect(() => {
    void loadConsole();
  }, [selectedAgentId, includeAllActive, refreshSignal]);

  const activeChat = queue.find((q) => q.conversation_id === selectedConvId) ?? queue[0] ?? null;

  const actingAgentId =
    activeChat?.assigned_agent_id ?? selectedAgentId ?? agents[0]?.id ?? 1;

  const handleSendReply = async (text?: string) => {
    if (!activeChat) return;
    const msg = (text ?? replyText).trim();
    if (!msg) return;
    setBusy(true);
    try {
      await api.sendAgentReply(activeChat.conversation_id, actingAgentId, msg);
      if (!text) setReplyText("");
      await loadConsole();
      onDataMutated();
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPayment = async (approved: boolean) => {
    if (!activeChat?.payment) return;
    setBusy(true);
    try {
      await api.verifyPayment(
        activeChat.payment.id,
        actingAgentId,
        approved,
        approved ? "UTR verified via Agent Console" : "UTR mismatch"
      );
      await loadConsole();
      onDataMutated();
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!activeChat) return;
    setBusy(true);
    try {
      await api.resolveChat(activeChat.conversation_id);
      await loadConsole();
      onDataMutated();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-800 bg-slate-900/90 overflow-hidden shadow-xl">
      {/* Agent Switcher Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/70 px-4 py-3">
        <div className="flex items-center gap-2">
          <Headphones className="h-4 w-4 text-emerald-400" />
          <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
            Human Agent Web Console
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedAgentId(null)}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
              selectedAgentId === null
                ? "bg-emerald-600 text-white"
                : "border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
            }`}
          >
            All Agents
          </button>
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setSelectedAgentId(a.id)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                selectedAgentId === a.id
                  ? "bg-emerald-600 text-white"
                  : "border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
              }`}
            >
              {a.name} ({a.active_queue_count}/{a.max_concurrent_chats})
            </button>
          ))}
          <label className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={includeAllActive}
              onChange={(e) => setIncludeAllActive(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 accent-emerald-500"
            />
            Show UTR / Alert Chats
          </label>
        </div>
      </div>

      {/* 3-Column Console Body */}
      <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-[460px] overflow-hidden">
        {/* Column 1: Waiting Queue */}
        <div className="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-950/40 overflow-y-auto p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-1">
            <span>Waiting Queue</span>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">{queue.length}</span>
          </div>

          {queue.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
              No retailers currently waiting. Ask for an agent (<span className="font-mono">3</span>) or submit a UTR in WhatsApp!
            </div>
          ) : (
            queue.map((item) => {
              const selected = activeChat?.conversation_id === item.conversation_id;
              const isUtrPending = item.payment?.status === "utr_submitted";
              return (
                <button
                  key={item.conversation_id}
                  type="button"
                  onClick={() => {
                    setSelectedConvId(item.conversation_id);
                    onSelectRetailerPhone?.(item.retailer.phone);
                  }}
                  className={`w-full text-left rounded-xl border p-2.5 transition ${
                    selected
                      ? "border-emerald-500/70 bg-emerald-500/10"
                      : "border-slate-800 bg-slate-900/70 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-100 truncate">
                      {item.retailer.shop_name || item.retailer.phone}
                    </p>
                    <span className="shrink-0 text-[10px] text-slate-400">
                      {formatTimeIst(item.updated_at)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {item.retailer.district || "UP"} · {item.assigned_agent_name || "Bot"}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {isUtrPending && (
                      <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                        UTR Pending
                      </span>
                    )}
                    {item.state === "HUMAN_HANDOVER" && !isUtrPending && (
                      <span className="rounded-full bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                        Handover
                      </span>
                    )}
                    {item.is_load_balanced && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                        <Scale className="h-2.5 w-2.5" /> Load Balanced
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Column 2: Active Chat & Reply Bar */}
        <div className="lg:col-span-5 flex flex-col border-b lg:border-b-0 lg:border-r border-slate-800 overflow-hidden">
          {activeChat ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5 bg-slate-950/30">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {activeChat.retailer.shop_name || activeChat.retailer.phone}
                    {activeChat.latest_order ? ` · #${activeChat.latest_order.order_number}` : ""}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {activeChat.retailer.owner_name || "Retailer"} · {activeChat.retailer.district} (Pin{" "}
                    {activeChat.retailer.pin_code || "N/A"})
                    {activeChat.is_load_balanced && activeChat.primary_agent_name
                      ? ` · Overflow from ${activeChat.primary_agent_name}`
                      : ""}
                  </p>
                </div>
                {activeChat.state === "HUMAN_HANDOVER" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolve()}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300 transition"
                  >
                    Resolve
                  </button>
                )}
              </div>

              {/* Conversation Log */}
              <div className="flex-1 overflow-y-auto p-3 space-y-2 max-h-[340px]">
                {activeChat.messages.map((m) => {
                  const fromRetailer = m.direction === "inbound";
                  return (
                    <div key={m.id} className={`flex ${fromRetailer ? "justify-start" : "justify-end"}`}>
                      <div
                        className={`max-w-[85%] rounded-xl px-3 py-2 text-xs ${
                          fromRetailer
                            ? "bg-slate-800 text-slate-100"
                            : m.direction === "outbound_agent"
                            ? "bg-emerald-600/25 border border-emerald-500/40 text-emerald-50"
                            : "bg-slate-800/60 border border-slate-700 text-slate-300"
                        }`}
                      >
                        <p className="whitespace-pre-wrap">{m.body}</p>
                        <p className="mt-1 text-[10px] text-slate-400 text-right">
                          {formatTimeIst(m.timestamp)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* UTR Payment Verification Bar */}
              {activeChat.payment && activeChat.payment.status === "utr_submitted" && (
                <div className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2">
                  <div className="text-xs">
                    <span className="font-semibold text-amber-300">
                      UTR: {activeChat.payment.utr_number}
                    </span>
                    <span className="ml-2 text-slate-300">
                      {formatInr(activeChat.payment.amount)} · #{activeChat.payment.order_number}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyPayment(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Verify UTR
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyPayment(false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 transition disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                </div>
              )}

              {/* Quick Agent Reply Templates & Input */}
              <div className="border-t border-slate-800 p-3 space-y-2 bg-slate-950/50">
                <div className="flex flex-wrap gap-1.5">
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
                    className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300 transition"
                  >
                    + Quote Cluster Best Rate
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void handleSendReply("Aapka order morning dispatch slot mein priority par rakh diya hai.")
                    }
                    className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300 transition"
                  >
                    + Confirm Dispatch Priority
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
                    placeholder={`Reply to ${activeChat.retailer.shop_name || "retailer"} on WhatsApp...`}
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy || !replyText.trim()}
                    className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" /> Reply
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-500">
              Select a retailer from the queue to inspect cluster pricing & reply.
            </div>
          )}
        </div>

        {/* Column 3: Live Cluster Prices + 24h Trend + Lock + Dispatch */}
        <div className="lg:col-span-4 overflow-y-auto p-3.5 space-y-3 bg-slate-950/30">
          {activeChat?.cluster ? (
            <>
              <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Owned Price Cluster
                  </span>
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    Active
                  </span>
                </div>
                <p className="mt-1 text-xs font-semibold text-slate-100">{activeChat.cluster.label}</p>

                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                    <p className="text-[10px] text-slate-400">Min</p>
                    <p className="text-xs font-bold text-slate-100">{formatInr(activeChat.cluster.min_price)}</p>
                  </div>
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2">
                    <p className="text-[10px] text-emerald-300">Avg</p>
                    <p className="text-xs font-bold text-emerald-300">{formatInr(activeChat.cluster.avg_price)}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                    <p className="text-[10px] text-slate-400">Max</p>
                    <p className="text-xs font-bold text-slate-100">{formatInr(activeChat.cluster.max_price)}</p>
                  </div>
                </div>
              </div>

              {/* 24-Hour Price Trend Chart (Bonus #1) */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  24-Hour Cluster Trend
                </p>
                <div className="h-32 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={activeChat.cluster.trend_24h}>
                      <defs>
                        <linearGradient id="gramikGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <XAxis
                        dataKey="recorded_at"
                        tickFormatter={(v) => formatTimeIst(String(v))}
                        tick={{ fontSize: 9, fill: "#64748b" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        domain={["dataMin - 15", "dataMax + 15"]}
                        tick={{ fontSize: 9, fill: "#64748b" }}
                        width={36}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0f172a",
                          border: "1px solid #334155",
                          borderRadius: "8px",
                          fontSize: "11px",
                        }}
                        formatter={(val) => [`Rs. ${val}`, "Avg"]}
                      />
                      <Area
                        type="monotone"
                        dataKey="avg_price"
                        stroke="#10b981"
                        strokeWidth={2}
                        fill="url(#gramikGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Live SKU-Location Rates in Cluster */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  Live Cluster Rates
                </p>
                <div className="space-y-1.5 max-h-28 overflow-y-auto">
                  {activeChat.cluster.members.map((m, idx) => (
                    <div
                      key={`${m.sku_id}-${m.district}-${idx}`}
                      className="flex items-center justify-between text-[11px]"
                    >
                      <span className="text-slate-300 truncate pr-2">
                        {m.sku_name} ({m.district})
                      </span>
                      <span className="font-mono font-semibold text-emerald-300 shrink-0">
                        {formatInr(m.price)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-500">
              No cluster context attached yet.
            </div>
          )}

          {/* Price Lock & Dispatch Badges */}
          {activeChat?.active_price_lock && (
            <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                <Lock className="h-3.5 w-3.5" />
                Locked: {formatInr(activeChat.active_price_lock.locked_price)}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-200">
                <Clock className="h-3 w-3" />
                {Math.ceil(activeChat.active_price_lock.seconds_remaining / 60)}m left
              </span>
            </div>
          )}

          {activeChat?.latest_order && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                  <Truck className="h-3.5 w-3.5 text-emerald-400" />
                  {activeChat.latest_order.dark_store || "UP Dark Store"}
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-300">
                  <ShieldCheck className="h-3 w-3" /> {activeChat.latest_order.payment_status}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Order #{activeChat.latest_order.order_number} · {formatInr(activeChat.latest_order.total)}
              </p>
              {activeChat.latest_order.route_code && (
                <p className="text-[11px] text-emerald-300">
                  Route {activeChat.latest_order.route_code} (Stop #{activeChat.latest_order.stop_sequence}) ·{" "}
                  {activeChat.latest_order.eta_window}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
