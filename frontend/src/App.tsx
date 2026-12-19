import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Columns2, Headphones, Layers, Loader2, Play, Sprout, X, Zap } from "lucide-react";
import { AgentConsole } from "./components/AgentConsole";
import { ClustersOps } from "./components/ClustersOps";
import { WhatsAppSimulator } from "./components/WhatsAppSimulator";
import { api } from "./lib/api";
import { parseErrorMessage } from "./lib/format";
import type { AgentItem, QueueItem, RetailerItem, WhatsAppConfigStatus } from "./types";

type ViewMode = "split" | "console" | "ops";

export default function App() {
  const [view, setView] = useState<ViewMode>("split");
  const [retailers, setRetailers] = useState<RetailerItem[]>([]);
  const [selectedPhone, setSelectedPhone] = useState("+919795000000");
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [runningJob, setRunningJob] = useState(false);
  const [waConfig, setWaConfig] = useState<WhatsAppConfigStatus | null>(null);
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [consoleLoading, setConsoleLoading] = useState(true);
  const [consoleError, setConsoleError] = useState<string | null>(null);

  const isMetaMode = waConfig?.mode === "meta";
  const waitingCount = queue.filter((q) => q.state === "HUMAN_HANDOVER").length;
  const bumpRefresh = () => setRefreshSignal((n) => n + 1);

  const showToast = (msg: string, isError = false) => {
    setToast({ msg, isError });
    window.setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 4500);
  };

  useEffect(() => {
    void api.getWhatsAppConfig().then(setWaConfig).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([api.getRetailers("", 100), api.getAgents(), api.getQueue(null, true)]).then(
      ([retRes, agentsRes, queueRes]) => {
        if (!active) return;
        if (retRes.status === "fulfilled") {
          const list = retRes.value;
          setRetailers(list);
          if (list.length > 0 && !list.some((r) => r.phone === selectedPhone)) {
            setSelectedPhone(list[0].phone);
          }
        }
        if (agentsRes.status === "fulfilled") setAgents(agentsRes.value);
        if (queueRes.status === "fulfilled") {
          setQueue(queueRes.value);
          setConsoleError(null);
        } else {
          setConsoleError(parseErrorMessage(queueRes.reason, "Could not load Agent Desk queue."));
        }
        setConsoleLoading(false);
      }
    );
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
    let failures = 0;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(wsUrl);
      socket.onopen = () => {
        everOpened = true;
        failures = 0;
        setWsConnected(true);
      };
      socket.onclose = () => {
        setWsConnected(false);
        failures += 1;
        if (closed) return;
        // Stop retrying WS on serverless hosts (e.g. Vercel); 5s polling keeps data fresh.
        if (!everOpened && failures >= 2) return;
        setTimeout(connect, everOpened ? 2500 : 4000);
      };
      socket.onmessage = (evt) => {
        bumpRefresh();
        try {
          const data = JSON.parse(evt.data as string) as { type: string };
          if (data.type === "alerts_dispatched") {
            showToast("Price alerts dispatched to affected cluster retailers.");
          }
        } catch {
          // ignore malformed event payload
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
        `Run #${res.run_id}: ${res.rows_changed} updated${
          movedCount > 0 ? ` · ${movedCount} moved` : ""
        } · ${alertCount} alert${alertCount === 1 ? "" : "s"} sent`
      );
    } catch (err) {
      showToast(`Price run failed: ${parseErrorMessage(err)}`, true);
    } finally {
      setRunningJob(false);
    }
  };

  const navItems: Array<{ id: ViewMode; label: string; icon: typeof Columns2; badge?: number }> = [
    { id: "split", label: "Live Demo", icon: Columns2 },
    { id: "console", label: "Agent Desk", icon: Headphones, badge: waitingCount },
    { id: "ops", label: "Clusters & Feed", icon: Layers },
  ];

  const isLocked = view !== "ops";

  return (
    <div className={`bg-[#F3F5F3] text-slate-900 flex flex-col ${isLocked ? "min-h-screen xl:h-screen xl:overflow-hidden" : "min-h-screen"}`}>
      {/* Minimal Clean Header */}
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
            {!isMetaMode && (
              <button
                type="button"
                disabled={runningJob}
                onClick={() => void handleRunFeed("Barabanki", 5.5)}
                title="Trigger a +5.5% DAP 50kg spike in Barabanki to demo cluster updates & alerts"
                className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 transition disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5 text-amber-600" />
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

      {/* Toast */}
      {toast && (
        <div className="fixed top-16 right-4 z-50 max-w-md">
          <div
            role="status"
            className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg ${
              toast.isError ? "border-rose-200 bg-rose-50 text-rose-800" : "border-emerald-200 bg-white text-slate-900"
            }`}
          >
            {toast.isError ? (
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            )}
            <span>{toast.msg}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-1 text-slate-400 hover:text-slate-600">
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
                refreshSignal={refreshSignal}
                onAfterMessage={bumpRefresh}
                isMetaMode={isMetaMode}
              />
            </div>
            <div className="flex-1 min-w-0 h-[660px] xl:h-full min-h-0 overflow-hidden">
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
                onSelectRetailerPhone={setSelectedPhone}
                onDataMutated={bumpRefresh}
              />
            </div>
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
              onSelectRetailerPhone={setSelectedPhone}
              onDataMutated={bumpRefresh}
            />
          </div>
        )}

        {view === "ops" && <ClustersOps refreshSignal={refreshSignal} onDataMutated={bumpRefresh} />}
      </main>
    </div>
  );
}
