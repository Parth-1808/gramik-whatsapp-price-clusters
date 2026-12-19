import { useEffect, useState } from "react";
import { Activity, Bell, CheckCircle2, Layers, MapPin, Play, Truck, Upload } from "lucide-react";
import { Line, LineChart, ResponsiveContainer } from "recharts";
import { api, formatInr, formatTimeIst } from "../lib/api";
import type {
  AlertLogItem,
  ClusterChangeItem,
  ClusterItem,
  DeliveryRouteItem,
  LocationItem,
  PriceRunItem,
} from "../types";

interface ClustersRoutingOpsProps {
  refreshSignal: number;
  onDataMutated: () => void;
}

const CHANGE_BADGES: Record<string, string> = {
  member_moved: "bg-sky-500/20 text-sky-300 border-sky-500/40",
  range_changed: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  created: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  removed: "bg-rose-500/20 text-rose-300 border-rose-500/40",
};

function projectToSvg(lat: number, lng: number): { x: number; y: number } {
  // Bounds covering Hardoi..Barabanki..Sitapur..Lucknow in Central UP
  const minLat = 26.70;
  const maxLat = 27.72;
  const minLng = 79.95;
  const maxLng = 81.40;
  const x = ((lng - minLng) / (maxLng - minLng)) * 360 + 20;
  const y = 210 - ((lat - minLat) / (maxLat - minLat)) * 180;
  return { x: Math.max(15, Math.min(385, x)), y: Math.max(15, Math.min(205, y)) };
}

