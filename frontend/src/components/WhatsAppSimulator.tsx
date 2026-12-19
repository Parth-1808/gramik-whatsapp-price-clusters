import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BadgeCheck,
  Bell,
  CheckCheck,
  Clock,
  Package,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  UserPlus,
  X,
} from "lucide-react";
import { api, formatInr, formatTimeIst } from "../lib/api";
import { parseErrorMessage } from "../lib/format";
import type { MessageItem, ProductPriceItem, RetailerItem, SimulatorSendResponse } from "../types";

interface WhatsAppSimulatorProps {
  retailers: RetailerItem[];
  selectedPhone: string;
  onSelectPhone: (phone: string) => void;
  messages: MessageItem[];
  messagesLoading: boolean;
  messagesError: string | null;
  onRetryMessages: () => void;
  onOptimisticSend: (retailerPhone: string, tempMsg: MessageItem) => void;
  onSendCommitted: (retailerPhone: string, tempId: number, res: SimulatorSendResponse) => void;
  onSendFailed: (retailerPhone: string, tempId: number) => void;
  alertedRetailerIds: Set<number>;
  isMetaMode?: boolean;
}

interface QuickReply {
  label: string;
  value: string;
  highlight?: boolean;
}

function getContextualReplies(messages: MessageItem[]): QuickReply[] {
  const lastBot = [...messages].reverse().find((m) => m.direction !== "inbound");
  const text = (lastBot?.body ?? "").toLowerCase();

  if (text.includes("language chunein") || text.includes("choose language")) {
    return [
      { label: "1 · Hindi", value: "1", highlight: true },
      { label: "2 · English", value: "2", highlight: true },
    ];
  }
  if (text.includes("kitne bag") || text.includes("how many bag")) {
    return [
      { label: "10", value: "10", highlight: true },
      { label: "20", value: "20", highlight: true },
      { label: "50", value: "50", highlight: true },
      { label: "cancel", value: "cancel" },
    ];
  }
  if (text.includes("cart:") || (text.includes("confirm") && text.includes("cancel"))) {
    return [
      { label: "1 · Confirm", value: "1", highlight: true },
      { label: "2 · Edit", value: "2" },
      { label: "3 · Cancel", value: "3" },
    ];
  }
  if (lastBot?.direction === "outbound_alert" || (text.includes("rate update") && text.includes("2. agent"))) {
    return [
      { label: "1 · Order", value: "1", highlight: true },
      { label: "2 · Agent", value: "2", highlight: true },
      { label: "DAP rate", value: "DAP ka rate" },
    ];
  }
  if (text.includes("1. order") && text.includes("3. agent")) {
    return [
      { label: "1 · Order", value: "1", highlight: true },
      { label: "2 · More products", value: "2" },
      { label: "3 · Agent", value: "3", highlight: true },
      { label: "status", value: "status" },
    ];
  }

  return [
    { label: "Namaste", value: "Namaste" },
    { label: "DAP ka rate", value: "DAP ka rate", highlight: true },
    { label: "Urea rate", value: "Urea ka rate" },
    { label: "Agent", value: "Agent se baat" },
    { label: "status", value: "status" },
  ];
}

