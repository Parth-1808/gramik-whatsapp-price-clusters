import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  MapPin,
  Play,
  Search,
  Truck,
  Upload,
} from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { DeliveryMap } from "./DeliveryMap";
import { api, formatInr, formatTimeIst } from "../lib/api";
import {
  formatAvgShift,
  formatDateTimeIst,
  humanizeGroup,
  humanizePaymentStatus,
  humanizeSource,
  parseErrorMessage,
} from "../lib/format";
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
  initialTab?: "clusters" | "feed" | "alerts" | "routing";
  onOpenDemo?: () => void;
}

type OpsTab = "clusters" | "feed" | "alerts" | "routing";

const CHANGE_BADGES: Record<string, { label: string; cls: string }> = {
  member_moved: { label: "Moved", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  range_changed: { label: "Price Shift", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  created: { label: "New Cluster", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  removed: { label: "Removed", cls: "bg-rose-50 text-rose-800 border-rose-200" },
};

const ROUTE_STATUS: Record<string, { label: string; cls: string }> = {
  planned: { label: "Planned", cls: "bg-slate-100 text-slate-700 border-slate-200" },
  in_transit: { label: "In Transit", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  completed: { label: "Delivered", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
};

export function ClustersRoutingOps({
  refreshSignal,
  onDataMutated,
  initialTab = "clusters",
  onOpenDemo,
}: ClustersRoutingOpsProps) {
  const [clusters, setClusters] = useState<ClusterItem[]>([]);
  const [changes, setChanges] = useState<ClusterChangeItem[]>([]);
  const [runs, setRuns] = useState<PriceRunItem[]>([]);
  const [alerts, setAlerts] = useState<AlertLogItem[]>([]);
  const [routes, setRoutes] = useState<DeliveryRouteItem[]>([]);
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [activeTab, setActiveTab] = useState<OpsTab>(initialTab);
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<"volatility" | "price" | "retailers">("volatility");
  const [showMethod, setShowMethod] = useState(false);
  const [selectedRouteId, setSelectedRouteId] = useState<number | null>(null);
  const [csvInput, setCsvInput] = useState(
    "sku_code,district,price\nFERT-DAP-IFFCO-50,Sitapur,1435\nFERT-UREA-IFFCO-45,Lucknow,285"
  );
  const [csvFeedback, setCsvFeedback] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const loadAll = async () => {
    try {
      const [c, ch, r, al, rt, locs] = await Promise.all([
        api.getClusters(),
        api.getClusterChanges(50),
        api.getRuns(20),
        api.getAlerts(60),
        api.getRoutes(),
        api.getLocations(),
      ]);
      setClusters(c);
      setChanges(ch);
      setRuns(r);
      setAlerts(al);
      setRoutes(rt);
      setLocations(locs);
      setSelectedRouteId((curr) =>
        curr !== null && rt.some((item) => item.id === curr) ? curr : rt[0]?.id ?? null
      );
    } catch {
      // ignore transient poll failures
    }
  };

  useEffect(() => {
    void loadAll();
  }, [refreshSignal]);

  const handleCsvUpload = async () => {
    setBusy(true);
    setCsvFeedback(null);
    try {
      const res = await api.uploadCsv(csvInput, `csv_ui_${Date.now()}`);
      setCsvFeedback({
        msg: `Ingested Run #${res.run_id}: ${res.rows_in} rows processed, ${res.rows_changed} prices changed. Clusters updated.`,
      });
      await loadAll();
      onDataMutated();
    } catch (err) {
      setCsvFeedback({ msg: parseErrorMessage(err, "CSV upload failed."), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const handleRouteAdvance = async (routeId: number, status: "in_transit" | "completed") => {
    setBusy(true);
    setRouteError(null);
    try {
      await api.updateRouteStatus(routeId, status);
      await loadAll();
      onDataMutated();
    } catch (err) {
      setRouteError(parseErrorMessage(err, "Failed to update route status."));
    } finally {
      setBusy(false);
    }
  };

  const totalMembers = clusters.reduce((sum, c) => sum + c.member_count, 0);
  const totalDispatchKg = routes.reduce((sum, r) => sum + r.total_weight_kg, 0);
  const comparableGroups = useMemo(
    () => Array.from(new Set(clusters.map((c) => c.comparable_group))),
    [clusters]
  );

  const visibleClusters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = clusters.filter((c) => {
      if (groupFilter !== "ALL" && c.comparable_group !== groupFilter) return false;
      if (!q) return true;
      return (
        c.label.toLowerCase().includes(q) ||
        c.agent_name.toLowerCase().includes(q) ||
        c.comparable_group.toLowerCase().includes(q) ||
        c.members.some(
          (m) =>
            m.sku_name.toLowerCase().includes(q) ||
            m.brand.toLowerCase().includes(q) ||
            m.district.toLowerCase().includes(q)
        )
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === "volatility") return Math.abs(b.trend_delta_pct) - Math.abs(a.trend_delta_pct);
      if (sortBy === "retailers") return b.retailer_count - a.retailer_count;
      return b.avg_price - a.avg_price;
    });
  }, [clusters, groupFilter, searchQuery, sortBy]);

  const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;

  const tabs: Array<{ id: OpsTab; label: string; count: number }> = [
    { id: "clusters", label: "Price Clusters", count: clusters.length },
    { id: "feed", label: "Price Runs & CSV", count: runs.length },
    { id: "alerts", label: "Alert Ledger", count: alerts.length },
    { id: "routing", label: "Delivery Routing", count: routes.length },
  ];

  return (
    <div className="space-y-4 pb-8">
      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Active Price Clusters</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-[#166534]">
              <Layers className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {clusters.length}
          </p>
          <p className="mt-0.5 text-[11px] font-medium text-[#166534]">
            Agglomerative + Hungarian IDs
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Tracked SKU-Locations</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-50 text-sky-700">
              <Activity className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {totalMembers}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {locations.length} UP dark-store districts
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Alerts Sent (No Spam)</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
              <Bell className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {alerts.length}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            ≥2% move · 1 alert per run/cluster
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Dispatch Load</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-[#166534]">
              <Truck className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {totalDispatchKg.toLocaleString("en-IN")} kg
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {routes.length} dark-store route{routes.length === 1 ? "" : "s"} batched
          </p>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-[#166534] text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {tab.label}
                <span
                  className={`rounded-full px-1.5 py-0 text-[10px] font-bold tabular-nums ${
                    active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setShowMethod((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition"
        >
          <Info className="h-3.5 w-3.5 text-[#166534]" />
          How clustering works
          {showMethod ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Progressive-Disclosure ML Methodology Card */}
      {showMethod && (
        <div className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <p className="font-bold text-[#166534]">1. Comparable Market Grouping</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              SKU-locations are segmented by product type and pack size (e.g., DAP 50kg, Urea 45kg) so unrelated products never get mixed into the same price band.
            </p>
          </div>
          <div>
            <p className="font-bold text-[#166534]">2. Complete-Linkage Distance</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              Groups items sitting at similar prices and moving together over 24h (guaranteed max spread ≤ 3.5%).
            </p>
            <code className="mt-1.5 block rounded-lg bg-slate-50 border border-slate-200 px-2 py-1 font-mono text-[10.5px] text-slate-800">
              D(i,j) = 0.70·|pᵢ−pⱼ|/med + 0.30·mean|Δᵢ,ₕ−Δⱼ,ₕ|
            </code>
          </div>
          <div>
            <p className="font-bold text-[#166534]">3. Persistent Cluster IDs</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              Hungarian matching (<code className="font-mono text-[11px]">linear_sum_assignment</code>) preserves cluster IDs and sales agent ownership across hourly runs, logging only real splits, moves, and shifts.
            </p>
          </div>
        </div>
      )}

      {/* TAB 1: PRICE CLUSTERS + CHANGE LOG */}
      {activeTab === "clusters" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Cluster Cards */}
          <div className="lg:col-span-8 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Dynamic Price Clusters</h2>
                <p className="text-xs text-slate-500">
                  Grouped by price band &amp; 24h co-movement · updated automatically every price run
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search SKU, district…"
                    className="w-48 rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
                  />
                </div>
                <select
                  value={groupFilter}
                  onChange={(e) => setGroupFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-[#166534] focus:outline-none"
                >
                  <option value="ALL">All Groups ({clusters.length})</option>
                  {comparableGroups.map((g) => (
                    <option key={g} value={g}>
                      {humanizeGroup(g)}
                    </option>
                  ))}
                </select>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as "volatility" | "price" | "retailers")}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-[#166534] focus:outline-none"
                >
                  <option value="volatility">Sort: Biggest Move</option>
                  <option value="retailers">Sort: Most Retailers</option>
                  <option value="price">Sort: Highest Price</option>
                </select>
              </div>
            </div>

            <div className="space-y-3 max-h-[600px] overflow-y-auto thin-scroll pr-1">
              {visibleClusters.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500">
                  No clusters match your filter.
                </div>
              ) : (
                visibleClusters.map((c) => {
                  const isHighVol = Math.abs(c.trend_delta_pct) >= 2.0;
                  const sparkData = c.sparkline.map((v, i) => ({ i, v }));
                  const span = Math.max(c.max_price - c.min_price, 1);
                  const avgPct = c.max_price > c.min_price
                    ? Math.min(100, Math.max(0, ((c.avg_price - c.min_price) / span) * 100))
                    : 50;
                  const spreadPct = c.avg_price > 0
                    ? (((c.max_price - c.min_price) / c.avg_price) * 100).toFixed(1)
                    : "0.0";

                  return (
                    <div
                      key={c.id}
                      className={`rounded-xl border p-3.5 transition ${
                        isHighVol
                          ? "border-amber-300 bg-amber-50/40"
                          : "border-slate-200 bg-slate-50/40 hover:bg-white hover:border-slate-300"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-md bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                              #{c.id}
                            </span>
                            <h3 className="text-[13px] font-bold text-slate-900">{c.label}</h3>
                            {isHighVol && (
                              <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold text-amber-900 tabular-nums">
                                {c.trend_delta_pct > 0 ? `+${c.trend_delta_pct}%` : `${c.trend_delta_pct}%`} Alert Zone
                              </span>
                            )}
                          </div>

                          {/* Visual Min / Avg / Max Bar */}
                          <div className="flex flex-wrap items-center gap-3 text-[11.5px] tabular-nums">
                            <span className="text-slate-600">
                              Min <strong className="text-slate-800">{formatInr(c.min_price)}</strong>
                            </span>
                            <div className="hidden sm:flex items-center gap-2 w-28">
                              <div className="relative h-1.5 flex-1 rounded-full bg-slate-200">
                                <span
                                  className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-2.5 w-2.5 rounded-full border-2 border-white shadow-sm ${
                                    isHighVol ? "bg-amber-500" : "bg-[#166534]"
                                  }`}
                                  style={{ left: `${avgPct}%` }}
                                />
                              </div>
                            </div>
                            <span className="text-[#166534] font-semibold">
                              Avg {formatInr(c.avg_price)}
                            </span>
                            <span className="text-slate-600">
                              Max <strong className="text-slate-800">{formatInr(c.max_price)}</strong>
                            </span>
                            <span className="text-slate-300">|</span>
                            <span className="text-slate-600">
                              Owner: <strong className="text-slate-800">{c.agent_name}</strong>
                            </span>
                            <span className="text-slate-500">
                              · {c.retailer_count} retailer{c.retailer_count === 1 ? "" : "s"}
                            </span>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {c.members.map((m) => (
                              <span
                                key={`${m.sku_id}-${m.location_id}`}
                                className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 tabular-nums"
                              >
                                {m.brand} · {m.district}:{" "}
                                <strong className="text-slate-900">{formatInr(m.price)}</strong>
                              </span>
                            ))}
                          </div>

                          <details className="text-[11px] text-slate-500 pt-0.5">
                            <summary className="cursor-pointer font-medium text-slate-500 hover:text-slate-800 select-none w-fit">
                              Technical details
                            </summary>
                            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-white border border-slate-200 px-2.5 py-1.5 font-mono text-[10.5px] text-slate-600">
                              <span>key: {c.stable_key}</span>
                              <span>group: {c.comparable_group}</span>
                              <span>method: {c.method}</span>
                              <span>spread: {spreadPct}%</span>
                              <span>updated: {formatTimeIst(c.updated_at)}</span>
                            </div>
                          </details>
                        </div>

                        {sparkData.length >= 2 && (
                          <div className="w-28 shrink-0 text-right">
                            <div className="h-12 w-full">
                              <ResponsiveContainer width="100%" height="100%">
                                <LineChart data={sparkData}>
                                  <YAxis hide domain={["dataMin - 2", "dataMax + 2"]} />
                                  <Tooltip
                                    contentStyle={{
                                      backgroundColor: "#ffffff",
                                      border: "1px solid #cbd5e1",
                                      borderRadius: "8px",
                                      fontSize: "11px",
                                      padding: "4px 8px",
                                    }}
                                    labelFormatter={() => ""}
                                    formatter={(v) => [formatInr(Number(v)), "Avg"]}
                                  />
                                  <Line
                                    type="monotone"
                                    dataKey="v"
                                    stroke={isHighVol ? "#d97706" : "#166534"}
                                    strokeWidth={2}
                                    dot={false}
                                  />
                                </LineChart>
                              </ResponsiveContainer>
                            </div>
                            <span
                              className={`text-[10.5px] font-semibold tabular-nums ${
                                c.trend_delta_pct > 0
                                  ? "text-amber-700"
                                  : c.trend_delta_pct < 0
                                  ? "text-[#166534]"
                                  : "text-slate-500"
                              }`}
                            >
                              {c.trend_delta_pct > 0 ? "+" : ""}
                              {c.trend_delta_pct}% (24h)
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Cluster Change Log */}
          <div className="lg:col-span-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Cluster Change Log</h2>
                <p className="text-xs text-slate-500">Every split, move &amp; band shift</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 tabular-nums">
                {changes.length}
              </span>
            </div>

            <div className="space-y-2 max-h-[600px] overflow-y-auto thin-scroll pr-1">
              {changes.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
                  No cluster changes logged yet. Run a price feed or simulate a spike to see updates here.
                </p>
              ) : (
                changes.map((ch) => {
                  const badge = CHANGE_BADGES[ch.change_type] ?? {
                    label: ch.change_type,
                    cls: "bg-slate-100 text-slate-700 border-slate-200",
                  };
                  const summary =
                    ch.change_type === "member_moved"
                      ? `${String(ch.details.sku_name ?? "SKU")} (${String(
                          ch.details.district ?? ""
                        )}) moved to Cluster #${String(ch.details.to_cluster_id ?? "?")} at ${formatInr(
                          Number(ch.details.price ?? 0)
                        )}`
                      : ch.change_type === "range_changed"
                      ? (() => {
                          const { oldText, newText } = formatAvgShift(
                            Number(ch.details.old_avg ?? 0),
                            Number(ch.details.new_avg ?? 0)
                          );
                          return `${String(ch.details.label ?? "Cluster")} avg shifted from ${oldText} to ${newText}`;
                        })()
                      : String(ch.details.label ?? `Cluster #${ch.cluster_id ?? "?"} updated`);

                  return (
                    <div
                      key={ch.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        <span className="text-[10.5px] text-slate-500 tabular-nums">
                          Run #{ch.run_id} · {formatTimeIst(ch.created_at)}
                        </span>
                      </div>
                      <p className="text-[12px] text-slate-800 leading-snug">{summary}</p>
                      <details className="text-[10px] text-slate-500">
                        <summary className="cursor-pointer hover:text-slate-700 select-none w-fit">
                          Raw diff payload
                        </summary>
                        <pre className="mt-1 overflow-x-auto rounded bg-white border border-slate-200 p-2 font-mono text-[10px] text-slate-600">
                          {JSON.stringify(ch.details, null, 2)}
                        </pre>
                      </details>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PRICE RUNS & CSV */}
      {activeTab === "feed" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* CSV Upload Card */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <Upload className="h-4 w-4 text-[#166534]" /> CSV Price Ingestion
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload or edit rows to trigger an idempotent price run &amp; re-cluster.
                </p>
              </div>
              <label className="cursor-pointer rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 transition shrink-0">
                Load .csv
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

            <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] text-slate-600">
              Required header:{" "}
              <code className="font-mono font-semibold text-slate-800">sku_code,district,price</code>
            </div>

            <textarea
              rows={5}
              value={csvInput}
              onChange={(e) => setCsvInput(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-3 font-mono text-xs text-slate-900 focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
            />

            {csvFeedback && (
              <div
                className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                  csvFeedback.isError
                    ? "border-rose-200 bg-rose-50 text-rose-800"
                    : "border-emerald-200 bg-emerald-50 text-emerald-900"
                }`}
              >
                {csvFeedback.isError ? (
                  <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                )}
                <span>{csvFeedback.msg}</span>
              </div>
            )}

            <button
              type="button"
              disabled={busy || !csvInput.trim()}
              onClick={() => void handleCsvUpload()}
              className="w-full rounded-xl bg-[#166534] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#14532D] transition disabled:opacity-50"
            >
              {busy ? "Processing…" : "Ingest CSV Batch"}
            </button>
          </div>

          {/* Price Run History Table */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm space-y-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Price Run History</h2>
              <p className="text-xs text-slate-500">
                Append-only history with UNIQUE(sku_id, location_id, run_id) deduplication
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Run</th>
                    <th className="py-2 pr-3">Source</th>
                    <th className="py-2 pr-3 text-right">Rows In</th>
                    <th className="py-2 pr-3 text-right">Changed</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Started</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {runs.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="py-2.5 pr-3 font-mono font-semibold text-slate-900">#{r.id}</td>
                      <td className="py-2.5 pr-3 text-slate-700 font-medium">{humanizeSource(r.source)}</td>
                      <td className="py-2.5 pr-3 text-right text-slate-700">{r.rows_in}</td>
                      <td className="py-2.5 pr-3 text-right font-semibold text-[#166534]">{r.rows_changed}</td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            r.status === "completed" || r.status === "success"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="py-2.5 text-right text-slate-500">{formatDateTimeIst(r.started_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ALERT LEDGER */}
      {activeTab === "alerts" && (
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Non-Spam Price Alert Ledger</h2>
              <p className="text-xs text-slate-500">
                Triggered only when a cluster average crosses ±2.0%, deduplicated per run/cluster/retailer with cooldown.
              </p>
            </div>
            {onOpenDemo && (
              <button
                type="button"
                onClick={onOpenDemo}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#166534] hover:bg-emerald-100 transition"
              >
                Open Live Demo <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {alerts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center space-y-2">
              <Bell className="mx-auto h-7 w-7 text-slate-300" />
              <p className="text-sm font-semibold text-slate-700">No price alerts sent yet</p>
              <p className="text-xs text-slate-500">
                Click <strong>Simulate Spike</strong> in the top bar (+5.5% DAP in Barabanki) to watch targeted WhatsApp alerts fire.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Retailer</th>
                    <th className="py-2 pr-3">Cluster</th>
                    <th className="py-2 pr-3 text-right">Old → New Avg</th>
                    <th className="py-2 pr-3 text-right">Change</th>
                    <th className="py-2 pr-3 text-right">Run</th>
                    <th className="py-2 text-right">Sent At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {alerts.map((al) => {
                    const rising = al.delta_pct >= 0;
                    return (
                      <tr key={al.id} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3">
                          <p className="font-semibold text-slate-900">{al.shop_name}</p>
                          <p className="text-[11px] text-slate-500">{al.district}</p>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-700">{al.cluster_label}</td>
                        <td className="py-2.5 pr-3 text-right font-mono text-slate-800">
                          {formatInr(al.old_avg_price)} → <strong>{formatInr(al.new_avg_price)}</strong>
                        </td>
                        <td className="py-2.5 pr-3 text-right">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${
                              rising
                                ? "border-amber-200 bg-amber-50 text-amber-800"
                                : "border-emerald-200 bg-emerald-50 text-emerald-800"
                            }`}
                          >
                            {rising ? "+" : ""}
                            {al.delta_pct}%
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono text-slate-600">#{al.run_id}</td>
                        <td className="py-2.5 text-right text-slate-500">{formatDateTimeIst(al.sent_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: DARK-STORE DELIVERY ROUTING */}
      {activeTab === "routing" && (
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-[#166534]" />
                Dark-Store Delivery Routing · Uttar Pradesh
              </h2>
              <p className="text-xs text-slate-500">
                Nearest-neighbor Haversine stop sequencing across Barabanki, Lucknow, Sitapur &amp; Hardoi hubs (simulated dispatch)
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#166534] ring-4 ring-emerald-100" />
                Dark Store Hub
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-4 w-4 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center">
                  1
                </span>
                Selected Stop
              </span>
            </div>
          </div>

          {routeError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <AlertCircle className="h-4 w-4 text-rose-600" /> {routeError}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Real Interactive Map (OpenStreetMap / CARTO / Satellite + OSRM Road Routing) */}
            <div className="lg:col-span-6">
              <DeliveryMap
                locations={locations}
                routes={routes}
                activeRoute={activeRoute}
                onSelectRoute={setSelectedRouteId}
              />
            </div>

            {/* Interactive Route Cards */}
            <div className="lg:col-span-6 space-y-3 max-h-[452px] overflow-y-auto thin-scroll pr-1">
              {routes.length === 0 ? (
                <div className="flex flex-col h-64 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/50 p-6 text-center space-y-2">
                  <Truck className="h-7 w-7 text-slate-300" />
                  <p className="text-sm font-semibold text-slate-700">No dispatch routes batched yet</p>
                  <p className="text-xs text-slate-500 max-w-sm">
                    Place an order in Retailer Phone (send <strong>DAP ka rate</strong> → <strong>1</strong> → <strong>20</strong> → <strong>1</strong>) to see automatic dark-store assignment.
                  </p>
                </div>
              ) : (
                routes.map((rt) => {
                  const selected = activeRoute?.id === rt.id;
                  const statusBadge = ROUTE_STATUS[rt.status] ?? {
                    label: rt.status,
                    cls: "bg-slate-100 text-slate-700 border-slate-200",
                  };
                  return (
                    <div
                      key={rt.id}
                      onClick={() => setSelectedRouteId(rt.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") setSelectedRouteId(rt.id);
                      }}
                      className={`cursor-pointer rounded-xl border p-3.5 space-y-2.5 transition ${
                        selected
                          ? "border-[#166534] bg-emerald-50/30 ring-1 ring-[#166534]/20"
                          : "border-slate-200 bg-white hover:border-slate-300"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-[13px] font-bold text-slate-900 tabular-nums">
                            {rt.route_code}{" "}
                            <span className="font-medium text-slate-500">
                              · {rt.vehicle_type} · {rt.total_distance_km} km · {rt.total_weight_kg} kg
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            {rt.dark_store?.name} · Driver: <strong>{rt.driver_name}</strong> ({rt.dispatch_slot})
                          </p>
                        </div>
                        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                          <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                          {rt.status === "planned" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRouteAdvance(rt.id, "in_transit")}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#166534] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#14532D] transition"
                            >
                              <Play className="h-3 w-3 fill-current" /> Dispatch
                            </button>
                          )}
                          {rt.status === "in_transit" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRouteAdvance(rt.id, "completed")}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-800 transition"
                            >
                              <CheckCircle2 className="h-3 w-3" /> Mark Delivered
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200/80 bg-white px-3 text-[11.5px]">
                        {rt.stops.map((st) => {
                          const pay = humanizePaymentStatus(st.payment_status);
                          return (
                            <div
                              key={st.id}
                              className="flex flex-wrap items-center justify-between gap-2 py-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white">
                                  {st.stop_sequence}
                                </span>
                                <div className="min-w-0">
                                  <p className="font-semibold text-slate-900 truncate">
                                    {st.shop_name}{" "}
                                    <span className="font-normal text-slate-500">
                                      (PIN {st.pin_code}) · #{st.order_number}
                                    </span>
                                  </p>
                                  <p className="text-[10.5px] text-slate-500 truncate">
                                    {st.items_summary || `${st.weight_kg} kg`} · {st.weight_kg} kg
                                  </p>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0 tabular-nums">
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                    pay.tone === "emerald"
                                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                      : pay.tone === "amber"
                                      ? "border-amber-200 bg-amber-50 text-amber-800"
                                      : pay.tone === "sky"
                                      ? "border-sky-200 bg-sky-50 text-sky-800"
                                      : "border-slate-200 bg-slate-100 text-slate-700"
                                  }`}
                                >
                                  {pay.label}
                                </span>
                                <span className="text-[11px] font-medium text-slate-600">{st.eta_window}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
