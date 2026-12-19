import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  Bell,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Info,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Smartphone,
  Truck,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, formatInr, formatTimeIst } from "../lib/api";
import { formatDateTimeIst, formatRsAxis, humanizeGroup, humanizeSource, parseErrorMessage } from "../lib/format";
import type {
  AlertLogItem,
  ClusterChangeItem,
  ClusterItem,
  ClusterRetailerItem,
  DeliveryRouteItem,
  PriceHistoryPoint,
  PriceRunItem,
  QueueTrendPoint,
} from "../types";

export type OpsTab = "clusters" | "feed" | "alerts" | "routes";

interface ClustersOpsProps {
  clusters: ClusterItem[];
  changes: ClusterChangeItem[];
  runs: PriceRunItem[];
  alerts: AlertLogItem[];
  routes: DeliveryRouteItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  activeTab: OpsTab;
  onChangeTab: (tab: OpsTab) => void;
  selectedClusterRequest: { clusterId: number; skuId?: number; locationId?: number } | null;
  onClearClusterRequest: () => void;
  onOpenRetailerChat: (phone: string) => void;
  onSimulateSpike: () => void;
  onDataMutated: () => void;
}

const CHANGE_BADGES: Record<string, { label: string; cls: string }> = {
  member_moved: { label: "Moved", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  range_changed: { label: "Range Shift", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  created: { label: "Created", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  removed: { label: "Removed", cls: "bg-rose-50 text-rose-800 border-rose-200" },
};

export function ClustersOps({
  clusters,
  changes,
  runs,
  alerts,
  routes,
  loading,
  error,
  onRetry,
  activeTab,
  onChangeTab,
  selectedClusterRequest,
  onClearClusterRequest,
  onOpenRetailerChat,
  onSimulateSpike,
  onDataMutated,
}: ClustersOpsProps) {
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [showMethod, setShowMethod] = useState(false);
  const [csvInput, setCsvInput] = useState(
    "sku_code,district,price\nFERT-DAP-IFFCO-50,Sitapur,1435\nFERT-UREA-IFFCO-45,Lucknow,285"
  );
  const [csvFeedback, setCsvFeedback] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleRouteAdvance = async (routeId: number, status: "in_transit" | "completed") => {
    setBusy(true);
    setRouteError(null);
    try {
      await api.updateRouteStatus(routeId, status);
      onDataMutated();
    } catch (err) {
      setRouteError(parseErrorMessage(err, "Could not update route status."));
    } finally {
      setBusy(false);
    }
  };

  // Cluster detail drawer state (real DB drill-down!)
  const [openClusterId, setOpenClusterId] = useState<number | null>(null);
  const [detailTrend, setDetailTrend] = useState<QueueTrendPoint[]>([]);
  const [detailRetailers, setDetailRetailers] = useState<ClusterRetailerItem[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedSku, setSelectedSku] = useState<{ skuId: number; locationId: number; label: string } | null>(null);
  const [skuHistory, setSkuHistory] = useState<PriceHistoryPoint[]>([]);
  const [skuHistLoading, setSkuHistLoading] = useState(false);

  const openCluster = clusters.find((c) => c.id === openClusterId) ?? null;

  useEffect(() => {
    if (!selectedClusterRequest) return;
    onChangeTab("clusters");
    setOpenClusterId(selectedClusterRequest.clusterId);
    if (selectedClusterRequest.skuId && selectedClusterRequest.locationId) {
      const target = clusters.find((c) => c.id === selectedClusterRequest.clusterId);
      const member = target?.members.find(
        (m) => m.sku_id === selectedClusterRequest.skuId && m.location_id === selectedClusterRequest.locationId
      );
      setSelectedSku({
        skuId: selectedClusterRequest.skuId,
        locationId: selectedClusterRequest.locationId,
        label: member ? `${member.sku_name} (${member.district})` : `SKU #${selectedClusterRequest.skuId}`,
      });
    }
    onClearClusterRequest();
  }, [selectedClusterRequest]);

  useEffect(() => {
    if (openClusterId === null) return;
    let active = true;
    setDetailLoading(true);
    void Promise.all([api.getClusterTrend(openClusterId, 30), api.getClusterRetailers(openClusterId)])
      .then(([trend, rets]) => {
        if (!active) return;
        setDetailTrend(trend);
        setDetailRetailers(rets);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [openClusterId]);

  useEffect(() => {
    if (!selectedSku) {
      setSkuHistory([]);
      return;
    }
    let active = true;
    setSkuHistLoading(true);
    void api
      .getPriceHistory(selectedSku.skuId, selectedSku.locationId, 30)
      .then((pts) => {
        if (active) setSkuHistory(pts);
      })
      .finally(() => {
        if (active) setSkuHistLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedSku?.skuId, selectedSku?.locationId]);

  const handleCsvUpload = async () => {
    setBusy(true);
    setCsvFeedback(null);
    try {
      const res = await api.uploadCsv(csvInput, `csv_ui_${Date.now()}`);
      setCsvFeedback({
        msg: `Run #${res.run_id}: ${res.rows_in} rows ingested, ${res.rows_changed} changed. Clusters updated.`,
      });
      onDataMutated();
    } catch (err) {
      setCsvFeedback({ msg: parseErrorMessage(err, "CSV upload failed."), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const totalMembers = clusters.reduce((sum, c) => sum + c.member_count, 0);
  const comparableGroups = useMemo(
    () => Array.from(new Set(clusters.map((c) => c.comparable_group))),
    [clusters]
  );

  const visibleClusters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return clusters
      .filter((c) => {
        if (groupFilter !== "ALL" && c.comparable_group !== groupFilter) return false;
        if (!q) return true;
        return (
          c.label.toLowerCase().includes(q) ||
          c.agent_name.toLowerCase().includes(q) ||
          c.members.some((m) => m.sku_name.toLowerCase().includes(q) || m.district.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Math.abs(b.trend_delta_pct) - Math.abs(a.trend_delta_pct));
  }, [clusters, groupFilter, searchQuery]);

  // Build quick phone lookup for clicking Alert Log rows -> open retailer chat
  const phoneByRetailerId = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of detailRetailers) map.set(r.id, r.phone);
    return map;
  }, [detailRetailers]);

  const handleAlertRowClick = async (alert: AlertLogItem) => {
    const cached = phoneByRetailerId.get(alert.retailer_id);
    if (cached) {
      onOpenRetailerChat(cached);
      return;
    }
    try {
      const matches = await api.getRetailers(alert.shop_name, 20);
      const exact = matches.find((r) => r.id === alert.retailer_id) ?? matches[0];
      if (exact) onOpenRetailerChat(exact.phone);
    } catch {
      // ignore
    }
  };

  if (loading && clusters.length === 0) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-40 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-10">
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white"
          >
            <RefreshCw className="h-3 w-3" /> Retry
          </button>
        </div>
      )}

      {/* 3 Focused KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Active Price Clusters</span>
            <Layers className="h-4 w-4 text-[#166534]" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">{clusters.length}</p>
          <p className="text-[11px] text-[#166534]">Agglomerative + Hungarian IDs</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Tracked SKU-Locations</span>
            <Activity className="h-4 w-4 text-sky-700" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">{totalMembers}</p>
          <p className="text-[11px] text-slate-500">28 SKUs × 4 UP districts</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Price Alerts Logged</span>
            <Bell className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">{alerts.length}</p>
          <p className="text-[11px] text-slate-500">≥2% move · 1 alert per change</p>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          {(
            [
              { id: "clusters", label: "Price Clusters", count: clusters.length },
              { id: "feed", label: "Price Runs & CSV", count: runs.length },
              { id: "alerts", label: "Alert Log", count: alerts.length },
              { id: "routes", label: "Dispatch Routes", count: routes.length },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === tab.id ? "bg-[#166534] text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {tab.label}
              <span
                className={`rounded-full px-1.5 text-[10px] tabular-nums ${
                  activeTab === tab.id ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                }`}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowMethod((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Info className="h-3.5 w-3.5 text-[#166534]" />
          How clustering works
          {showMethod ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {showMethod && (
        <div className="rounded-2xl border border-emerald-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs shadow-sm">
          <div>
            <p className="font-bold text-[#166534]">1. Product-Group Segmentation</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              SKU-locations are segmented by product &amp; pack size (DAP 50kg, Urea 45kg) so unrelated inputs never mix in one band.
            </p>
          </div>
          <div>
            <p className="font-bold text-[#166534]">2. Complete-Linkage Clustering</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              Agglomerative clustering weights price level (70%) and recent movement (30%) with a 3.5% max spread so district spikes split cleanly.
            </p>
          </div>
          <div>
            <p className="font-bold text-[#166534]">3. Stable IDs &amp; Change Log</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              Hungarian assignment matches new and previous clusters by overlap and price proximity so agent ownership stays stable.
            </p>
          </div>
        </div>
      )}

      {/* TAB 1: Clusters + Change Log */}
      {activeTab === "clusters" && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 space-y-3">
            <div className="flex flex-wrap gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search cluster, SKU, district, or agent…"
                  className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs focus:border-[#166534] focus:outline-none"
                />
              </div>
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-[#166534] focus:outline-none"
              >
                <option value="ALL">All Groups</option>
                {comparableGroups.map((g) => (
                  <option key={g} value={g}>
                    {humanizeGroup(g)}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {visibleClusters.map((c) => {
                const isSelected = openClusterId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setOpenClusterId(c.id);
                      setSelectedSku(
                        c.members[0]
                          ? {
                              skuId: c.members[0].sku_id,
                              locationId: c.members[0].location_id,
                              label: `${c.members[0].sku_name} (${c.members[0].district})`,
                            }
                          : null
                      );
                    }}
                    className={`text-left rounded-2xl border bg-white p-3.5 shadow-sm space-y-2.5 transition ${
                      isSelected
                        ? "border-[#166534] ring-1 ring-[#166534]/30"
                        : "border-slate-200 hover:border-emerald-300"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 leading-snug">{c.label}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          #{c.id} · Agent: <span className="font-medium text-slate-700">{c.agent_name}</span> ·{" "}
                          {c.retailer_count} retailers
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold tabular-nums ${
                          c.trend_delta_pct > 0
                            ? "bg-rose-50 text-rose-700"
                            : c.trend_delta_pct < 0
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {c.trend_delta_pct >= 0 ? "+" : ""}
                        {c.trend_delta_pct.toFixed(1)}%
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <div className="text-[11px] text-slate-600 tabular-nums space-x-2">
                        <span>
                          Min <strong>{formatInr(c.min_price)}</strong>
                        </span>
                        <span>
                          Avg <strong className="text-[#166534]">{formatInr(c.avg_price)}</strong>
                        </span>
                        <span>
                          Max <strong>{formatInr(c.max_price)}</strong>
                        </span>
                      </div>
                      {c.sparkline.length >= 2 && (
                        <div className="h-8 w-20 shrink-0">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={c.sparkline.map((v, idx) => ({ idx, v }))}>
                              <YAxis domain={["dataMin", "dataMax"]} hide />
                              <Line
                                type="monotone"
                                dataKey="v"
                                stroke="#166534"
                                strokeWidth={1.75}
                                dot={false}
                                isAnimationActive={false}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </div>

                    <div className="border-t border-slate-100 pt-2 flex items-center justify-between text-[11px] text-slate-500">
                      <span>{c.members.length} SKU-locations</span>
                      <span className="inline-flex items-center gap-0.5 font-semibold text-[#166534]">
                        Inspect <ChevronRight className="h-3 w-3" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Panel: Cluster Detail Drawer OR Change Log */}
          {openCluster ? (
            <div className="rounded-2xl border border-emerald-200 bg-white overflow-hidden shadow-sm h-fit sticky top-20">
              <div className="px-4 py-3 border-b border-emerald-100 bg-emerald-50/60 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#166534]">
                    Cluster #{openCluster.id} Detail
                  </p>
                  <p className="text-xs font-bold text-slate-900 leading-snug">{openCluster.label}</p>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Agent: <strong>{openCluster.agent_name}</strong> · {openCluster.retailer_count} subscribed
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOpenClusterId(null);
                    setSelectedSku(null);
                  }}
                  className="rounded-lg p-1 text-slate-500 hover:bg-white"
                  aria-label="Close cluster detail"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {detailLoading ? (
                <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading cluster data…
                </div>
              ) : (
                <div className="p-3.5 space-y-4 max-h-[620px] thin-scroll overflow-y-auto">
                  {/* 24h Cluster Trend */}
                  {detailTrend.length >= 2 && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold text-slate-700">24h Cluster Avg Trend</p>
                      <div className="h-[115px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={detailTrend} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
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
                              formatter={(v: number) => [formatInr(v), "Avg"]}
                              labelFormatter={(l) => `Run #${String(l)}`}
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

                  {/* Members (click to view full SKU price history) */}
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-700">
                      Members ({openCluster.members.length}) — click to inspect history
                    </p>
                    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                      {openCluster.members.map((m) => {
                        const active =
                          selectedSku?.skuId === m.sku_id && selectedSku?.locationId === m.location_id;
                        return (
                          <button
                            key={`${m.sku_id}-${m.location_id}`}
                            type="button"
                            onClick={() =>
                              setSelectedSku({
                                skuId: m.sku_id,
                                locationId: m.location_id,
                                label: `${m.sku_name} (${m.district})`,
                              })
                            }
                            className={`w-full text-left px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] transition ${
                              active ? "bg-emerald-50 text-[#166534]" : "hover:bg-slate-50 text-slate-700"
                            }`}
                          >
                            <span className="truncate">{m.sku_name} · {m.district}</span>
                            <span className="font-bold tabular-nums shrink-0">{formatInr(m.price)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* SKU Full Price History */}
                  {selectedSku && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold text-slate-700 truncate">
                        History: {selectedSku.label}
                      </p>
                      {skuHistLoading ? (
                        <div className="h-[100px] rounded-xl bg-slate-50 animate-pulse" />
                      ) : skuHistory.length >= 2 ? (
                        <div className="h-[110px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={skuHistory} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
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
                                formatter={(v: number) => [formatInr(v), "Price"]}
                                labelFormatter={(l) => `Run #${String(l)}`}
                                contentStyle={{ fontSize: "11px", borderRadius: "8px" }}
                              />
                              <Line
                                type="monotone"
                                dataKey="price"
                                stroke="#0369a1"
                                strokeWidth={2}
                                dot={false}
                                isAnimationActive={false}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400">Not enough runs yet for chart.</p>
                      )}
                    </div>
                  )}

                  {/* Subscribed Retailers (click -> open WhatsApp chat!) */}
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-700">
                      Subscribed Retailers ({detailRetailers.length})
                    </p>
                    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-[190px] overflow-y-auto thin-scroll">
                      {detailRetailers.length === 0 ? (
                        <p className="p-3 text-[11px] text-slate-500">No retailers subscribed yet.</p>
                      ) : (
                        detailRetailers.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => onOpenRetailerChat(r.phone)}
                            className="w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-[11px] hover:bg-emerald-50/70 transition"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-slate-800">{r.shop_name || r.phone}</p>
                              <p className="text-[10px] text-slate-500">{r.district} · {r.pin_code}</p>
                            </div>
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#166534] shrink-0">
                              <Smartphone className="h-3 w-3" /> Chat
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm h-fit">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Cluster Change Log</h3>
              </div>
              <div className="divide-y divide-slate-100 max-h-[620px] thin-scroll overflow-y-auto">
                {changes.length === 0 ? (
                  <div className="p-5 text-center text-xs text-slate-500 space-y-2">
                    <p>No cluster changes recorded since log reset.</p>
                    <button
                      type="button"
                      onClick={onSimulateSpike}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-50 border border-amber-300 px-3 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      <Zap className="h-3 w-3 text-amber-600" /> Trigger Price Spike
                    </button>
                  </div>
                ) : (
                  changes.map((ch) => {
                    const badge = CHANGE_BADGES[ch.change_type] ?? {
                      label: ch.change_type,
                      cls: "bg-slate-100 text-slate-700 border-slate-200",
                    };
                    const details = ch.details ?? {};
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => ch.cluster_id && setOpenClusterId(ch.cluster_id)}
                        className="w-full text-left px-4 py-2.5 text-[11.5px] space-y-1 hover:bg-slate-50 transition"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                            {badge.label}
                          </span>
                          <span className="text-[10.5px] text-slate-400 tabular-nums">
                            Run #{ch.run_id} · {formatTimeIst(ch.created_at)}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-snug">
                          {ch.change_type === "member_moved"
                            ? `${String(details.sku_name ?? "")} (${String(details.district ?? "")}) moved to #${String(
                                details.to_cluster_id ?? ""
                              )}`
                            : String(details.label ?? humanizeGroup(String(details.comparable_group ?? "")))}
                        </p>
                        {ch.change_type === "range_changed" &&
                          details.old_avg !== undefined &&
                          details.new_avg !== undefined && (
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              Avg: {formatInr(Number(details.old_avg))} → {formatInr(Number(details.new_avg))}
                            </p>
                          )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Price Runs & CSV Upload */}
      {activeTab === "feed" && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Price Run History</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2 font-semibold">Run</th>
                    <th className="px-4 py-2 font-semibold">Source</th>
                    <th className="px-4 py-2 font-semibold">Rows In</th>
                    <th className="px-4 py-2 font-semibold">Changed</th>
                    <th className="px-4 py-2 font-semibold">Time (IST)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {runs.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2 font-semibold text-slate-900 tabular-nums">#{r.id}</td>
                      <td className="px-4 py-2 text-slate-600">{humanizeSource(r.source)}</td>
                      <td className="px-4 py-2 tabular-nums text-slate-700">{r.rows_in}</td>
                      <td className="px-4 py-2 tabular-nums font-semibold text-[#166534]">{r.rows_changed}</td>
                      <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{formatDateTimeIst(r.started_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3 h-fit">
            <div className="flex items-center gap-2">
              <Upload className="h-4 w-4 text-[#166534]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">CSV Price Upload</h3>
            </div>
            <textarea
              value={csvInput}
              onChange={(e) => setCsvInput(e.target.value)}
              rows={5}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-800 focus:border-[#166534] focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCsvUpload()}
              className="w-full rounded-xl bg-[#166534] py-2 text-xs font-semibold text-white hover:bg-[#14532D] transition disabled:opacity-50"
            >
              {busy ? "Ingesting…" : "Ingest CSV & Re-cluster"}
            </button>
            {csvFeedback && (
              <p
                className={`text-[11px] rounded-lg px-2.5 py-1.5 border ${
                  csvFeedback.isError
                    ? "border-rose-200 bg-rose-50 text-rose-700"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                {csvFeedback.msg}
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Alert Log (click any row to jump directly into that retailer's WhatsApp chat!) */}
      {activeTab === "alerts" && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Dispatched Price Alerts (click any row to open chat)
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2 font-semibold">Run</th>
                  <th className="px-4 py-2 font-semibold">Retailer</th>
                  <th className="px-4 py-2 font-semibold">Cluster</th>
                  <th className="px-4 py-2 font-semibold">Move</th>
                  <th className="px-4 py-2 font-semibold">Sent (IST)</th>
                  <th className="px-4 py-2 font-semibold" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {alerts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500 space-y-2.5">
                      <p>No price alerts logged yet.</p>
                      <button
                        type="button"
                        onClick={onSimulateSpike}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-50 border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        <Zap className="h-3.5 w-3.5 text-amber-600" /> Simulate Barabanki Spike
                      </button>
                    </td>
                  </tr>
                ) : (
                  alerts.map((a) => (
                    <tr
                      key={a.id}
                      onClick={() => void handleAlertRowClick(a)}
                      className="cursor-pointer hover:bg-emerald-50/60 transition"
                    >
                      <td className="px-4 py-2 tabular-nums font-medium text-slate-700">#{a.run_id}</td>
                      <td className="px-4 py-2">
                        <p className="font-semibold text-slate-900">{a.shop_name}</p>
                        <p className="text-[10.5px] text-slate-500">{a.district}</p>
                      </td>
                      <td className="px-4 py-2 text-slate-700 max-w-[260px] truncate">{a.cluster_label}</td>
                      <td className="px-4 py-2 tabular-nums">
                        <span
                          className={
                            a.delta_pct >= 0 ? "text-rose-700 font-semibold" : "text-emerald-700 font-semibold"
                          }
                        >
                          {formatInr(a.old_avg_price)} → {formatInr(a.new_avg_price)} ({a.delta_pct >= 0 ? "+" : ""}
                          {a.delta_pct.toFixed(1)}%)
                        </span>
                      </td>
                      <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{formatDateTimeIst(a.sent_at)}</td>
                      <td className="px-4 py-2 text-right">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#166534]">
                          <Smartphone className="h-3 w-3" /> Open
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {/* TAB 4: Dispatch Routes (auto-created when an agent approves an order) */}
      {activeTab === "routes" && (
        <div className="space-y-3">
          {routeError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
              {routeError}
            </div>
          )}
          {routes.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-2 shadow-sm">
              <Truck className="h-7 w-7 text-slate-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">No dispatch routes yet</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Approve any retailer order in <strong>Live Demo → Agent Desk</strong> to automatically batch it into a UP dark-store route with vehicle sizing, stops, and ETA sent to WhatsApp.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {routes.map((rt) => {
                const statusBadge =
                  rt.status === "completed"
                    ? "bg-emerald-100 text-[#166534]"
                    : rt.status === "in_transit"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-slate-100 text-slate-700";
                const statusLabel =
                  rt.status === "completed" ? "Delivered" : rt.status === "in_transit" ? "In Transit" : "Planned";
                return (
                  <div key={rt.id} className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
                    <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <Truck className="h-4 w-4 text-[#166534]" />
                          <span className="text-xs font-bold text-slate-900">{rt.route_code}</span>
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${statusBadge}`}>
                            {statusLabel}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {rt.dark_store_name} · {rt.vehicle_type} · {rt.driver_name} ({rt.driver_phone})
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {rt.status === "planned" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRouteAdvance(rt.id, "in_transit")}
                            className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                          >
                            Start Dispatch
                          </button>
                        )}
                        {rt.status === "in_transit" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRouteAdvance(rt.id, "completed")}
                            className="rounded-lg bg-[#166534] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#14532D] disabled:opacity-50"
                          >
                            Mark Delivered
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="px-4 py-2.5 border-b border-slate-100 grid grid-cols-3 gap-2 text-center text-[11px]">
                      <div>
                        <p className="text-slate-500">Total Load</p>
                        <p className="font-bold text-slate-900 tabular-nums">{rt.total_weight_kg.toLocaleString("en-IN")} kg</p>
                      </div>
                      <div>
                        <p className="text-slate-500">Units / Bags</p>
                        <p className="font-bold text-slate-900 tabular-nums">{rt.total_bags}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">Distance</p>
                        <p className="font-bold text-[#166534] tabular-nums">{rt.total_distance_km} km</p>
                      </div>
                    </div>

                    <div className="p-3.5 space-y-2">
                      {/* Clean hub -> stop visual timeline */}
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 pl-1">
                        <span className="h-2.5 w-2.5 rounded-full bg-[#166534] shrink-0" />
                        <span className="font-semibold text-slate-700">{rt.dark_store_name} (Start)</span>
                      </div>
                      {rt.stops.map((s) => (
                        <div key={s.id} className="ml-2 border-l-2 border-emerald-200 pl-3.5 py-1">
                          <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900">
                                Stop #{s.stop_sequence}: {s.shop_name}{" "}
                                <span className="text-[10.5px] font-normal text-slate-500">({s.pin_code})</span>
                              </p>
                              <p className="text-[11px] text-slate-600 mt-0.5">
                                #{s.order_number} · {s.items_summary} · <strong>{formatInr(s.order_total)}</strong>
                              </p>
                              <p className="text-[10.5px] text-slate-500 mt-0.5">
                                +{s.distance_from_prev_km} km · ETA: <span className="text-[#166534] font-medium">{s.eta_window}</span>
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => onOpenRetailerChat(s.phone)}
                              className="shrink-0 inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2 py-1 text-[10.5px] font-semibold text-[#166534] hover:bg-emerald-50"
                            >
                              <Smartphone className="h-3 w-3" /> Chat
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