export function WhatsAppSimulator({
  retailers,
  selectedPhone,
  onSelectPhone,
  messages,
  messagesLoading,
  messagesError,
  onRetryMessages,
  onOptimisticSend,
  onSendCommitted,
  onSendFailed,
  alertedRetailerIds,
  isMetaMode = false,
}: WhatsAppSimulatorProps) {
  const [search, setSearch] = useState("");
  const [onlyAlerted, setOnlyAlerted] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [newPhoneMode, setNewPhoneMode] = useState(false);
  const [customPhone, setCustomPhone] = useState("+919899001234");
  const [showSkuPicker, setShowSkuPicker] = useState(false);
  const [skuSearch, setSkuSearch] = useState("");
  const [skuCategory, setSkuCategory] = useState("ALL");
  const [catalogPrices, setCatalogPrices] = useState<ProductPriceItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevLenRef = useRef(0);

  const activeRetailer = retailers.find((r) => r.phone === selectedPhone) ?? null;

  useEffect(() => {
    if (!showSkuPicker) return;
    let active = true;
    setCatalogLoading(true);
    void api
      .getCurrentPrices(activeRetailer?.district || undefined)
      .then((rows) => {
        if (active) setCatalogPrices(rows);
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showSkuPicker, activeRetailer?.district]);

  const skuCategories = useMemo(
    () => ["ALL", ...Array.from(new Set(catalogPrices.map((p) => p.category)))],
    [catalogPrices]
  );

  const visibleSkus = useMemo(() => {
    const q = skuSearch.trim().toLowerCase();
    // Deduplicate by sku_id (if retailer has no district yet, show unique SKUs)
    const seen = new Set<number>();
    return catalogPrices.filter((p) => {
      if (seen.has(p.sku_id)) return false;
      if (skuCategory !== "ALL" && p.category !== skuCategory) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.brand.toLowerCase().includes(q) && !p.category.toLowerCase().includes(q)) {
        return false;
      }
      seen.add(p.sku_id);
      return true;
    });
  }, [catalogPrices, skuCategory, skuSearch]);

  useEffect(() => {
    // Exit "New Shop" mode automatically if parent jumps to an existing retailer (e.g. from Alert Log)
    if (activeRetailer && newPhoneMode) {
      setNewPhoneMode(false);
    }
  }, [activeRetailer?.id, newPhoneMode]);

  useEffect(() => {
    if (alertedRetailerIds.size === 0 && onlyAlerted) {
      setOnlyAlerted(false);
    }
  }, [alertedRetailerIds.size, onlyAlerted]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (messages.length !== prevLenRef.current || sending) {
      prevLenRef.current = messages.length;
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, sending, selectedPhone]);

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    const tempId = -Date.now();
    const phone = selectedPhone;

    const optimistic: MessageItem = {
      id: tempId,
      conversation_id: 0,
      retailer_id: activeRetailer?.id ?? 0,
      agent_id: null,
      state: "OPTIMISTIC",
      direction: "inbound",
      msg_type: "text",
      body: trimmed,
      wa_message_id: `temp.${tempId}`,
      metadata_json: {},
      timestamp: new Date().toISOString(),
      pending: true,
    };

    setInput("");
    setErrorMsg(null);
    setSending(true);
    onOptimisticSend(phone, optimistic);

    try {
      const res = await api.sendSimulatorWhatsApp({
        phone,
        body: trimmed,
        profile_name: activeRetailer?.owner_name || "New Retailer",
      });
      onSendCommitted(phone, tempId, res);
    } catch (err) {
      onSendFailed(phone, tempId);
      setInput(trimmed);
      setErrorMsg(parseErrorMessage(err, "Message failed to reach webhook."));
    } finally {
      setSending(false);
    }
  };

  const filteredRetailers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = onlyAlerted ? retailers.filter((r) => alertedRetailerIds.has(r.id)) : retailers;
    const list = !q
      ? base
      : base.filter(
          (r) =>
            r.shop_name.toLowerCase().includes(q) ||
            r.district.toLowerCase().includes(q) ||
            r.phone.includes(q) ||
            r.owner_name.toLowerCase().includes(q)
        );
    return list.slice(0, 60);
  }, [retailers, search, onlyAlerted, alertedRetailerIds]);

  const quickReplies = useMemo(() => getContextualReplies(messages), [messages]);

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
      {/* Retailer Picker */}
      <div className="border-b border-slate-200 bg-slate-50/90 px-3 py-2.5 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-semibold text-slate-800 truncate">
              {isMetaMode ? "WhatsApp Live" : "Retailer Phone"}
            </span>
            {alertedRetailerIds.size > 0 && !isMetaMode && (
              <button
                type="button"
                onClick={() => {
                  const next = !onlyAlerted;
                  setOnlyAlerted(next);
                  if (next) {
                    const firstAlerted = retailers.find((r) => alertedRetailerIds.has(r.id));
                    if (firstAlerted) onSelectPhone(firstAlerted.phone);
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                  onlyAlerted
                    ? "border-amber-400 bg-amber-100 text-amber-900"
                    : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                }`}
              >
                <Bell className="h-2.5 w-2.5" />
                {alertedRetailerIds.size} alerted
              </button>
            )}
          </div>
          {!isMetaMode && (
            <button
              type="button"
              onClick={() => {
                const next = !newPhoneMode;
                setNewPhoneMode(next);
                setOnlyAlerted(false);
                setErrorMsg(null);
                if (next) {
                  const fresh = `+9198${String(Math.floor(10000000 + Math.random() * 89999999))}`;
                  setCustomPhone(fresh);
                  onSelectPhone(fresh);
                } else if (retailers[0]) {
                  onSelectPhone(retailers[0].phone);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-[#166534] hover:bg-emerald-100 transition shrink-0"
            >
              <UserPlus className="h-3 w-3" />
              {newPhoneMode ? "Existing" : "New Shop"}
            </button>
          )}
        </div>

        {newPhoneMode ? (
          <div className="space-y-1.5">
            <input
              value={customPhone}
              onChange={(e) => {
                setCustomPhone(e.target.value);
                onSelectPhone(e.target.value);
              }}
              placeholder="+9198..."
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-[#166534] focus:outline-none"
            />
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
              Onboarding: send <strong>Namaste</strong> → language → shop name → 6-digit UP PIN.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <div className="relative w-[108px] shrink-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search…"
                aria-label="Filter retailers"
                className="w-full rounded-lg border border-slate-200 bg-white pl-7 pr-5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#166534] focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <select
              value={selectedPhone}
              onChange={(e) => onSelectPhone(e.target.value)}
              aria-label="Select retailer"
              className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-800 focus:border-[#166534] focus:outline-none"
            >
              {filteredRetailers.map((r) => (
                <option key={r.id} value={r.phone}>
                  {alertedRetailerIds.has(r.id) ? "● " : ""}
                  {r.shop_name || r.phone} · {r.district || "UP"}
                </option>
              ))}
              {!activeRetailer && selectedPhone && (
                <option value={selectedPhone}>{selectedPhone} (New)</option>
              )}
            </select>
          </div>
        )}
      </div>

      {/* WhatsApp Header */}
      <div className="flex items-center justify-between gap-2 bg-[#075E54] px-3.5 py-2.5 text-white shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-xs font-bold">
            G
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <span className="truncate text-sm font-semibold">Gramik Trade</span>
              <BadgeCheck className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            </div>
            <p className="truncate text-[11px] text-emerald-100/90">
              {activeRetailer
                ? `${activeRetailer.shop_name || activeRetailer.phone} · ${activeRetailer.district || "New"}`
                : selectedPhone}
            </p>
          </div>
        </div>
        {sending && (
          <span className="text-[10.5px] font-medium text-emerald-200 shrink-0">typing…</span>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="wa-wallpaper thin-scroll flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2">
        {messagesError ? (
          <div className="mx-auto mt-8 max-w-[260px] rounded-xl bg-white p-4 text-center border border-rose-200 shadow-sm space-y-2">
            <AlertCircle className="h-5 w-5 text-rose-500 mx-auto" />
            <p className="text-xs text-slate-700">{messagesError}</p>
            <button
              type="button"
              onClick={onRetryMessages}
              className="inline-flex items-center gap-1 rounded-lg bg-[#166534] px-3 py-1 text-[11px] font-semibold text-white"
            >
              <RefreshCw className="h-3 w-3" /> Retry
            </button>
          </div>
        ) : messagesLoading && messages.length === 0 ? (
          <div className="space-y-2 pt-2">
            <div className="h-12 w-3/4 rounded-2xl bg-white/70 animate-pulse" />
            <div className="h-10 w-1/2 ml-auto rounded-2xl bg-[#D9FDD3]/70 animate-pulse" />
            <div className="h-14 w-4/5 rounded-2xl bg-white/70 animate-pulse" />
          </div>
        ) : messages.length === 0 ? (
          <div className="mx-auto mt-10 max-w-[260px] rounded-xl bg-white/95 p-4 text-center shadow-sm border border-black/5">
            <p className="text-xs font-semibold text-slate-800">Fresh chat thread</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Tap <strong className="text-[#166534]">DAP ka rate</strong> or{" "}
              <strong className="text-[#166534]">Namaste</strong> below, or trigger a{" "}
              <strong>Simulate Spike</strong> to receive a live cluster price alert.
            </p>
          </div>
        ) : (
          messages.map((m) => {
            const isInbound = m.direction === "inbound";
            const isAlert = m.direction === "outbound_alert";
            const isAgent = m.direction === "outbound_agent";
            return (
              <div key={m.id} className={`flex ${isInbound ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[86%] rounded-2xl px-3 py-2 text-[12.5px] leading-relaxed shadow-[0_1px_1px_rgba(15,23,42,0.08)] transition-opacity ${
                    m.pending ? "opacity-75" : ""
                  } ${
                    isInbound
                      ? "bg-[#D9FDD3] text-slate-900 rounded-tr-sm"
                      : isAlert
                      ? "bg-amber-50 border border-amber-200 text-slate-900 rounded-tl-sm"
                      : isAgent
                      ? "bg-sky-50 border border-sky-200 text-slate-900 rounded-tl-sm"
                      : "bg-white text-slate-900 rounded-tl-sm"
                  }`}
                >
                  {isAlert && (
                    <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">
                      Cluster Price Alert
                    </p>
                  )}
                  {isAgent && (
                    <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800">
                      Human Agent
                    </p>
                  )}
                  {m.metadata_json?.source === "sarvam_ai" && (
                    <p className="mb-0.5 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-[#166534]">
                      <Sparkles className="h-2.5 w-2.5" /> Gramik AI
                    </p>
                  )}
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                    <span>{formatTimeIst(m.timestamp)}</span>
                    {isInbound &&
                      (m.pending ? (
                        <Clock className="h-3 w-3 text-slate-400" />
                      ) : (
                        <CheckCheck className="h-3 w-3 text-sky-500" />
                      ))}
                  </div>
                </div>
              </div>
            );
          })
        )}

        {sending && (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-tl-sm bg-white px-3.5 py-2.5 shadow-sm flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:-0.2s]" />
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:-0.1s]" />
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400 animate-bounce" />
            </div>
          </div>
        )}
      </div>

      {/* Error */}
      {errorMsg && (
        <div className="flex items-center justify-between gap-2 border-t border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 shrink-0">
          <span className="truncate flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-rose-500 hover:text-rose-800">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Interactive SKU Selector Sheet */}
      {showSkuPicker && !isMetaMode && (
        <div className="border-t border-emerald-200 bg-white max-h-[270px] flex flex-col shrink-0 shadow-[0_-4px_12px_rgba(15,23,42,0.06)]">
          <div className="px-3 py-2 bg-emerald-50/70 border-b border-emerald-100 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#166534]">
              <Package className="h-3.5 w-3.5" />
              Select SKU ({activeRetailer?.district || "Live UP Rates"})
            </span>
            <button
              type="button"
              onClick={() => setShowSkuPicker(false)}
              className="rounded p-0.5 text-slate-500 hover:bg-white"
              aria-label="Close SKU selector"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="px-2.5 py-2 border-b border-slate-100 space-y-1.5">
            <input
              value={skuSearch}
              onChange={(e) => setSkuSearch(e.target.value)}
              placeholder="Search DAP, Urea, Maize, Zinc…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] focus:border-[#166534] focus:bg-white focus:outline-none"
            />
            <div className="flex gap-1 overflow-x-auto pb-0.5">
              {skuCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSkuCategory(cat)}
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap transition ${
                    skuCategory === cat ? "bg-[#166534] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {cat === "ALL" ? "All" : cat}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto thin-scroll divide-y divide-slate-100">
            {catalogLoading ? (
              <p className="p-4 text-center text-[11px] text-slate-500">Loading live SKU prices…</p>
            ) : visibleSkus.length === 0 ? (
              <p className="p-4 text-center text-[11px] text-slate-500">No SKUs match your search.</p>
            ) : (
              visibleSkus.map((sku) => (
                <div key={sku.sku_id} className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-slate-50">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      setShowSkuPicker(false);
                      void sendMessage(`${sku.name} ka rate`);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate font-semibold text-slate-800">{sku.name}</p>
                    <p className="text-[10px] text-slate-500">
                      {sku.brand} · <strong className="text-[#166534]">{formatInr(sku.price)}</strong>
                    </p>
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      setShowSkuPicker(false);
                      void sendMessage(`${sku.name} ka 10 bag buy karo`);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-bold text-[#166534] hover:bg-emerald-100"
                  >
                    <ShoppingBag className="h-2.5 w-2.5" />
                    Buy 10
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Quick Replies + Composer */}
      {isMetaMode ? (
        <div className="border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-center text-[11px] text-slate-600 shrink-0">
          Live Meta mode enabled. Replies route directly via WhatsApp Cloud API.
        </div>
      ) : (
        <div className="border-t border-slate-200 bg-[#F0F2F5] px-2.5 py-2 space-y-2 shrink-0">
          <div className="flex flex-wrap gap-1.5">
            {quickReplies.map((qr) => (
              <button
                key={qr.label}
                type="button"
                disabled={sending}
                onClick={() => void sendMessage(qr.value)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                  qr.highlight
                    ? "border-emerald-300 bg-white text-[#166534] hover:bg-emerald-50"
                    : "border-slate-200 bg-white/90 text-slate-700 hover:bg-white"
                }`}
              >
                {qr.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage(input);
            }}
            className="flex items-center gap-1.5"
          >
            <button
              type="button"
              onClick={() => setShowSkuPicker((v) => !v)}
              title="Browse all 28 SKUs with live prices"
              aria-label="Open SKU selector"
              className={`flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold transition ${
                showSkuPicker
                  ? "border-[#166534] bg-[#166534] text-white"
                  : "border-emerald-300 bg-white text-[#166534] hover:bg-emerald-50"
              }`}
            >
              <Package className="h-3.5 w-3.5" />
              SKUs
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask AI (e.g. best DAP, 20 bag buy)…"
              className="flex-1 min-w-0 rounded-full border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#166534] focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              aria-label="Send WhatsApp message"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#166534] text-white hover:bg-[#14532D] transition disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
