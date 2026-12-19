import { useEffect, useMemo, useState } from "react";
import { Activity, Bell, ChevronDown, ChevronUp, Info, Layers, Search, Upload } from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";
import { api, formatInr, formatTimeIst } from "../lib/api";
import { formatDateTimeIst, humanizeGroup, humanizeSource, parseErrorMessage } from "../lib/format";
import type { AlertLogItem, ClusterChangeItem, ClusterItem, PriceRunItem } from "../types";

interface ClustersOpsProps {
  refreshSignal: number;
  onDataMutated: () => void;
  initialTab?: "clusters" | "feed" | "alerts";
}

type OpsTab = "clusters" | "feed" | "alerts";

const CHANGE_BADGES: Record<string, { label: string; cls: string }> = {
  member_moved: { label: "Moved", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  range_changed: { label: "Range Shift", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  created: { label: "Created", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  removed: { label: "Removed", cls: "bg-rose-50 text-rose-800 border-rose-200" },
};

export function ClustersOps({ refreshSignal, onDataMutated, initialTab = "clusters" }: ClustersOpsProps) {
  const [clusters, setClusters] = useState<ClusterItem[]>([]);
  const [changes, setChanges] = useState<ClusterChangeItem[]>([]);
  const [runs, setRuns] = useState<PriceRunItem[]>([]);
  const [alerts, setAlerts] = useState<AlertLogItem[]>([]);
  const [activeTab, setActiveTab] = useState<OpsTab>(initialTab);
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [showMethod, setShowMethod] = useState(false);
  const [csvInput, setCsvInput] = useState(
    "sku_code,district,price\nFERT-DAP-IFFCO-50,Sitapur,1435\nFERT-UREA-IFFCO-45,Lucknow,285"
  );
  const [csvFeedback, setCsvFeedback] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const loadAll = async () => {
    try {
      const [c, ch, r, al] = await Promise.all([
        api.getClusters(),
        api.getClusterChanges(50),
        api.getRuns(24),
        api.getAlerts(60),
      ]);
      setClusters(c);
      setChanges(ch);
      setRuns(r);
      setAlerts(al);
    } catch {
      // Ignore transient poll errors.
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
        msg: `Run #${res.run_id}: ${res.rows_in} rows ingested, ${res.rows_changed} changed. Clusters updated.`,
      });
      await loadAll();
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

  return (
    <div className="space-y-4 pb-8">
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
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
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
              SKU-locations are grouped by comparable product &amp; pack size (e.g., DAP 50kg, Urea 45kg) so unrelated inputs never mix in one band.
            </p>
          </div>
          <div>
            <p className="font-bold text-[#166534]">2. Complete-Linkage Clustering</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              Agglomerative clustering combines price level (70%) and recent movement (30%) with a 3.5% max spread so district spikes split into their own cluster automatically.
            </p>
          </div>
          <div>
            <p className="font-bold text-[#166534]">3. Stable IDs &amp; Change Log</p>
            <p className="mt-1 text-slate-600 leading-relaxed">
              Hungarian assignment matches new and previous clusters by overlap and price similarity so agent ownership stays stable, and every change is logged.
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
              {visibleClusters.map((c) => (
                <div key={c.id} className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-2.5">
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
                      <span>Min <strong>{formatInr(c.min_price)}</strong></span>
                      <span>Avg <strong className="text-[#166534]">{formatInr(c.avg_price)}</strong></span>
                      <span>Max <strong>{formatInr(c.max_price)}</strong></span>
                    </div>
                    {c.sparkline.length >= 2 && (
                      <div className="h-8 w-20 shrink-0">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={c.sparkline.map((v, idx) => ({ idx, v }))}>
                            <YAxis domain={["dataMin", "dataMax"]} hide />
                            <Tooltip
                              formatter={(v: number) => [formatInr(v), "Avg"]}
                              labelFormatter={() => ""}
                              contentStyle={{ fontSize: "10px", borderRadius: "6px" }}
                            />
                            <Line type="monotone" dataKey="v" stroke="#166534" strokeWidth={1.75} dot={false} isAnimationActive={false} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>

                  <div className="border-t border-slate-100 pt-2 space-y-1">
                    {c.members.slice(0, 4).map((m) => (
                      <div key={`${m.sku_id}-${m.location_id}`} className="flex items-center justify-between text-[11px] text-slate-600">
                        <span className="truncate">{m.sku_name} ({m.district})</span>
                        <span className="font-semibold text-slate-800 tabular-nums shrink-0 ml-2">{formatInr(m.price)}</span>
                      </div>
                    ))}
                    {c.members.length > 4 && (
                      <p className="text-[10.5px] text-slate-400">+{c.members.length - 4} more SKU-locations</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Cluster Change Log */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm h-fit">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Cluster Change Log</h3>
            </div>
            <div className="divide-y divide-slate-100 max-h-[620px] thin-scroll overflow-y-auto">
              {changes.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">No changes recorded yet.</p>
              ) : (
                changes.map((ch) => {
                  const badge = CHANGE_BADGES[ch.change_type] ?? { label: ch.change_type, cls: "bg-slate-100 text-slate-700 border-slate-200" };
                  const details = ch.details ?? {};
                  return (
                    <div key={ch.id} className="px-4 py-2.5 text-[11.5px] space-y-1">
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
                          ? `${String(details.sku_name ?? "")} (${String(details.district ?? "")}) moved to #${String(details.to_cluster_id ?? "")}`
                          : String(details.label ?? humanizeGroup(String(details.comparable_group ?? "")))}
                      </p>
                      {ch.change_type === "range_changed" && details.old_avg !== undefined && details.new_avg !== undefined && (
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          Avg: {formatInr(Number(details.old_avg))} → {formatInr(Number(details.new_avg))}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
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
                    <th className="px-4 py-2 font-semibold">Time</th>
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
              Ingest CSV &amp; Re-cluster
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

      {/* TAB 3: Alert Log */}
      {activeTab === "alerts" && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Dispatched Price Alerts (No Spam)</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2 font-semibold">Run</th>
                  <th className="px-4 py-2 font-semibold">Retailer</th>
                  <th className="px-4 py-2 font-semibold">Cluster</th>
                  <th className="px-4 py-2 font-semibold">Move</th>
                  <th className="px-4 py-2 font-semibold">Sent At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {alerts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      No price alerts yet. Click <strong>Simulate Spike</strong> in the header to trigger cluster alerts.
                    </td>
                  </tr>
                ) : (
                  alerts.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2 tabular-nums font-medium text-slate-700">#{a.run_id}</td>
                      <td className="px-4 py-2">
                        <p className="font-semibold text-slate-900">{a.shop_name}</p>
                        <p className="text-[10.5px] text-slate-500">{a.district}</p>
                      </td>
                      <td className="px-4 py-2 text-slate-700 max-w-[260px] truncate">{a.cluster_label}</td>
                      <td className="px-4 py-2 tabular-nums">
                        <span className={a.delta_pct >= 0 ? "text-rose-700 font-semibold" : "text-emerald-700 font-semibold"}>
                          {formatInr(a.old_avg_price)} → {formatInr(a.new_avg_price)} ({a.delta_pct >= 0 ? "+" : ""}
                          {a.delta_pct.toFixed(1)}%)
                        </span>
                      </td>
                      <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{formatDateTimeIst(a.sent_at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
