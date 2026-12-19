import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Columns2, Layers, Loader2, Play, Sprout, X, Zap } from "lucide-react";
import { AgentConsole } from "./components/AgentConsole";
import { ClustersOps, type OpsTab } from "./components/ClustersOps";
import { WhatsAppSimulator } from "./components/WhatsAppSimulator";
import { api } from "./lib/api";
import { parseErrorMessage } from "./lib/format";
import type {
  AgentItem,
  AlertLogItem,
  ClusterChangeItem,
  ClusterItem,
  DeliveryRouteItem,
  MessageItem,
  PriceRunItem,
  QueueItem,
  RetailerItem,
  SimulatorSendResponse,
  WhatsAppConfigStatus,
} from "./types";

type ViewMode = "split" | "ops";

interface ToastState {
  msg: string;
  isError?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

export default function App() {
  const [view, setView] = useState<ViewMode>("split");
  const [opsTab, setOpsTab] = useState<OpsTab>("clusters");
  const [selectedClusterRequest, setSelectedClusterRequest] = useState<{
    clusterId: number;
    skuId?: number;
    locationId?: number;
  } | null>(null);

  // Centralized cached state (switching views is 0ms, zero blank reloads!)
  const [waConfig, setWaConfig] = useState<WhatsAppConfigStatus | null>(null);
  const [retailers, setRetailers] = useState<RetailerItem[]>([]);
  const [selectedPhone, setSelectedPhone] = useState("+919795000000");
  const [messagesByPhone, setMessagesByPhone] = useState<Record<string, MessageItem[]>>({});
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);

  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [consoleLoading, setConsoleLoading] = useState(true);
  const [consoleError, setConsoleError] = useState<string | null>(null);

  const [clusters, setClusters] = useState<ClusterItem[]>([]);
  const [changes, setChanges] = useState<ClusterChangeItem[]>([]);
  const [runs, setRuns] = useState<PriceRunItem[]>([]);
  const [alerts, setAlerts] = useState<AlertLogItem[]>([]);
  const [routes, setRoutes] = useState<DeliveryRouteItem[]>([]);
  const [opsLoading, setOpsLoading] = useState(true);
  const [opsError, setOpsError] = useState<string | null>(null);
  const [alertedRetailerIds, setAlertedRetailerIds] = useState<Set<number>>(new Set());

  const [wsStatus, setWsStatus] = useState<"connecting" | "live" | "polling">("connecting");
  const [syncing, setSyncing] = useState(false);
  const [runningJob, setRunningJob] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const selectedPhoneRef = useRef(selectedPhone);
  selectedPhoneRef.current = selectedPhone;
  const retailersRef = useRef(retailers);
  retailersRef.current = retailers;

  const inflightDesk = useRef(false);
  const inflightOps = useRef(false);
  const inflightMsg = useRef<Set<string>>(new Set());
  const debounceTimer = useRef<number | null>(null);

  const showToast = useCallback((next: ToastState) => {
    setToast(next);
    window.setTimeout(() => {
      setToast((curr) => (curr?.msg === next.msg ? null : curr));
    }, 6000);
  }, []);

  const refreshRetailers = useCallback(async () => {
    try {
      const list = await api.getRetailers("", 100);
      setRetailers(list);
      if (list.length > 0 && !list.some((r) => r.phone === selectedPhoneRef.current)) {
        setSelectedPhone(list[0].phone);
      }
    } catch {
      // ignore transient errors; existing cache stays visible
    }
  }, []);

  const refreshDesk = useCallback(async () => {
    if (inflightDesk.current) return;
    inflightDesk.current = true;
    setSyncing(true);
    try {
      const [agentsData, queueData] = await Promise.all([api.getAgents(), api.getQueue(null, true)]);
      setAgents(agentsData);
      setQueue(queueData);
      setConsoleError(null);
    } catch (err) {
      setConsoleError(parseErrorMessage(err, "Could not load Agent Desk."));
    } finally {
      setConsoleLoading(false);
      setSyncing(false);
      inflightDesk.current = false;
    }
  }, []);

  const refreshOps = useCallback(async () => {
    if (inflightOps.current) return;
    inflightOps.current = true;
    setSyncing(true);
    try {
      const [c, ch, r, al, rt] = await Promise.all([
        api.getClusters(),
        api.getClusterChanges(50),
        api.getRuns(24),
        api.getAlerts(60),
        api.getRoutes(),
      ]);
      setClusters(c);
      setChanges(ch);
      setRuns(r);
      setAlerts(al);
      setRoutes(rt);
      setOpsError(null);
    } catch (err) {
      setOpsError(parseErrorMessage(err, "Could not load clusters & feed data."));
    } finally {
      setOpsLoading(false);
      setSyncing(false);
      inflightOps.current = false;
    }
  }, []);