export function ClustersRoutingOps({ refreshSignal, onDataMutated }: ClustersRoutingOpsProps) {
  const [clusters, setClusters] = useState<ClusterItem[]>([]);
  const [changes, setChanges] = useState<ClusterChangeItem[]>([]);
  const [runs, setRuns] = useState<PriceRunItem[]>([]);
  const [alerts, setAlerts] = useState<AlertLogItem[]>([]);
  const [routes, setRoutes] = useState<DeliveryRouteItem[]>([]);
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [rightTab, setRightTab] = useState<"changes" | "runs" | "alerts">("changes");
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [csvInput, setCsvInput] = useState(
    "sku_code,district,price\nFERT-DAP-IFFCO-50,Sitapur,1435\nFERT-UREA-IFFCO-45,Lucknow,285"
  );
  const [busy, setBusy] = useState(false);

  const loadAll = async () => {
    try {
      const [c, ch, r, al, rt, locs] = await Promise.all([
        api.getClusters(),
        api.getClusterChanges(40),
        api.getRuns(15),
        api.getAlerts(30),
        api.getRoutes(),
        api.getLocations(),
      ]);
      setClusters(c);
      setChanges(ch);
      setRuns(r);
      setAlerts(al);
      setRoutes(rt);
      setLocations(locs);
    } catch {
      // ignore transient poll failures
    }
  };

  useEffect(() => {
    void loadAll();
  }, [refreshSignal]);

  const handleCsvUpload = async () => {
    setBusy(true);
    try {
      await api.uploadCsv(csvInput, `csv_ui_${Date.now()}`);
      await loadAll();
      onDataMutated();
    } finally {
      setBusy(false);
    }
  };

  const handleRouteAdvance = async (routeId: number, status: "in_transit" | "completed") => {
    setBusy(true);
    try {
      await api.updateRouteStatus(routeId, status);
      await loadAll();
      onDataMutated();
    } finally {
      setBusy(false);
    }
  };

  const totalMembers = clusters.reduce((sum, c) => sum + c.member_count, 0);
  const totalDispatchKg = routes.reduce((sum, r) => sum + r.total_weight_kg, 0);
  const comparableGroups = Array.from(new Set(clusters.map((c) => c.comparable_group)));
  const visibleClusters =
    groupFilter === "ALL" ? clusters : clusters.filter((c) => c.comparable_group === groupFilter);

  const activeRoute = routes[0] ?? null;

  return (
    <div className="space-y-5">
      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Price Clusters</span>
            <Layers className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-100">{clusters.length}</p>
          <p className="mt-0.5 text-[11px] text-emerald-400">Agglomerative + Hungarian ID Match</p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Tracked SKU-Locations</span>
            <Activity className="h-4 w-4 text-sky-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-100">{totalMembers}</p>
          <p className="mt-0.5 text-[11px] text-slate-400">{locations.length} UP Dark Store Districts</p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Alerts Sent (No Spam)</span>
            <Bell className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-100">{alerts.length}</p>
          <p className="mt-0.5 text-[11px] text-slate-400">Deduplicated per run & cooldown</p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Dispatch Load & Routes</span>
            <Truck className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-100">{totalDispatchKg.toLocaleString("en-IN")} kg</p>
          <p className="mt-0.5 text-[11px] text-slate-400">{routes.length} Dark-Store Routes Batched</p>
        </div>
      </div>

      {/* Middle 2 Columns: Dynamic ML Price Clusters + Change Log / Runs / Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">Dynamic ML Price Clusters</h2>
              <p className="text-[11px] text-slate-400">
                Complete-linkage level + 24h co-movement clustering · Stable IDs across runs
              </p>
            </div>
            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
            >
              <option value="ALL">All Groups ({clusters.length})</option>
              {comparableGroups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2.5 max-h-[400px] overflow-y-auto pr-1">
            {visibleClusters.map((c) => {
              const isHighVol = Math.abs(c.trend_delta_pct) >= 2.0;
              const sparkData = c.sparkline.map((v, i) => ({ i, v }));
              return (
                <div
                  key={c.id}
                  className={`rounded-xl border p-3 transition ${
                    isHighVol
                      ? "border-amber-500/40 bg-amber-500/5"
                      : "border-slate-800 bg-slate-950/60"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">{c.label}</span>
                        {isHighVol && (
                          <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                            {c.trend_delta_pct > 0 ? `+${c.trend_delta_pct}%` : `${c.trend_delta_pct}%`} Split/Move
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-400">
                        Min {formatInr(c.min_price)} · Avg{" "}
                        <span className="text-emerald-300 font-semibold">{formatInr(c.avg_price)}</span> · Max{" "}
                        {formatInr(c.max_price)} · Agent: <span className="text-slate-200">{c.agent_name}</span> ·{" "}
                        {c.retailer_count} retailers
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {c.members.map((m) => (
                          <span
                            key={`${m.sku_id}-${m.location_id}`}
                            className="rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300"
                          >
                            {m.brand} · {m.district}: {formatInr(m.price)}
                          </span>
                        ))}
                      </div>
                    </div>

                    {sparkData.length >= 2 && (
                      <div className="h-12 w-24 shrink-0">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={sparkData}>
                            <Line
                              type="monotone"
                              dataKey="v"
                              stroke={isHighVol ? "#f59e0b" : "#10b981"}
                              strokeWidth={2}
                              dot={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Panel: Change Log / Runs / Alert Audit */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col">
          <div className="flex items-center gap-1.5 border-b border-slate-800 pb-2.5">
            {(["changes", "runs", "alerts"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setRightTab(tab)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition ${
                  rightTab === tab
                    ? "bg-emerald-600 text-white"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                {tab === "changes" ? "Cluster Change Log" : tab === "runs" ? "Price Runs & CSV" : "Alert Ledger"}
              </button>
            ))}
          </div>

          <div className="mt-3 flex-1 overflow-y-auto max-h-[390px] space-y-2 pr-1">
            {rightTab === "changes" &&
              changes.map((ch) => (
                <div key={ch.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        CHANGE_BADGES[ch.change_type] ?? "bg-slate-800 text-slate-300 border-slate-700"
                      }`}
                    >
                      {ch.change_type}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      Run #{ch.run_id} · {formatTimeIst(ch.created_at)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-200">
                    {ch.change_type === "member_moved"
                      ? `${String(ch.details.sku_name ?? "")} (${String(
                          ch.details.district ?? ""
                        )}) moved to Cluster #${String(ch.details.to_cluster_id ?? "")} @ ${formatInr(
                          Number(ch.details.price ?? 0)
                        )}`
                      : ch.change_type === "range_changed"
                      ? `${String(ch.details.label ?? "")}: ${formatInr(
                          Number(ch.details.old_avg ?? 0)
                        )} → ${formatInr(Number(ch.details.new_avg ?? 0))}`
                      : String(ch.details.label ?? JSON.stringify(ch.details))}
                  </p>
                </div>
              ))}

            {rightTab === "runs" && (
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                      <Upload className="h-3.5 w-3.5 text-emerald-400" /> CSV Price Feed Ingestion
                    </p>
                    <label className="cursor-pointer rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-500/60 hover:text-emerald-300 transition">
                      Load .csv file
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          void file.text().then(setCsvInput);
                        }}
                      />
                    </label>
                  </div>
                  <textarea
                    rows={3}
                    value={csvInput}
                    onChange={(e) => setCsvInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 font-mono text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCsvUpload()}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                  >
                    Ingest CSV Batch
                  </button>
                </div>

                {runs.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-slate-200">
                        Run #{r.id} · <span className="text-emerald-400">{r.source}</span>
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {r.rows_in} rows in · {r.rows_changed} changed
                      </p>
                    </div>
                    <span className="text-[10px] text-slate-400">{formatTimeIst(r.started_at)}</span>
                  </div>
                ))}
              </div>
            )}

            {rightTab === "alerts" &&
              (alerts.length === 0 ? (
                <p className="text-xs text-slate-500 p-4 text-center">
                  No price alerts dispatched yet. Trigger a district spike (+5%) to watch targeted M5 alerts fire.
                </p>
              ) : (
                alerts.map((al) => (
                  <div key={al.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-amber-300">
                        {al.shop_name} ({al.district})
                      </span>
                      <span className="text-[10px] text-slate-400">Run #{al.run_id}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-300">{al.cluster_label}</p>
                    <p className="text-[10px] text-slate-400">
                      {formatInr(al.old_avg_price)} → {formatInr(al.new_avg_price)} ({al.delta_pct > 0 ? "+" : ""}
                      {al.delta_pct}%)
                    </p>
                  </div>
                ))
              ))}
          </div>
        </div>
      </div>

      {/* Bottom Section: Dark-Store Delivery Routing (Uttar Pradesh) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <MapPin className="h-4 w-4 text-emerald-400" />
              Dark-Store Delivery Routing · Uttar Pradesh (Simulated Dispatch)
            </h2>
            <p className="text-[11px] text-slate-400">
              Nearest-neighbor Haversine stop sequencing across Barabanki, Lucknow, Sitapur & Hardoi hubs
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Interactive SVG Hub & Route Map */}
          <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-950/90 p-3">
            <svg viewBox="0 0 400 225" className="w-full h-56">
              <defs>
                <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse">
                  <path d="M 25 0 L 0 0 0 25" fill="none" stroke="#1e293b" strokeWidth="0.7" />
                </pattern>
              </defs>
              <rect width="400" height="225" fill="url(#grid)" rx="8" />

              {/* Dark Store Hub Connections */}
              {locations.map((loc) => {
                const pt = projectToSvg(loc.lat, loc.lng);
                return (
                  <g key={loc.id}>
                    <circle cx={pt.x} cy={pt.y} r="7" fill="#10b981" fillOpacity="0.2" stroke="#10b981" strokeWidth="1.5" />
                    <circle cx={pt.x} cy={pt.y} r="3" fill="#10b981" />
                    <text
                      x={pt.x}
                      y={loc.district === "Barabanki" ? pt.y + 18 : pt.y - 11}
                      textAnchor="middle"
                      fontSize="9.5"
                      fill="#cbd5e1"
                      fontWeight="600"
                    >
                      {loc.district} Hub
                    </text>
                  </g>
                );
              })}

              {/* Active Route Path & Numbered Delivery Pins */}
              {activeRoute?.dark_store && activeRoute.stops.length > 0 && (() => {
                const storePt = projectToSvg(activeRoute.dark_store.lat, activeRoute.dark_store.lng);
                const stopPts = activeRoute.stops.map((s) => ({
                  ...s,
                  pt: projectToSvg(s.lat, s.lng),
                }));
                const poly = [storePt, ...stopPts.map((s) => s.pt)]
                  .map((p) => `${p.x},${p.y}`)
                  .join(" ");
                return (
                  <g>
                    <polyline
                      points={poly}
                      fill="none"
                      stroke="#34d399"
                      strokeWidth="2.2"
                      strokeDasharray="5 3"
                    />
                    {stopPts.map((s) => (
                      <g key={s.id}>
                        <circle cx={s.pt.x} cy={s.pt.y} r="9" fill="#059669" stroke="#ecfdf5" strokeWidth="1.5" />
                        <text x={s.pt.x} y={s.pt.y + 3} textAnchor="middle" fontSize="9" fill="#ffffff" fontWeight="700">
                          {s.stop_sequence}
                        </text>
                      </g>
                    ))}
                  </g>
                );
              })()}
            </svg>
          </div>

          {/* Dispatch Route Table */}
          <div className="lg:col-span-7 space-y-3 max-h-64 overflow-y-auto pr-1">
            {routes.length === 0 ? (
              <div className="flex h-52 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
                Place an order in WhatsApp Simulator to see automatic Dark-Store route assignment & stop sequencing.
              </div>
            ) : (
              routes.map((rt) => (
                <div key={rt.id} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-100">
                        {rt.route_code} · {rt.vehicle_type} · {rt.total_distance_km} km · {rt.total_weight_kg} kg
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {rt.dark_store?.name} · Driver: {rt.driver_name} ({rt.dispatch_slot})
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium uppercase text-emerald-300">
                        {rt.status}
                      </span>
                      {rt.status === "planned" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRouteAdvance(rt.id, "in_transit")}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500"
                        >
                          <Play className="h-3 w-3" /> Dispatch
                        </button>
                      )}
                      {rt.status === "in_transit" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRouteAdvance(rt.id, "completed")}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-sky-500"
                        >
                          <CheckCircle2 className="h-3 w-3" /> Mark Delivered
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="divide-y divide-slate-800/80 text-[11px]">
                    {rt.stops.map((st) => (
                      <div key={st.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                        <span className="text-slate-200">
                          <strong className="text-emerald-300">Stop #{st.stop_sequence}</strong> · {st.shop_name} (Pin{" "}
                          {st.pin_code}) · #{st.order_number} · {st.weight_kg} kg
                        </span>
                        <span className="text-slate-400">
                          <span className="text-emerald-300">{st.payment_status}</span> · {st.eta_window}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
