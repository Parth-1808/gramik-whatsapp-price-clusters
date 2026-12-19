import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Columns2,
  Headphones,
  Layers,
  Loader2,
  Play,
  Settings2,
  Smartphone,
  Sprout,
  X,
  Zap,
} from "lucide-react";
import { AgentConsole } from "./components/AgentConsole";
import { ClustersRoutingOps } from "./components/ClustersRoutingOps";
import { WhatsAppSimulator } from "./components/WhatsAppSimulator";
import { api } from "./lib/api";
import { parseErrorMessage } from "./lib/format";
import { supabase } from "./lib/supabase";
import type { AgentItem, QueueItem, RetailerItem, WhatsAppConfigStatus } from "./types";

type ViewMode = "split" | "whatsapp" | "console" | "ops";

export default function App() {
  const [view, setView] = useState<ViewMode>("split");
  const [retailers, setRetailers] = useState<RetailerItem[]>([]);
  const [selectedPhone, setSelectedPhone] = useState("+919795000000");
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [runningJob, setRunningJob] = useState(false);
  const [waConfig, setWaConfig] = useState<WhatsAppConfigStatus | null>(null);
  const [showMetaSetup, setShowMetaSetup] = useState(false);
  const [showGuide, setShowGuide] = useState(true);
  const [summaryStats, setSummaryStats] = useState({ waiting: 0, alerts: 0, utrPending: 0 });
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [consoleLoading, setConsoleLoading] = useState(true);
  const [consoleError, setConsoleError] = useState<string | null>(null);
  const [opsInitialTab, setOpsInitialTab] = useState<"clusters" | "feed" | "alerts" | "routing">("clusters");

  const isMetaMode = waConfig?.mode === "meta";
  const bumpRefresh = () => setRefreshSignal((n) => n + 1);

  const showToast = (msg: string, isError = false) => {
    setToast({ msg, isError });
    window.setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 5000);
  };

  useEffect(() => {
    void api
      .getWhatsAppConfig()
      .then(setWaConfig)
      .catch(() => {
        // non-blocking config read
      });
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([
      api.getRetailers("", 100),
      api.getAgents(),
      api.getQueue(null, true),
      api.getAlerts(100),
    ]).then(([retRes, agentsRes, queueRes, alertsRes]) => {
      if (!active) return;

      if (retRes.status === "fulfilled") {
        const list = retRes.value;
        setRetailers(list);
        if (list.length > 0 && !list.some((r) => r.phone === selectedPhone)) {
          setSelectedPhone(list[0].phone);
        }
      }

      if (agentsRes.status === "fulfilled") {
        setAgents(agentsRes.value);
      }

      if (queueRes.status === "fulfilled") {
        const qList = queueRes.value;
        setQueue(qList);
        setConsoleError(null);
        const waiting = qList.filter((q) => q.state === "HUMAN_HANDOVER").length;
        const utrPending = qList.filter((q) => q.payment?.status === "utr_submitted").length;
        setSummaryStats((prev) => ({ ...prev, waiting, utrPending }));
      } else {
        setConsoleError(parseErrorMessage(queueRes.reason, "Could not load Agent Desk queue."));
      }

      if (alertsRes.status === "fulfilled") {
        setSummaryStats((prev) => ({ ...prev, alerts: alertsRes.value.length }));
      }

      setConsoleLoading(false);
    });
    return () => {
      active = false;
    };
  }, [refreshSignal]);

  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${window.location.host}/ws/live`;
    let socket: WebSocket | null = null;
    let closed = false;
    let everOpened = false;
    let consecutiveFailures = 0;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(wsUrl);
      socket.onopen = () => {
        everOpened = true;
        consecutiveFailures = 0;
        setWsConnected(true);
      };
      socket.onclose = () => {
        setWsConnected(false);
        consecutiveFailures += 1;
        if (closed) return;
        // Stop retrying WS on serverless hosts (e.g. Vercel) after 2 immediate handshake failures; HTTP polling + Supabase Realtime keep updates live.
        if (!everOpened && consecutiveFailures >= 2) return;
        setTimeout(connect, everOpened ? 2500 : 4000);
      };
      socket.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data as string) as { type: string };
          bumpRefresh();
          if (data.type === "alerts_dispatched") {
            showToast("Price alerts dispatched to affected cluster retailers.");
          }
        } catch {
          bumpRefresh();
        }
      };
    };

    connect();
    return () => {
      closed = true;
      socket?.close();
    };
  }, []);

  useEffect(() => {
    if (wsConnected) return;
    const timer = window.setInterval(bumpRefresh, 5000);
    return () => window.clearInterval(timer);
  }, [wsConnected]);

  useEffect(() => {
    const client = supabase;
    if (!client) return;
    const channel = client
      .channel("gramik-live-db")
      .on("postgres_changes", { event: "*", schema: "public", table: "message" }, () => bumpRefresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "cluster" }, () => bumpRefresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "price_run" }, () => bumpRefresh())
      .subscribe();
    return () => {
      void client.removeChannel(channel);
    };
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
      bumpRefresh();
      const alertCount = res.alerts?.alerts_sent ?? 0;
      const movedCount = res.clustering?.member_moved_count ?? 0;
      showToast(
        `Run #${res.run_id} complete · ${res.rows_changed} prices updated${
          movedCount > 0 ? ` · ${movedCount} moved cluster` : ""
        } · ${alertCount} alert${alertCount === 1 ? "" : "s"} sent`
      );
    } catch (err) {
      showToast(`Price run failed: ${parseErrorMessage(err)}`, true);
    } finally {
      setRunningJob(false);
    }
  };

  const navItems: Array<{
    id: ViewMode;
    label: string;
    shortLabel: string;
    icon: typeof Columns2;
    badge?: number;
  }> = [
    {
      id: "split",
      label: isMetaMode ? "Live View" : "Live Demo",
      shortLabel: "Demo",
      icon: Columns2,
    },
    {
      id: "whatsapp",
      label: isMetaMode ? "WhatsApp" : "WhatsApp",
      shortLabel: "Phone",
      icon: Smartphone,
    },
    {
      id: "console",
      label: "Agent Desk",
      shortLabel: "Desk",
      icon: Headphones,
      badge: summaryStats.waiting + summaryStats.utrPending,
    },
    {
      id: "ops",
      label: "Clusters & Ops",
      shortLabel: "Clusters",
      icon: Layers,
    },
  ];

  const isViewportLocked = view !== "ops";

  return (
    <div
      className={`bg-[#F3F5F3] text-slate-900 flex flex-col ${
        isViewportLocked ? "min-h-screen xl:h-screen xl:overflow-hidden" : "min-h-screen"
      }`}
    >
      {/* Main Clean Header */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-slate-200/90 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
        <div className="mx-auto max-w-[1680px] px-3.5 lg:px-5 h-14 flex items-center justify-between gap-2.5">
          {/* Brand */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#166534] text-white shadow-sm">
              <Sprout className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <h1 className="text-[14px] font-bold tracking-tight text-slate-900">
                Gramik Ops
              </h1>
              <p className="hidden xl:block text-[10.5px] font-medium text-slate-500">
                B2B Price Clusters
              </p>
            </div>
          </div>

          {/* Primary Navigation */}
          <nav
            aria-label="Workspace views"
            className="flex items-center gap-0.5 rounded-xl bg-slate-100 p-1 border border-slate-200/70 shrink-0"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition ${
                    active
                      ? "bg-white text-[#166534] shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden md:inline">{item.label}</span>
                  <span className="md:hidden">{item.shortLabel}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={`ml-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums ${
                        active
                          ? "bg-[#166534] text-white"
                          : "bg-amber-500 text-white"
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Status & Price Feed Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <span
              title={
                wsConnected
                  ? "Connected to real-time WebSocket stream (/ws/live)"
                  : "WebSocket disconnected — polling every 5 seconds"
              }
              className={`hidden 2xl:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                wsConnected
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  wsConnected ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                }`}
              />
              {wsConnected ? "Live" : "Auto-sync"}
            </span>

            <button
              type="button"
              onClick={() => setShowMetaSetup((v) => !v)}
              title="Inspect Meta WhatsApp Cloud API & Webhook configuration"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                showMetaSetup
                  ? "border-[#166534] bg-emerald-50 text-[#166534]"
                  : isMetaMode && waConfig?.live_ready
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                  : isMetaMode
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Settings2 className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden lg:inline">
                {isMetaMode
                  ? waConfig?.live_ready
                    ? "Meta Live"
                    : "Meta"
                  : "Webhook"}
              </span>
            </button>

            <div className="hidden sm:block h-5 w-px bg-slate-200 mx-0.5" />

            {!isMetaMode && (
              <button
                type="button"
                disabled={runningJob}
                onClick={() => void handleRunFeed("Barabanki", 5.5)}
                title="Trigger a +5.5% DAP 50kg price spike in Barabanki to demonstrate cluster split and non-spam WhatsApp alerts"
                className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap transition disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                <span className="hidden xl:inline">Simulate Spike</span>
                <span className="xl:hidden">Spike</span>
              </button>
            )}

            <button
              type="button"
              disabled={runningJob}
              onClick={() => void handleRunFeed()}
              title="Run an hourly price feed batch now, recompute clusters, and dispatch qualifying alerts"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-[#14532D] whitespace-nowrap transition disabled:opacity-60"
            >
              {runningJob ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current shrink-0" />
              )}
              <span>{runningJob ? "Running…" : "Run Feed"}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Expandable Meta Cloud API / Webhook Technical Drawer */}
      {showMetaSetup && waConfig && (
        <div className="mx-auto mt-3 w-full max-w-[1680px] px-4 lg:px-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {waConfig.live_ready ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                ) : (
                  <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0" />
                )}
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Meta WhatsApp Cloud API ({waConfig.api_version})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Active mode:{" "}
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#166534]">
                      {waConfig.mode}
                    </code>{" "}
                    · Simulator calls the exact same webhook processing pipeline.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMetaSetup(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close webhook panel"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Webhook Endpoint</p>
                <p className="mt-1 font-mono text-xs font-semibold text-[#166534]">
                  POST {waConfig.webhook_receive_path}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Verify: <code className="font-mono">GET {waConfig.webhook_verify_path}</code>
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Security &amp; Credentials</p>
                <p className="mt-1 text-slate-800 font-medium">
                  Phone ID:{" "}
                  <span className={waConfig.meta_phone_number_configured ? "text-emerald-700" : "text-amber-700"}>
                    {waConfig.meta_phone_number_configured ? "Set" : "Missing"}
                  </span>{" "}
                  · Token:{" "}
                  <span className={waConfig.meta_access_token_configured ? "text-emerald-700" : "text-amber-700"}>
                    {waConfig.meta_access_token_configured ? "Set" : "Missing"}
                  </span>
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  HMAC-SHA256 verification:{" "}
                  {waConfig.hmac_signature_enforced ? "Enforced" : "Dev mode (optional)"}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Voice-Note Speech-to-Text</p>
                <p className="mt-1 font-medium text-slate-800">
                  {waConfig.stt_configured ? "Live STT Configured" : "Offline Preset Transcripts"}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {waConfig.stt_configured
                    ? "Real audio transcription enabled"
                    : "Add OPENAI_API_KEY or GEMINI_API_KEY for live audio"}
                </p>
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-3 py-2 text-xs text-slate-600">
              To connect live WhatsApp numbers: set{" "}
              <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px] border border-slate-200">
                WHATSAPP_MODE=meta
              </code>{" "}
              plus Phone ID, Access Token, and App Secret in{" "}
              <code className="font-mono text-[11px]">.env</code>, expose port 8000 via{" "}
              <code className="font-mono text-[11px]">ngrok http 8000</code>, and register{" "}
              <code className="font-mono text-[11px] text-[#166534]">
                https://&lt;domain&gt;/webhook/whatsapp
              </code>{" "}
              in Meta App Dashboard.
            </div>
          </div>
        </div>
      )}

      {/* Compact Toast Notification */}
      {toast && (
        <div className="fixed top-[64px] right-5 z-50 max-w-md">
          <div
            role="status"
            className={`flex items-center gap-2.5 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg ${
              toast.isError
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : "border-emerald-200 bg-white text-slate-900"
            }`}
          >
            {toast.isError ? (
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            )}
            <span>{toast.msg}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-1 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main
        className={`mx-auto w-full max-w-[1680px] flex-1 px-3.5 lg:px-5 py-3 flex flex-col gap-2.5 ${
          isViewportLocked ? "xl:min-h-0 xl:overflow-hidden" : ""
        }`}
      >
        {/* Dismissible 4-step workflow guide on Split Demo */}
        {view === "split" && showGuide && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-white px-3.5 py-2 text-xs shadow-[0_1px_2px_rgba(15,23,18,0.03)]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold text-[#166534] mr-1">How it works:</span>
              <button
                type="button"
                onClick={() => void handleRunFeed("Barabanki", 5.5)}
                disabled={runningJob}
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 px-2.5 py-0.5 font-medium text-emerald-900 transition"
              >
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#166534] text-[10px] font-bold text-white">
                  1
                </span>
                Update prices
              </button>
              <ArrowRight className="h-3 w-3 text-slate-300" />
              <button
                type="button"
                onClick={() => {
                  setOpsInitialTab("alerts");
                  setView("ops");
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 hover:bg-slate-200/70 px-2.5 py-0.5 font-medium text-slate-700 transition"
              >
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-600 text-[10px] font-bold text-white">
                  2
                </span>
                Auto cluster alerts
                {summaryStats.alerts > 0 && (
                  <span className="text-[11px] font-semibold text-amber-700 tabular-nums">
                    ({summaryStats.alerts})
                  </span>
                )}
              </button>
              <ArrowRight className="h-3 w-3 text-slate-300" />
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-600 text-[10px] font-bold text-white">
                  3
                </span>
                Retailer replies on WhatsApp
              </span>
              <ArrowRight className="h-3 w-3 text-slate-300" />
              <button
                type="button"
                onClick={() => setView("console")}
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium transition ${
                  summaryStats.waiting + summaryStats.utrPending > 0
                    ? "bg-amber-100 text-amber-900 hover:bg-amber-200"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200/70"
                }`}
              >
                <span
                  className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold text-white ${
                    summaryStats.waiting + summaryStats.utrPending > 0 ? "bg-amber-600" : "bg-slate-600"
                  }`}
                >
                  4
                </span>
                Agent responds
                {summaryStats.waiting + summaryStats.utrPending > 0 && (
                  <span className="font-semibold tabular-nums">
                    ({summaryStats.waiting + summaryStats.utrPending} waiting)
                  </span>
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
            >
              Hide guide
            </button>
          </div>
        )}

        {view === "split" && (
          <div className="flex flex-col xl:flex-row gap-3.5 flex-1 min-h-0 xl:overflow-hidden">
            <div className="w-full xl:w-[355px] 2xl:w-[400px] shrink-0 h-[620px] xl:h-full min-h-0 overflow-hidden">
              <WhatsAppSimulator
                retailers={retailers}
                selectedPhone={selectedPhone}
                onSelectPhone={setSelectedPhone}
                refreshSignal={refreshSignal}
                onAfterMessage={bumpRefresh}
                isMetaMode={isMetaMode}
              />
            </div>
            <div className="flex-1 min-w-0 h-[680px] xl:h-full min-h-0 overflow-hidden">
              <AgentConsole
                agents={agents}
                allQueue={queue}
                loading={consoleLoading}
                error={consoleError}
                onRetry={() => {
                  setConsoleLoading(true);
                  setConsoleError(null);
                  bumpRefresh();
                }}
                selectedRetailerPhone={selectedPhone}
                onSelectRetailerPhone={setSelectedPhone}
                onDataMutated={bumpRefresh}
                compactSplit
              />
            </div>
          </div>
        )}

        {view === "whatsapp" && (
          <div className="mx-auto w-full max-w-[440px] flex-1 h-[680px] xl:h-full min-h-0 overflow-hidden">
            <WhatsAppSimulator
              retailers={retailers}
              selectedPhone={selectedPhone}
              onSelectPhone={setSelectedPhone}
              refreshSignal={refreshSignal}
              onAfterMessage={bumpRefresh}
              isMetaMode={isMetaMode}
            />
          </div>
        )}

        {view === "console" && (
          <div className="flex-1 h-[680px] xl:h-full min-h-0 overflow-hidden">
            <AgentConsole
              agents={agents}
              allQueue={queue}
              loading={consoleLoading}
              error={consoleError}
              onRetry={() => {
                setConsoleLoading(true);
                setConsoleError(null);
                bumpRefresh();
              }}
              selectedRetailerPhone={selectedPhone}
              onSelectRetailerPhone={setSelectedPhone}
              onDataMutated={bumpRefresh}
            />
          </div>
        )}

        {view === "ops" && (
          <ClustersRoutingOps
            refreshSignal={refreshSignal}
            onDataMutated={bumpRefresh}
            initialTab={opsInitialTab}
            onOpenDemo={() => setView("split")}
          />
        )}
      </main>
    </div>
  );
}