  const loadMessagesForPhone = useCallback(async (phone: string, showSpinner = false) => {
    const retailer = retailersRef.current.find((r) => r.phone === phone);
    if (!retailer) {
      setMessagesByPhone((prev) => (prev[phone] ? prev : { ...prev, [phone]: [] }));
      return;
    }
    if (inflightMsg.current.has(phone)) return;
    inflightMsg.current.add(phone);
    if (showSpinner) setMessagesLoading(true);
    try {
      const data = await api.getRetailerMessages(retailer.id);
      setMessagesByPhone((prev) => ({ ...prev, [phone]: data }));
      setMessagesError(null);
    } catch (err) {
      setMessagesError(parseErrorMessage(err, "Could not load chat history."));
    } finally {
      if (showSpinner) setMessagesLoading(false);
      inflightMsg.current.delete(phone);
    }
  }, []);

  // Wave 1: essential startup data for Live Demo (fast first paint)
  useEffect(() => {
    void api.getWhatsAppConfig().then(setWaConfig).catch(() => {});
    void Promise.all([refreshRetailers(), refreshDesk()]).then(() => {
      // Wave 2: warm Clusters & Feed cache right after first paint so tab switching is instant
      void refreshOps();
    });
  }, [refreshRetailers, refreshDesk, refreshOps]);

  // Fetch messages when selected phone changes (cached instantly if already loaded)
  useEffect(() => {
    if (!retailers.length) return;
    const hasCache = Boolean(messagesByPhone[selectedPhone]?.length);
    void loadMessagesForPhone(selectedPhone, !hasCache);
  }, [selectedPhone, retailers.length, loadMessagesForPhone]);

