import { useEffect, useRef, useState } from "react";
import { Mic, QrCode, RefreshCw, Send, Smartphone, Sparkles, UserPlus } from "lucide-react";
import { api, formatInr, formatTimeIst } from "../lib/api";
import type { MessageItem, RetailerItem } from "../types";

interface WhatsAppSimulatorProps {
  retailers: RetailerItem[];
  selectedPhone: string;
  onSelectPhone: (phone: string) => void;
  refreshSignal: number;
  onAfterMessage: () => void;
  isMetaMode?: boolean;
}

const QUICK_CHIPS = ["Namaste", "DAP ka rate", "1", "2", "3", "20", "status", "cod"];

const VOICE_PRESETS = [
  { label: "🎤 '20 bag DAP bhejo'", transcript: "20 bag DAP bhejo" },
  { label: "🎤 'Urea ka rate batao'", transcript: "Urea ka rate batao" },
  { label: "🎤 'Agent se baat karao'", transcript: "Agent se baat karao" },
];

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
  const [newPhoneMode, setNewPhoneMode] = useState(false);
  const [customPhone, setCustomPhone] = useState("+919899001234");
  const bottomRef = useRef<HTMLDivElement | null>(null);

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
      // keep existing messages on transient error
    }
  };

  useEffect(() => {
    void loadMessages();
  }, [activeRetailer?.id, refreshSignal]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const sendMessage = async (text: string, msgType: "text" | "audio" = "text", transcriptHint?: string) => {
    const trimmed = text.trim();
    if (!trimmed && !transcriptHint) return;
    setSending(true);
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
    } finally {
      setSending(false);
    }
  };

  const generateDemoUtr = () => {
    const suffix = String(Date.now()).slice(-8);
    return `4356${suffix}`;
  };

  const filteredRetailers = retailers
    .filter((r) => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        r.shop_name.toLowerCase().includes(q) ||
        r.district.toLowerCase().includes(q) ||
        r.phone.includes(q)
      );
    })
    .slice(0, 30);

  return (
    <div className="flex flex-col h-full rounded-2xl border border-slate-800 bg-slate-900/90 overflow-hidden shadow-xl">
      {/* Top Simulator Controls */}
      <div className="border-b border-slate-800 bg-slate-950/70 px-4 py-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-emerald-400" />
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              {isMetaMode ? "Live Meta WhatsApp Feed" : "Retailer WhatsApp Simulator"}
            </span>
          </div>
          {!isMetaMode && (
            <button
              type="button"
              onClick={() => {
                const next = !newPhoneMode;
                setNewPhoneMode(next);
                if (next) {
                  const fresh = `+9198${String(Math.floor(10000000 + Math.random() * 89999999))}`;
                  setCustomPhone(fresh);
                  onSelectPhone(fresh);
                } else if (retailers[0]) {
                  onSelectPhone(retailers[0].phone);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/60 hover:text-emerald-300 transition"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {newPhoneMode ? "Use Seeded Retailer" : "Test New Onboarding"}
            </button>
          )}
        </div>

        {newPhoneMode ? (
          <div className="flex items-center gap-2">
            <input
              value={customPhone}
              onChange={(e) => {
                setCustomPhone(e.target.value);
                onSelectPhone(e.target.value);
              }}
              placeholder="+9198..."
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
            <span className="shrink-0 text-[11px] text-amber-300">Send "Namaste" to start</span>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter shop / district..."
              className="w-40 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <select
              value={selectedPhone}
              onChange={(e) => onSelectPhone(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {filteredRetailers.map((r) => (
                <option key={r.id} value={r.phone}>
                  {r.shop_name || r.phone} · {r.district || "Pending"} ({r.phone})
                </option>
              ))}
              {!activeRetailer && selectedPhone && (
                <option value={selectedPhone}>{selectedPhone} (New)</option>
              )}
            </select>
          </div>
        )}
      </div>

      {/* WhatsApp Phone Header */}
      <div className="flex items-center justify-between bg-[#075e54] px-4 py-2.5 text-white">
        <div>
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-semibold">Gramik Mandi Bot</span>
            <span className="rounded-full bg-emerald-400/25 px-1.5 py-0.5 text-[10px] font-medium text-emerald-100">
              Official Webhook
            </span>
          </div>
          <p className="text-[11px] text-emerald-100/80">
            {activeRetailer
              ? `${activeRetailer.shop_name || "New Shop"} · ${activeRetailer.district || "Onboarding"} (${activeRetailer.language.toUpperCase()})`
              : `${selectedPhone} · New Retailer`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadMessages()}
          title="Refresh chat"
          className="rounded-lg p-1.5 hover:bg-white/10 transition"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Chat Wallpaper & Bubbles */}
      <div className="flex-1 overflow-y-auto bg-[#0b141a] p-3 space-y-2.5 min-h-[340px]">
        {messages.length === 0 ? (
          <div className="mx-auto mt-10 max-w-xs rounded-xl border border-emerald-500/20 bg-slate-900/80 p-4 text-center text-xs text-slate-300">
            <p className="font-medium text-emerald-300">WhatsApp Chat Ready</p>
            <p className="mt-1 text-slate-400">
              Tap <span className="font-mono text-slate-200">Namaste</span> or{" "}
              <span className="font-mono text-slate-200">DAP ka rate</span> below. Calls{" "}
              <span className="font-mono text-emerald-400">POST /webhook/whatsapp</span> pipeline.
            </p>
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
              <div key={msg.id} className={`flex ${isInbound ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed shadow ${
                    isInbound
                      ? "rounded-br-sm bg-[#005c4b] text-emerald-50"
                      : isAlert
                      ? "rounded-bl-sm border border-amber-500/40 bg-[#1f2c33] text-amber-50"
                      : isAgent
                      ? "rounded-bl-sm border border-emerald-500/40 bg-[#182c25] text-emerald-50"
                      : "rounded-bl-sm bg-[#202c33] text-slate-100"
                  }`}
                >
                  {!isInbound && (
                    <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
                      {isAlert ? (
                        <span className="text-amber-300">⚡ Price Alert</span>
                      ) : isAgent ? (
                        <span className="text-emerald-300">👤 Human Agent</span>
                      ) : (
                        <span className="text-sky-300">🤖 Gramik Bot</span>
                      )}
                    </div>
                  )}

                  {msg.msg_type === "audio" && (
                    <div className="mb-1 inline-flex items-center gap-1 rounded bg-black/25 px-1.5 py-0.5 text-[10px] text-emerald-200">
                      <Mic className="h-3 w-3" /> Voice Note STT
                    </div>
                  )}

                  <p className="whitespace-pre-wrap break-words">{msg.body}</p>

                  {qrSvg && (
                    <div className="mt-2 rounded-xl bg-white p-2.5 text-slate-900">
                      <div className="flex items-center justify-between text-[10px] font-semibold text-slate-600 mb-1">
                        <span className="inline-flex items-center gap-1">
                          <QrCode className="h-3 w-3 text-emerald-600" /> Sandbox UPI QR
                        </span>
                        {amount !== null && <span className="text-emerald-700">{formatInr(amount)}</span>}
                      </div>
                      <img
                        src={qrSvg}
                        alt={`UPI QR ${orderNum ?? ""}`}
                        className="mx-auto h-32 w-32 rounded border border-slate-200"
                      />
                      {!isMetaMode && (
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => void sendMessage(generateDemoUtr())}
                          className="mt-2 w-full rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                        >
                          Simulate Scan & Send UTR
                        </button>
                      )}
                    </div>
                  )}

                  <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] text-slate-400">
                    <span>{formatTimeIst(msg.timestamp)}</span>
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Quick Action Pills & Input (Dev Simulator Mode) vs Live Meta Read-Only Footer */}
      {isMetaMode ? (
        <div className="border-t border-slate-800 bg-slate-950/90 px-4 py-2.5 text-[11px] text-slate-400">
          Live Meta Cloud API active — retailers interact directly on WhatsApp; incoming & outgoing messages stream here in real time.
        </div>
      ) : (
        <div className="border-t border-slate-800 bg-slate-950/90 px-3 py-2 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={sending}
                onClick={() => void sendMessage(chip)}
                className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-200 hover:border-emerald-500/60 hover:text-emerald-300 transition disabled:opacity-50"
              >
                {chip}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-400">
              <Sparkles className="h-3 w-3" /> Voice-Note STT:
            </span>
            {VOICE_PRESETS.map((preset) => (
              <button
                key={preset.transcript}
                type="button"
                disabled={sending}
                onClick={() => void sendMessage(preset.transcript, "audio", preset.transcript)}
                className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20 transition disabled:opacity-50"
              >
                {preset.label}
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
              placeholder="Type Hindi / Hinglish / UTR (e.g. 'DAP ka rate' or '20')..."
              className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
