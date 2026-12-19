import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BadgeCheck,
  Bot,
  CheckCheck,
  Code2,
  Headphones,
  Mic,
  QrCode,
  RefreshCw,
  Search,
  Send,
  UserPlus,
  X,
  Zap,
} from "lucide-react";
import { api, formatInr, formatTimeIst } from "../lib/api";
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

const VOICE_PRESETS = [
  { label: "20 bag DAP bhejo", transcript: "20 bag DAP bhejo" },
  { label: "Urea ka rate batao", transcript: "Urea ka rate batao" },
  { label: "Agent se baat karao", transcript: "Agent se baat karao" },
];

function getContextualReplies(messages: MessageItem[]): QuickReply[] {
  const lastBot = [...messages].reverse().find((m) => m.direction !== "inbound");
  const text = (lastBot?.body ?? "").toLowerCase();

  if (text.includes("language chunein") || text.includes("choose language")) {
    return [
      { label: "1 · Hindi", value: "1", highlight: true },
      { label: "2 · English", value: "2", highlight: true },
    ];
  }
  if (text.includes("kitne bag") || text.includes("how many bag") || text.includes("quantity")) {
    return [
      { label: "10 bags", value: "10", highlight: true },
      { label: "20 bags", value: "20", highlight: true },
      { label: "50 bags", value: "50", highlight: true },
      { label: "status", value: "status" },
    ];
  }
  if (text.includes("cart:") || (text.includes("confirm") && text.includes("cancel"))) {
    return [
      { label: "1 · Confirm", value: "1", highlight: true },
      { label: "2 · Edit qty", value: "2" },
      { label: "3 · Cancel", value: "3" },
    ];
  }
  if (text.includes("utr") || text.includes("cod")) {
    return [
      { label: "COD", value: "cod", highlight: true },
      { label: "status", value: "status" },
      { label: "Agent", value: "agent" },
    ];
  }
  if (lastBot?.direction === "outbound_alert" || (text.includes("rate update") && text.includes("2. agent"))) {
    return [
      { label: "1 · Order", value: "1", highlight: true },
      { label: "2 · Talk to Agent", value: "2", highlight: true },
      { label: "DAP rate", value: "DAP ka rate" },
      { label: "status", value: "status" },
    ];
  }
  if (text.includes("1. order") && text.includes("3. agent")) {
    return [
      { label: "1 · Order", value: "1", highlight: true },
      { label: "2 · More products", value: "2" },
      { label: "3 · Talk to Agent", value: "3", highlight: true },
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
  const [showInspector, setShowInspector] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef<number>(0);

  const activeRetailer = retailers.find((r) => r.phone === selectedPhone) ?? null;

  const loadMessages = async () => {
    if (!activeRetailer) {
      setMessages([]);
      return;
    }
    try {
      const data = await api.getRetailerMessages(activeRetailer.id);
      setMessages(data);
    } catch {
      // keep existing messages on transient poll error
    }
  };

  useEffect(() => {
    void loadMessages();
  }, [activeRetailer?.id, refreshSignal]);

  // Scroll only the internal chat container so Split Demo never jumps the page
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const grew = messages.length !== prevCountRef.current;
    prevCountRef.current = messages.length;
    if (grew) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, activeRetailer?.id]);

  const sendMessage = async (text: string, msgType: "text" | "audio" = "text", transcriptHint?: string) => {
    const trimmed = text.trim();
    if (!trimmed && !transcriptHint) return;
    setSending(true);
    setErrorMsg(null);
    try {
      await api.sendSimulatorWhatsApp({
        phone: selectedPhone,
        body: trimmed,
        msg_type: msgType,
        audio_transcript_hint: transcriptHint,
        profile_name: activeRetailer?.owner_name || "New Retailer",
      });
      if (msgType === "text") setInput("");
      await onAfterMessage();
      await loadMessages();
    } catch (err) {
      setErrorMsg(parseErrorMessage(err, "Could not deliver message to webhook."));
    } finally {
      setSending(false);
    }
  };

  const generateDemoUtr = () => {
    const suffix = String(Date.now()).slice(-8);
    return `4356${suffix}`;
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
  const lastMsg = messages[messages.length - 1] ?? null;

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-sm">
      {/* Compact Simulator Control Bar */}
      <div className="border-b border-slate-200 bg-slate-50/90 px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
            <span className="text-xs font-semibold text-slate-800 truncate">
              {isMetaMode ? "Live Meta WhatsApp" : "Retailer Phone"}
            </span>
            {!isMetaMode && (
              <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 shrink-0">
                Simulator
              </span>
            )}
          </div>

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
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition shrink-0 ${
                newPhoneMode
                  ? "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                  : "border-emerald-200 bg-emerald-50 text-[#166534] hover:bg-emerald-100"
              }`}
            >
              <UserPlus className="h-3 w-3" />
              {newPhoneMode ? "Pick Existing" : "New Shop"}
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
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
            />
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-2 py-1">
              Onboarding test: send <strong>Namaste</strong> → pick language → shop name → 6-digit UP PIN.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <div className="relative w-[130px] shrink-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search…"
                aria-label="Filter retailers"
                className="w-full rounded-lg border border-slate-200 bg-white pl-7 pr-6 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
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
              className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-800 focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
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

      {/* Authentic WhatsApp Business Header */}
      <div className="flex items-center justify-between gap-2 bg-[#075E54] px-3.5 py-2.5 text-white shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 ring-1 ring-white/25 font-bold text-xs">
            G
          </div>
          <div className="min-w-0 leading-tight">
            <div className="flex items-center gap-1">
              <span className="text-[13px] font-semibold truncate">Gramik Mandi Bot</span>
              <BadgeCheck className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            </div>
            <p className="text-[11px] text-emerald-100/90 truncate">
              {activeRetailer
                ? `${activeRetailer.shop_name || "New Shop"} · ${activeRetailer.district || "Pending"} · ${activeRetailer.language.toUpperCase()}`
                : `${selectedPhone} · New retailer`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            title="Toggle webhook & message metadata inspector"
            className={`rounded-lg p-1.5 transition ${
              showInspector ? "bg-white/25 text-white" : "text-emerald-100 hover:bg-white/10"
            }`}
          >
            <Code2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void loadMessages()}
            title="Refresh messages"
            className="rounded-lg p-1.5 text-emerald-100 hover:bg-white/10 transition"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Optional Technical Inspector Strip (progressive disclosure) */}
      {showInspector && (
        <div className="border-b border-slate-200 bg-slate-900 text-slate-200 px-3 py-2 text-[11px] font-mono space-y-1 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-emerald-400 font-semibold">POST /webhook/whatsapp</span>
            <span className="text-slate-400">
              State: <span className="text-amber-300">{lastMsg?.state ?? "IDLE"}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
            <span>
              Retailer: <strong className="text-slate-200">{activeRetailer ? `#${activeRetailer.id}` : "new"}</strong>
            </span>
            <span>
              Phone: <strong className="text-slate-200">{selectedPhone}</strong>
            </span>
            <span>
              PIN: <strong className="text-slate-200">{activeRetailer?.pin_code || "—"}</strong>
            </span>
            <span>
              Msgs: <strong className="text-slate-200">{messages.length}</strong>
            </span>
          </div>
        </div>
      )}

      {/* Authentic WhatsApp Light Message Canvas */}
      <div
        ref={scrollContainerRef}
        className="wa-wallpaper thin-scroll flex-1 overflow-y-auto px-3 py-3 space-y-2 min-h-0"
      >
        {messages.length === 0 ? (
          <div className="mx-auto mt-8 max-w-[260px] rounded-xl bg-white/95 border border-slate-200/80 p-4 text-center shadow-sm space-y-2.5">
            <p className="text-xs font-semibold text-slate-800">Start a WhatsApp chat</p>
            <p className="text-[11px] leading-relaxed text-slate-600">
              {newPhoneMode
                ? "Send Namaste to begin Hindi/English onboarding and auto-link UP dark-store clusters."
                : "Tap below to test rates, ordering, price locks, and human agent handover."}
            </p>
            {!isMetaMode && (
              <div className="flex justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void sendMessage("Namaste")}
                  className="rounded-lg bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#14532D] transition disabled:opacity-50"
                >
                  Namaste
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void sendMessage("DAP ka rate")}
                  className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#166534] hover:bg-emerald-100 transition disabled:opacity-50"
                >
                  DAP rate
                </button>
              </div>
            )}
          </div>
        ) : (
          messages.map((msg) => {
            const isInbound = msg.direction === "inbound";
            const isAlert = msg.direction === "outbound_alert";
            const isAgent = msg.direction === "outbound_agent";
            const qrSvg = typeof msg.metadata_json?.qr_svg === "string" ? msg.metadata_json.qr_svg : null;
            const amount = typeof msg.metadata_json?.amount === "number" ? msg.metadata_json.amount : null;
            const orderNum =
              typeof msg.metadata_json?.order_number === "string" ? msg.metadata_json.order_number : null;

            return (
              <div key={msg.id} className={`flex flex-col ${isInbound ? "items-end" : "items-start"}`}>
                <div
                  className={`max-w-[88%] rounded-xl px-3 py-2 text-[12.5px] leading-[1.45] shadow-[0_1px_1px_rgba(0,0,0,0.08)] ${
                    isInbound
                      ? "rounded-tr-sm bg-[#D9FDD3] text-[#111B21]"
                      : isAlert
                      ? "rounded-tl-sm border-l-[3px] border-l-amber-500 bg-[#FFFBEB] text-[#111B21] ring-1 ring-amber-200/70"
                      : isAgent
                      ? "rounded-tl-sm border-l-[3px] border-l-[#166534] bg-[#F0FDF4] text-[#111B21] ring-1 ring-emerald-200/80"
                      : "rounded-tl-sm bg-white text-[#111B21]"
                  }`}
                >
                  {!isInbound && (
                    <div className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide">
                      {isAlert ? (
                        <span className="inline-flex items-center gap-1 text-amber-700">
                          <Zap className="h-3 w-3" /> Auto Price Alert
                        </span>
                      ) : isAgent ? (
                        <span className="inline-flex items-center gap-1 text-[#166534]">
                          <Headphones className="h-3 w-3" /> Sales Agent
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <Bot className="h-3 w-3" /> Gramik Bot
                        </span>
                      )}
                    </div>
                  )}

                  {msg.msg_type === "audio" && (
                    <div className="mb-1 inline-flex items-center gap-1 rounded-full bg-emerald-700/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                      <Mic className="h-3 w-3" /> Voice note (STT)
                    </div>
                  )}

                  <p className="whitespace-pre-wrap break-words">{msg.body}</p>

                  {qrSvg && (
                    <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5 text-slate-900">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-1.5">
                        <span className="inline-flex items-center gap-1">
                          <QrCode className="h-3.5 w-3.5 text-[#166534]" /> Sandbox UPI QR
                        </span>
                        {amount !== null && (
                          <span className="font-mono text-[#166534] tabular-nums">{formatInr(amount)}</span>
                        )}
                      </div>
                      <img
                        src={qrSvg}
                        alt={`UPI QR ${orderNum ?? ""}`}
                        className="mx-auto h-32 w-32 rounded border border-slate-200"
                      />
                      <p className="mt-1.5 text-center text-[10px] text-slate-500">
                        Scan to pay{orderNum ? ` #${orderNum}` : ""}, then reply with 12-digit UTR.
                      </p>
                      {!isMetaMode && (
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => void sendMessage(generateDemoUtr())}
                          className="mt-2 w-full rounded-lg bg-[#166534] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#14532D] transition disabled:opacity-50"
                        >
                          Simulate Payment &amp; Send UTR
                        </button>
                      )}
                    </div>
                  )}

                  <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500 tabular-nums">
                    <span>{formatTimeIst(msg.timestamp)}</span>
                    {isInbound && <CheckCheck className="h-3.5 w-3.5 text-sky-500" />}
                  </div>
                </div>

                {showInspector && (
                  <p className="mt-0.5 px-1 font-mono text-[9.5px] text-slate-600">
                    {msg.msg_type} · {msg.state} · {msg.wa_message_id.slice(0, 18)}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Inline Error Bar */}
      {errorMsg && (
        <div className="flex items-center justify-between gap-2 border-t border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800 shrink-0">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
            <span className="truncate">{errorMsg}</span>
          </span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-500 hover:text-rose-800"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Composer Footer */}
      {isMetaMode ? (
        <div className="border-t border-slate-200 bg-[#F0F2F5] px-3.5 py-2.5 text-[11px] text-slate-600 shrink-0">
          Live Meta Cloud API active — retailers chat from WhatsApp on their phones; messages stream here live.
        </div>
      ) : (
        <div className="border-t border-slate-200 bg-[#F0F2F5] px-3 py-2 space-y-2 shrink-0">
          {/* Context-aware quick replies */}
          <div className="flex flex-wrap items-center gap-1">
            {quickReplies.map((qr) => (
              <button
                key={`${qr.label}-${qr.value}`}
                type="button"
                disabled={sending}
                title={`Send "${qr.value}"`}
                onClick={() => void sendMessage(qr.value)}
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                  qr.highlight
                    ? "border-emerald-300 bg-white text-[#166534] hover:bg-emerald-50"
                    : "border-slate-300/80 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50"
                }`}
              >
                {qr.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowVoice((v) => !v)}
              title="Test voice-note speech-to-text orders"
              className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition ${
                showVoice
                  ? "border-[#166534] bg-[#166534] text-white"
                  : "border-emerald-300/80 bg-emerald-50 text-[#166534] hover:bg-emerald-100"
              }`}
            >
              <Mic className="h-3 w-3" /> Voice
            </button>
          </div>

          {showVoice && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-white border border-slate-200 px-2 py-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mr-1">
                Voice-Note STT:
              </span>
              {VOICE_PRESETS.map((preset) => (
                <button
                  key={preset.transcript}
                  type="button"
                  disabled={sending}
                  onClick={() => void sendMessage(preset.transcript, "audio", preset.transcript)}
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-[#166534] hover:bg-emerald-100 transition disabled:opacity-50"
                >
                  <Mic className="h-2.5 w-2.5" /> “{preset.label}”
                </button>
              ))}
            </div>
          )}

          {/* Input Bar */}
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
              placeholder="Message in Hindi, Hinglish, or UTR…"
              className="flex-1 min-w-0 rounded-full border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:border-[#166534] focus:outline-none focus:ring-2 focus:ring-emerald-100"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              aria-label="Send message"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#166534] text-white shadow-sm hover:bg-[#14532D] transition disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