  // Debounced, event-scoped WebSocket updates (zero request storms!)
  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${window.location.host}/ws/live`;
    let socket: WebSocket | null = null;
    let closed = false;
    let everOpened = false;
    let failures = 0;

    const schedule = (fn: () => void) => {
      if (debounceTimer.current !== null) window.clearTimeout(debounceTimer.current);
      debounceTimer.current = window.setTimeout(fn, 300);
    };

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(wsUrl);
      socket.onopen = () => {
        everOpened = true;
        failures = 0;
        setWsStatus("live");
      };
      socket.onclose = () => {
        if (closed) return;
        failures += 1;
        setWsStatus("polling");
        if (!everOpened && failures >= 2) return;
        window.setTimeout(connect, everOpened ? 3000 : 5000);
      };
      socket.onmessage = (evt) => {
        try {
          const event = JSON.parse(evt.data as string) as { type: string; payload?: Record<string, unknown> };
          if (event.type === "retailer_updated") {
            schedule(() => {
              void refreshRetailers();
              void refreshOps();
            });
          } else if (event.type === "chat_updated" || event.type === "agent_queue_update") {
            const eventPhone = typeof event.payload?.phone === "string" ? event.payload.phone : null;
            schedule(() => {
              void refreshDesk();
              if (eventPhone && eventPhone === selectedPhoneRef.current) {
                void loadMessagesForPhone(eventPhone, false);
              }
            });
          } else if (event.type === "alerts_dispatched") {
            const ids = Array.isArray(event.payload?.retailer_ids) ? (event.payload!.retailer_ids as number[]) : [];
            if (ids.length > 0) setAlertedRetailerIds(new Set(ids));
            schedule(() => {
              void refreshOps();
              void refreshDesk();
              void loadMessagesForPhone(selectedPhoneRef.current, false);
            });
          } else if (event.type === "price_run_completed" || event.type === "route_updated") {
            schedule(() => {
              void refreshOps();
              void refreshDesk();
              void loadMessagesForPhone(selectedPhoneRef.current, false);
            });
          }
        } catch {
          // ignore malformed WS frames
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (debounceTimer.current !== null) window.clearTimeout(debounceTimer.current);
      socket?.close();
    };
  }, [refreshRetailers, refreshDesk, refreshOps, loadMessagesForPhone]);

  // Gentle fallback polling ONLY when WS is unavailable (e.g. Vercel serverless)
  useEffect(() => {
    if (wsStatus === "live") return;
    const timer = window.setInterval(() => {
      void refreshDesk();
      void refreshOps();
    }, 12000);
    return () => window.clearInterval(timer);
  }, [wsStatus, refreshDesk, refreshOps]);

  // Optimistic WhatsApp Simulator handlers (0ms perceived latency, zero extra GET!)
  const handleOptimisticSend = useCallback((phone: string, tempMsg: MessageItem) => {
    setMessagesByPhone((prev) => ({ ...prev, [phone]: [...(prev[phone] ?? []), tempMsg] }));
  }, []);

  const handleSendCommitted = useCallback(
    (phone: string, tempId: number, res: SimulatorSendResponse) => {
      setMessagesByPhone((prev) => {
        const cleaned = (prev[phone] ?? []).filter((m) => m.id !== tempId);
        const added: MessageItem[] = [];
        if (res.inbound_message) added.push(res.inbound_message);
        if (Array.isArray(res.replies)) added.push(...res.replies);
        return { ...prev, [phone]: [...cleaned, ...added] };
      });
      if (res.retailer) {
        const updated = res.retailer;
        setRetailers((prev) => {
          const exists = prev.some((r) => r.id === updated.id);
          return exists ? prev.map((r) => (r.id === updated.id ? updated : r)) : [updated, ...prev];
        });
      }
      // Refresh desk & ops immediately when order/handover/cluster subscription changes
      if (
        res.conversation_state === "ORDER_APPROVAL" ||
        res.conversation_state === "HUMAN_HANDOVER" ||
        res.conversation_state === "IDLE" ||
        res.conversation_state === "VIEWING_RATE"
      ) {
        void refreshDesk();
      }
      if (res.conversation_state === "VIEWING_RATE") {
        void refreshOps();
      }
    },
    [refreshDesk]
  );

  const handleSendFailed = useCallback((phone: string, tempId: number) => {
    setMessagesByPhone((prev) => ({ ...prev, [phone]: (prev[phone] ?? []).filter((m) => m.id !== tempId) }));
  }, []);

  // Optimistic Agent Reply handlers
  const handleOptimisticAgentReply = useCallback(
    (conversationId: number, phone: string, _agentName: string, body: string, tempId: number) => {
      const nowIso = new Date().toISOString();
      setQueue((prev) =>
        prev.map((q) =>
          q.conversation_id === conversationId
            ? {
                ...q,
                messages: [
                  ...q.messages,
                  { id: tempId, direction: "outbound_agent", msg_type: "text", body, timestamp: nowIso, pending: true },
                ],
              }
            : q
        )
      );
      setMessagesByPhone((prev) => ({
        ...prev,
        [phone]: [
          ...(prev[phone] ?? []),
          {
            id: tempId,
            conversation_id: conversationId,
            retailer_id: 0,
            agent_id: null,
            state: "HUMAN_HANDOVER",
            direction: "outbound_agent",
            msg_type: "text",
            body,
            wa_message_id: `temp.${tempId}`,
            metadata_json: {},
            timestamp: nowIso,
            pending: true,
          },
        ],
      }));
    },
    []
  );

  const handleAgentReplyCommitted = useCallback(
    (
      conversationId: number,
      phone: string,
      tempId: number,
      saved: { message_id: number; wa_message_id: string; body: string; timestamp: string }
    ) => {
      setQueue((prev) =>
        prev.map((q) =>
          q.conversation_id === conversationId
            ? {
                ...q,
                messages: q.messages.map((m) =>
                  m.id === tempId
                    ? { id: saved.message_id, direction: "outbound_agent", msg_type: "text", body: saved.body, timestamp: saved.timestamp }
                    : m
                ),
              }
            : q
        )
      );
      setMessagesByPhone((prev) => ({
        ...prev,
        [phone]: (prev[phone] ?? []).map((m) =>
          m.id === tempId
            ? { ...m, id: saved.message_id, wa_message_id: saved.wa_message_id, body: saved.body, timestamp: saved.timestamp, pending: false }
            : m
        ),
      }));
    },
    []
  );

  const handleAgentReplyFailed = useCallback((conversationId: number, phone: string, tempId: number) => {
    setQueue((prev) =>
      prev.map((q) =>
        q.conversation_id === conversationId ? { ...q, messages: q.messages.filter((m) => m.id !== tempId) } : q
      )
    );
    setMessagesByPhone((prev) => ({ ...prev, [phone]: (prev[phone] ?? []).filter((m) => m.id !== tempId) }));
  }, []);

  const handleOrderDecided = useCallback(
    (
      conversationId: number,
      phone: string,
      _orderId: number,
      status: string,
      savedMsg: { message_id: number | null; wa_message_id: string | null; body: string; timestamp: string }
    ) => {
      setQueue((prev) => prev.filter((q) => q.conversation_id !== conversationId));
      setMessagesByPhone((prev) => ({
        ...prev,
        [phone]: [
          ...(prev[phone] ?? []),
          {
            id: savedMsg.message_id ?? Date.now(),
            conversation_id: conversationId,
            retailer_id: 0,
            agent_id: null,
            state: "IDLE",
            direction: "outbound_agent",
            msg_type: "text",
            body: savedMsg.body,
            wa_message_id: savedMsg.wa_message_id ?? `sim.${Date.now()}`,
            metadata_json: { order_status: status },
            timestamp: savedMsg.timestamp,
          },
        ],
      }));
      showToast({
        msg:
          status === "confirmed"
            ? "Order approved, batched into a dispatch route & sent to WhatsApp."
            : "Order rejected & retailer notified.",
        actionLabel: status === "confirmed" ? "View Route →" : undefined,
        onAction:
          status === "confirmed"
            ? () => {
                setOpsTab("routes");
                setView("ops");
              }
            : undefined,
      });
      void Promise.all([refreshDesk(), refreshOps()]);
    },
    [refreshDesk, showToast]
  );

  const handleResolved = useCallback(
    (conversationId: number) => {
      setQueue((prev) => prev.filter((q) => q.conversation_id !== conversationId));
      void refreshDesk();
    },
    [refreshDesk]
  );

  const handleOpenRetailerChat = useCallback((phone: string) => {
    setSelectedPhone(phone);
    setView("split");
  }, []);

  const handleOpenCluster = useCallback((clusterId: number, skuId?: number, locationId?: number) => {
    setOpsTab("clusters");
    setSelectedClusterRequest({ clusterId, skuId, locationId });
    setView("ops");
  }, []);

  const handleRunFeed = async (shockDistrict?: string, shockPct?: number) => {
    setRunningJob(true);
    try {
      const res = await api.triggerPriceRun({
        shock_district: shockDistrict,
        shock_group: shockDistrict ? "DAP_50KG" : undefined,
        shock_pct: shockPct ?? 0,
        ignore_alert_cooldown: Boolean(shockDistrict),
      });
      const alertCount = res.alerts?.alerts_sent ?? 0;
      const movedCount = res.clustering?.member_moved_count ?? 0;
      const alertedIds = res.alerts?.alerted_retailer_ids ?? [];
      if (alertedIds.length > 0) {
        setAlertedRetailerIds(new Set(alertedIds));
        const firstRet = retailersRef.current.find((r) => alertedIds.includes(r.id));
        if (firstRet && shockDistrict) {
          setSelectedPhone(firstRet.phone);
          void loadMessagesForPhone(firstRet.phone, true);
        }
      }
      await Promise.all([refreshOps(), refreshDesk()]);
      if (alertedIds.length === 0) void loadMessagesForPhone(selectedPhoneRef.current, false);

      showToast({
        msg: `Run #${res.run_id}: ${res.rows_changed} updated${
          movedCount > 0 ? ` · ${movedCount} moved` : ""
        } · ${alertCount} alert${alertCount === 1 ? "" : "s"} sent`,
        actionLabel: alertCount > 0 ? "View Alert Log →" : "View Clusters →",
        onAction: () => {
          setOpsTab(alertCount > 0 ? "alerts" : "clusters");
          setView("ops");
        },
      });
    } catch (err) {
      showToast({ msg: `Price run failed: ${parseErrorMessage(err)}`, isError: true });
    } finally {
      setRunningJob(false);
    }
  };

  const isMetaMode = waConfig?.mode === "meta";
  const waitingCount = queue.filter((q) => q.state === "ORDER_APPROVAL" || q.state === "HUMAN_HANDOVER").length;
  const isLocked = view !== "ops";

  const navItems: Array<{ id: ViewMode; label: string; icon: typeof Columns2; badge?: number }> = [
    { id: "split", label: "Live Demo", icon: Columns2, badge: waitingCount },
    { id: "ops", label: "Clusters & Feed", icon: Layers },
  ];

  return (
    <div
      className={`bg-[#F3F5F3] text-slate-900 flex flex-col ${
        isLocked ? "min-h-screen xl:h-screen xl:overflow-hidden" : "min-h-screen"
      }`}
    >
      {/* Header */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-[1600px] px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#166534] text-white">
              <Sprout className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <h1 className="text-sm font-bold text-slate-900">Gramik Ops</h1>
              <p className="hidden sm:block text-[10.5px] text-slate-500">
                WhatsApp Price Clusters{isMetaMode ? " · Meta Live" : ""}
              </p>
            </div>
          </div>

          <nav aria-label="Views" className="flex items-center gap-0.5 rounded-xl bg-slate-100 p-1 border border-slate-200/80">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition ${
                    active ? "bg-white text-[#166534] shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`hidden md:inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                wsStatus === "live"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  syncing
                    ? "bg-amber-500 animate-ping"
                    : wsStatus === "live"
                    ? "bg-emerald-500"
                    : "bg-slate-400"
                }`}
              />
              {syncing ? "Syncing" : wsStatus === "live" ? "Live" : "Auto-sync"}
            </span>

            {!isMetaMode && (
              <button
                type="button"
                disabled={runningJob}
                onClick={() => void handleRunFeed("Barabanki", 5.5)}
                className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 transition disabled:opacity-50"
              >
                {runningJob ? <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-700" /> : <Zap className="h-3.5 w-3.5 text-amber-600" />}
                <span>Simulate Spike</span>
              </button>
            )}
            <button
              type="button"
              disabled={runningJob}
              onClick={() => void handleRunFeed()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#14532D] transition disabled:opacity-60"
            >
              {runningJob ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
              <span>{runningJob ? "Running…" : "Run Feed"}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Actionable Toast */}
      {toast && (
        <div className="fixed top-16 right-4 z-50 max-w-md">
          <div
            role="status"
            className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg ${
              toast.isError ? "border-rose-200 bg-rose-50 text-rose-800" : "border-emerald-200 bg-white text-slate-900"
            }`}
          >
            {toast.isError ? (
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            )}
            <span>{toast.msg}</span>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                onClick={() => {
                  toast.onAction?.();
                  setToast(null);
                }}
                className="shrink-0 font-bold text-[#166534] hover:underline whitespace-nowrap"
              >
                {toast.actionLabel}
              </button>
            )}
            <button type="button" onClick={() => setToast(null)} className="ml-0.5 text-slate-400 hover:text-slate-600">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main
        className={`mx-auto w-full max-w-[1600px] flex-1 px-4 py-3.5 flex flex-col ${
          isLocked ? "xl:min-h-0 xl:overflow-hidden" : ""
        }`}
      >
        {view === "split" && (
          <div className="flex flex-col xl:flex-row gap-4 flex-1 min-h-0 xl:overflow-hidden">
            <div className="w-full xl:w-[375px] shrink-0 h-[620px] xl:h-full min-h-0 overflow-hidden">
              <WhatsAppSimulator
                retailers={retailers}
                selectedPhone={selectedPhone}
                onSelectPhone={setSelectedPhone}
                messages={messagesByPhone[selectedPhone] ?? []}
                messagesLoading={messagesLoading}
                messagesError={messagesError}
                onRetryMessages={() => void loadMessagesForPhone(selectedPhone, true)}
                onOptimisticSend={handleOptimisticSend}
                onSendCommitted={handleSendCommitted}
                onSendFailed={handleSendFailed}
                alertedRetailerIds={alertedRetailerIds}
                isMetaMode={isMetaMode}
              />
            </div>
            <div className="flex-1 min-w-0 h-[660px] xl:h-full min-h-0 overflow-hidden">
              <AgentConsole
                agents={agents}
                allQueue={queue}
                loading={consoleLoading}
                error={consoleError}
                onRetry={() => void refreshDesk()}
                selectedRetailerPhone={selectedPhone}
                onSelectRetailerPhone={setSelectedPhone}
                onOpenCluster={handleOpenCluster}
                onOptimisticAgentReply={handleOptimisticAgentReply}
                onAgentReplyCommitted={handleAgentReplyCommitted}
                onAgentReplyFailed={handleAgentReplyFailed}
                onOrderDecided={handleOrderDecided}
                onResolved={handleResolved}
              />
            </div>
          </div>
        )}

        {view === "ops" && (
          <ClustersOps
            clusters={clusters}
            changes={changes}
            runs={runs}
            alerts={alerts}
            routes={routes}
            loading={opsLoading}
            error={opsError}
            onRetry={() => void refreshOps()}
            activeTab={opsTab}
            onChangeTab={setOpsTab}
            selectedClusterRequest={selectedClusterRequest}
            onClearClusterRequest={() => setSelectedClusterRequest(null)}
            onOpenRetailerChat={handleOpenRetailerChat}
            onSimulateSpike={() => void handleRunFeed("Barabanki", 5.5)}
            onDataMutated={() => void Promise.all([refreshOps(), refreshDesk()])}
          />
        )}
      </main>
    </div>
  );
}
