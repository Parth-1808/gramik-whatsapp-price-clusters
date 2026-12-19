import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, BadgeCheck, CheckCheck, Search, Send, UserPlus, X } from "lucide-react";
import { api, formatTimeIst } from "../lib/api";
import { parseErrorMessage } from "../lib/format";
import type { MessageItem, RetailerItem } from "../types";

interface WhatsAppSimulatorProps {
  retailers: RetailerItem[];
  selectedPhone: string;
  onSelectPhone: (phone: string) => void;
  refreshSignal: number;
  onAfterMessage: () => void;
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
  refreshSignal,
  onAfterMessage,
  isMetaMode = false,
}: WhatsAppSimulatorProps) {
  const [search, setSearch] = useState("");
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [newPhoneMode, setNewPhoneMode] = useState(false);
  const [customPhone, setCustomPhone] = useState("+919899001234");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef(0);

  const activeRetailer = retailers.find((r) => r.phone === selectedPhone) ?? null;

  const loadMessages = async () => {
    if (!activeRetailer) {
      setMessages([]);
      return;
    }
    try {
      setMessages(await api.getRetailerMessages(activeRetailer.id));
    } catch {
      // Keep current thread visible on transient network errors.
    }
  };

  useEffect(() => {
    void loadMessages();
  }, [activeRetailer?.id, refreshSignal]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (messages.length !== prevCountRef.current) {
      prevCountRef.current = messages.length;
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, activeRetailer?.id]);

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setErrorMsg(null);
    try {
      await api.sendSimulatorWhatsApp({
        phone: selectedPhone,
        body: trimmed,
        profile_name: activeRetailer?.owner_name || "New Retailer",
      });
      setInput("");
      await onAfterMessage();
      await loadMessages();
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Could not send message."));
    } finally {
      setSending(false);
    }
  };

  const filteredRetailers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = !q
      ? retailers
      : retailers.filter(
          (r) =>
            r.shop_name.toLowerCase().includes(q) ||
            r.district.toLowerCase().includes(q) ||
            r.phone.includes(q) ||
            r.owner_name.toLowerCase().includes(q)
        );
    return list.slice(0, 40);
  }, [retailers, search]);

  const quickReplies = useMemo(() => getContextualReplies(messages), [messages]);

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
      {/* Retailer Picker */}
      <div className="border-b border-slate-200 bg-slate-50/90 px-3 py-2.5 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-800">
            {isMetaMode ? "WhatsApp Thread" : "Retailer Simulator"}
          </span>
          {!isMetaMode && (
            <button
              type="button"
              onClick={() => {
                const next = !newPhoneMode;
                setNewPhoneMode(next);
                setErrorMsg(null);
                if (next) {
                  const fresh = `+9198${String(Math.floor(10000000 + Math.random() * 89999999))}`;
                  setCustomPhone(fresh);
                  onSelectPhone(fresh);
                } else if (retailers[0]) {
                  onSelectPhone(retailers[0].phone);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-[#166534] hover:bg-emerald-100 transition"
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
              Send <strong>Namaste</strong> → language → shop name → 6-digit UP PIN.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <div className="relative w-[112px] shrink-0">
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
      <div className="flex items-center gap-2.5 bg-[#075E54] px-3.5 py-2.5 text-white shrink-0">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-xs font-bold">
          G
        </div>
        <div className="min-w-0 flex-1">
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

      {/* Messages */}
      <div ref={scrollRef} className="wa-wallpaper thin-scroll flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2">
        {messages.length === 0 ? (
          <div className="mx-auto mt-10 max-w-[260px] rounded-xl bg-white/95 p-4 text-center shadow-sm border border-black/5">
            <p className="text-xs font-semibold text-slate-800">No messages yet</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Start with <strong className="text-[#166534]">Namaste</strong> or ask{" "}
              <strong className="text-[#166534]">DAP ka rate</strong>.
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
                  className={`max-w-[86%] rounded-2xl px-3 py-2 text-[12.5px] leading-relaxed shadow-[0_1px_1px_rgba(15,23,42,0.08)] ${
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
                      Price Alert
                    </p>
                  )}
                  {isAgent && (
                    <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800">
                      Human Agent
                    </p>
                  )}
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                    <span>{formatTimeIst(m.timestamp)}</span>
                    {isInbound && <CheckCheck className="h-3 w-3 text-sky-500" />}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Error */}
      {errorMsg && (
        <div className="flex items-center gap-1.5 border-t border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 shrink-0">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{errorMsg}</span>
        </div>
      )}

      {/* Quick Replies + Composer */}
      {isMetaMode ? (
        <div className="border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-center text-[11px] text-slate-600 shrink-0">
          Live Meta mode enabled. Messages arrive via real WhatsApp.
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
            className="flex items-center gap-2"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type message (e.g. DAP ka rate)…"
              className="flex-1 min-w-0 rounded-full border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#166534] focus:outline-none"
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
