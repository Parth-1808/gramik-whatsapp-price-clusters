import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Headphones,
  Layers,
  Play,
  Radio,
  Settings2,
  Smartphone,
  SplitSquareHorizontal,
  X,
  Zap,
} from "lucide-react";
import { AgentConsole } from "./components/AgentConsole";
import { ClustersRoutingOps } from "./components/ClustersRoutingOps";
import { WhatsAppSimulator } from "./components/WhatsAppSimulator";
import { api } from "./lib/api";
import { supabase } from "./lib/supabase";
import type { RetailerItem, WhatsAppConfigStatus } from "./types";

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

  const isMetaMode = waConfig?.mode === "meta";
  const bumpRefresh = () => setRefreshSignal((n) => n + 1);

  const showToast = (msg: string, isError = false) => {
    setToast({ msg, isError });
    setTimeout(() => setToast(null), 5000);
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
    void api
      .getRetailers("", 100)
      .then((list) => {
        setRetailers(list);
        if (list.length > 0 && !list.some((r) => r.phone === selectedPhone)) {
          setSelectedPhone(list[0].phone);
        }
      })
      .catch(() => {
        // non-blocking initial fetch
      });
  }, [refreshSignal]);

  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${protocol}://${window.location.host}/ws/live`;
    let socket: WebSocket | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(wsUrl);
      socket.onopen = () => setWsConnected(true);
      socket.onclose = () => {
        setWsConnected(false);
        if (!closed) setTimeout(connect, 2500);
      };
      socket.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data as string) as { type: string };
          bumpRefresh();
          if (data.type === "alerts_dispatched") {
            showToast("Price alerts dispatched to affected cluster retailers!");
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

  // Serverless-safe fallback polling when WebSockets are disconnected, plus optional Supabase Realtime.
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
      showToast(
        `Run #${res.run_id}: ${res.rows_changed} prices updated · ${
          res.alerts?.alerts_sent ?? 0
        } cluster alerts sent`
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Failed to run price feed";
      showToast(`Price run error: ${detail}`, true);
    } finally {
      setRunningJob(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#090d16]/95 backdrop-blur px-5 py-3">
        <div className="mx-auto max-w-[1600px] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 font-bold">
              G
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-100">
                Gramik Agri-Input Ops
              </h1>
              <p className="text-[11px] text-slate-400">
                WhatsApp Price Clusters · Human Handover · UPI QR/UTR · Dark-Store Routing
              </p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
            {(
              [
                {
                  id: "split",
                  label: isMetaMode ? "Live Channel & Console" : "Split Demo",
                  icon: SplitSquareHorizontal,
                },
                {
                  id: "whatsapp",
                  label: isMetaMode ? "Live WhatsApp Feed" : "WhatsApp",
                  icon: Smartphone,
                },
                { id: "console", label: "Agent Console", icon: Headphones },
                { id: "ops", label: "Clusters & Routing", icon: Layers },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "bg-emerald-600 text-white shadow"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-900"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Live Stream Status & Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowMetaSetup((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                isMetaMode && waConfig?.live_ready
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : isMetaMode
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/50"
              }`}
            >
              <Settings2 className="h-3 w-3" />
              {isMetaMode
                ? waConfig?.live_ready
                  ? "Meta API Live"
                  : "Meta Keys Missing"
                : "Meta API Setup"}
            </button>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                wsConnected
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-slate-700 bg-slate-900 text-slate-400"
              }`}
            >
              <Radio className={`h-3 w-3 ${wsConnected ? "animate-pulse text-emerald-400" : ""}`} />
              {wsConnected ? "Live Stream" : "Polling"}
            </span>

            {!isMetaMode && (
              <button
                type="button"
                disabled={runningJob}
                onClick={() => void handleRunFeed("Barabanki", 5.5)}
                className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5" /> Simulate DAP Spike
              </button>
            )}

            <button
              type="button"
              disabled={runningJob}
              onClick={() => void handleRunFeed()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" /> Trigger Price Run
            </button>
          </div>
        </div>
      </header>

      {/* Meta Cloud API Setup Drawer */}
      {showMetaSetup && waConfig && (
        <div className="mx-auto mt-3 w-full max-w-4xl px-4">
          <div className="rounded-2xl border border-slate-700 bg-slate-900/95 p-4 text-xs shadow-2xl space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {waConfig.live_ready ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-400" />
                )}
                <h2 className="font-semibold text-slate-100">
                  Meta WhatsApp Cloud API ({waConfig.api_version}) · Mode:{" "}
                  <span className="font-mono text-emerald-300">{waConfig.mode}</span>
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowMetaSetup(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                <p className="text-slate-400">Webhook Endpoint</p>
                <p className="font-mono text-emerald-300">{waConfig.webhook_receive_path}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                <p className="text-slate-400">HMAC + Credentials</p>
                <p className="text-slate-200">
                  Phone ID: {waConfig.meta_phone_number_configured ? "Set" : "Missing"} · Token:{" "}
                  {waConfig.meta_access_token_configured ? "Set" : "Missing"}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2">
                <p className="text-slate-400">Voice STT (Whisper / Gemini)</p>
                <p className="text-slate-200">{waConfig.stt_configured ? "Configured" : "Add OPENAI_API_KEY"}</p>
              </div>
            </div>

            <p className="text-[11px] text-slate-300">
              To switch to live Meta WhatsApp phones: set{" "}
              <code className="text-emerald-300">WHATSAPP_MODE=meta</code>,{" "}
              <code className="text-emerald-300">WHATSAPP_PHONE_NUMBER_ID</code>,{" "}
              <code className="text-emerald-300">WHATSAPP_ACCESS_TOKEN</code>, and{" "}
              <code className="text-emerald-300">WHATSAPP_APP_SECRET</code> in{" "}
              <code className="text-slate-200">.env</code>, expose port 8000 via{" "}
              <code className="text-slate-200">ngrok http 8000</code>, and verify{" "}
              <code className="text-emerald-300">https://&lt;domain&gt;/webhook/whatsapp</code> in Meta App Dashboard.
            </p>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`mx-auto mt-3 max-w-2xl rounded-xl border px-4 py-2 text-xs font-medium shadow-lg ${
            toast.isError
              ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
              : "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
          }`}
        >
          {toast.msg}
        </div>
      )}

      {/* Main Workspace */}
      <main className="mx-auto w-full max-w-[1600px] flex-1 p-4 lg:p-5">
        {view === "split" && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 h-[calc(100vh-110px)] min-h-[600px]">
            <div className="xl:col-span-4 h-full">
              <WhatsAppSimulator
                retailers={retailers}
                selectedPhone={selectedPhone}
                onSelectPhone={setSelectedPhone}
                refreshSignal={refreshSignal}
                onAfterMessage={bumpRefresh}
                isMetaMode={isMetaMode}
              />
            </div>
            <div className="xl:col-span-8 h-full">
              <AgentConsole
                refreshSignal={refreshSignal}
                onSelectRetailerPhone={setSelectedPhone}
                onDataMutated={bumpRefresh}
              />
            </div>
          </div>
        )}

        {view === "whatsapp" && (
          <div className="mx-auto max-w-md h-[calc(100vh-110px)] min-h-[600px]">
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
          <div className="h-[calc(100vh-110px)] min-h-[600px]">
            <AgentConsole
              refreshSignal={refreshSignal}
              onSelectRetailerPhone={setSelectedPhone}
              onDataMutated={bumpRefresh}
            />
          </div>
        )}

        {view === "ops" && (
          <ClustersRoutingOps refreshSignal={refreshSignal} onDataMutated={bumpRefresh} />
        )}
      </main>
    </div>
  );
}
