from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Literal

import httpx
from rapidfuzz import fuzz

from app.config import Settings, get_settings
from app.db.models import Product

logger = logging.getLogger(__name__)

IntentType = Literal[
    "GREETING",
    "SELECT_OPTION",
    "REQUEST_AGENT",
    "ORDER_STATUS",
    "LIST_PRODUCTS",
    "PLACE_ORDER",
    "RATE_QUERY",
    "GENERAL_REPLY",
    "UNKNOWN",
]

# Map common Devanagari numerals and agri-input terms into normalized Hinglish ASCII.
DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
DEVANAGARI_TERMS = {
    "नमस्ते": "namaste",
    "डीएपी": "dap",
    "यूरिया": "urea",
    "एनपीके": "npk",
    "पोटाश": "mop",
    "रेट": "rate",
    "भाव": "rate",
    "दाम": "rate",
    "मक्का": "maize",
    "धान": "paddy",
    "सरसों": "mustard",
    "गेहूं": "wheat",
    "राउंडअप": "roundup",
    "जिंक": "zinc",
    "सल्फर": "sulphur",
    "बोरी": "bag",
    "बैग": "bag",
    "ऑर्डर": "order",
    "स्टेटस": "status",
    "एजेंट": "agent",
    "बात": "baat",
    "चाहिए": "chahiye",
    "भेजो": "bhejo",
}

AGENT_PATTERNS = (
    "agent",
    "human",
    "person",
    "insaan",
    "aadmi",
    "sales",
    "bhaiya",
    "sir se baat",
    "baat karao",
    "baat karni",
    "agent se baat",
    "talk to",
    "call me",
)
STATUS_PATTERNS = ("status", "track", "kahan pahuncha", "mera order", "order status")
LIST_PATTERNS = ("aur products", "more products", "products", "catalog", "catalogue", "menu", "list", "items", "kya kya")
GREETING_PATTERNS = ("namaste", "namaskar", "hello", "hi", "hey", "ram ram", "pranam", "start")
RATE_WORDS = ("rate", "bhav", "bhaw", "price", "daam", "dam", "kitne ka", "kitna hai", "cost", "today")
COMPARISON_WORDS = ("sasta", "saste", "cheapest", "cheaper", "cheap", "best", "kaunsa", "konsa", "compare", "sabse", "recommend", "accha", "better", "kam")
ORDER_WORDS = ("order", "bhejo", "chahiye", "lena hai", "book", "confirm", "kharidna", "mangwana")
WEIGHT_OR_UNIT_ONLY_RE = re.compile(r"^\d+(?:\.\d+)?\s*(?:kg|kilo|g|gm|gram|l|ltr|liter|litre|ml)\b", re.I)


@dataclass(frozen=True)
class NLUResult:
    """Structured intent, entity extraction, and optional grounded Sarvam AI reply."""

    intent: IntentType
    confidence: float
    sku_id: int | None = None
    sku_name: str | None = None
    qty: int | None = None
    option_number: int | None = None
    reply_text: str | None = None
    raw_normalized: str = ""
    source: str = "rules"


def normalize_hinglish(text: str) -> str:
    """Normalize Devanagari numerals/terms and whitespace into lowercase Hinglish."""
    cleaned = text.translate(DEVANAGARI_DIGITS).strip()
    for dev_term, latin_term in DEVANAGARI_TERMS.items():
        cleaned = cleaned.replace(dev_term, f" {latin_term} ")
    return re.sub(r"\s+", " ", cleaned.lower()).strip()


def extract_pin_code(text: str) -> str | None:
    """Extract a valid 6-digit Indian PIN code."""
    match = re.search(r"\b([1-9]\d{5})\b", text.translate(DEVANAGARI_DIGITS))
    return match.group(1) if match else None


def extract_quantity(normalized_text: str) -> int | None:
    """Extract bag/unit quantity while ignoring 6-digit PINs and pack sizes like 50kg."""
    explicit = re.search(
        r"\b(\d{1,4})\s*(?:bag|bags|bori|bora|packet|packets|pkt|bottle|bottles|unit|units|pcs|dabba|qty)\b",
        normalized_text,
    )
    if explicit:
        val = int(explicit.group(1))
        return val if 1 <= val <= 5000 else None

    stripped = re.sub(r"\b\d+\s*(?:kg|kilo|g|gm|ml|l)\b", " ", normalized_text)
    stripped = re.sub(r"\b\d+:\d+:\d+\b", " ", stripped)
    stripped = re.sub(r"\b\d{6,}\b", " ", stripped)
    stripped = re.sub(r"\brs\.?\s*\d+\b", " ", stripped)

    nums = [int(n) for n in re.findall(r"\b(\d{1,4})\b", stripped)]
    if len(nums) == 1 and 1 <= nums[0] <= 5000:
        return nums[0]
    return None


def match_product_fuzzy(normalized_text: str, products: list[Product]) -> tuple[Product | None, float]:
    """Match Hinglish/Hindi SKU aliases and fuzzy product names (handles typos like 'yuria', 'daap')."""
    if not normalized_text or not products:
        return None, 0.0

    noise = {
        "ka", "ki", "ke", "rate", "bhav", "price", "batao", "chahiye",
        "bhejo", "order", "bag", "bags", "bori", "mein", "rs",
    }
    tokens = [t for t in re.split(r"[^a-z0-9:]+", normalized_text) if t and t not in noise and not t.isdigit()]
    query = " ".join(tokens).strip() or normalized_text

    best_prod: Product | None = None
    best_score = 0.0

    for prod in products:
        candidates = [prod.name.lower(), prod.sku_code.lower(), *(a.lower() for a in (prod.aliases or []))]
        for cand in candidates:
            if not cand:
                continue
            if cand in normalized_text and len(cand) >= 3:
                score = 0.96 if len(cand) >= 5 else 0.90
            elif query in cand and len(query) >= 3:
                score = 0.88
            else:
                r1 = fuzz.WRatio(query, cand) / 100.0
                r2 = fuzz.token_set_ratio(query, cand) / 100.0
                score = max(r1, r2 * 0.95)
            if score > best_score:
                best_score = score
                best_prod = prod

    return (best_prod, round(best_score, 3)) if best_score >= 0.68 else (None, round(best_score, 3))


def _extract_json_object(raw_content: str) -> dict | None:
    """Parse JSON object cleanly even if wrapped in <think> tags or markdown fences."""
    cleaned = re.sub(r"<think>.*?</think>", "", raw_content, flags=re.DOTALL).strip()
    match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


class HinglishNLU:
    """Hybrid Hindi/Hinglish/English NLU: fast rules + fuzzy match + live Sarvam AI fallback."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def parse(
        self,
        text: str,
        products: list[Product],
        *,
        price_map: dict[int, float] | None = None,
        active_sku_id: int | None = None,
        district: str = "",
        language: str = "hi",
        recent_messages: list[str] | None = None,
        allow_llm: bool = True,
    ) -> NLUResult:
        """Parse user text quickly via rules, calling Sarvam AI for natural/ambiguous messages."""
        norm = normalize_hinglish(text)
        if not norm:
            return NLUResult(intent="UNKNOWN", confidence=0.0, raw_normalized=norm)

        # 1) Single/double-digit menu selection (1, 2, 3, ...)
        if re.fullmatch(r"\d{1,2}", norm):
            return NLUResult(intent="SELECT_OPTION", confidence=1.0, option_number=int(norm), raw_normalized=norm)

        # 2) Explicit operational commands
        if any(pat in norm for pat in AGENT_PATTERNS):
            return NLUResult(intent="REQUEST_AGENT", confidence=0.95, raw_normalized=norm)

        if any(pat in norm for pat in STATUS_PATTERNS):
            return NLUResult(intent="ORDER_STATUS", confidence=0.95, raw_normalized=norm)

        if any(pat in norm for pat in LIST_PATTERNS):
            return NLUResult(intent="LIST_PRODUCTS", confidence=0.92, raw_normalized=norm)

        # 3) Fast product & quantity matching (let weights like "40 kg" and comparison words like "sasta/best" hit Sarvam AI)
        has_comparison_cue = any(re.search(rf"\b{w}\b", norm) for w in COMPARISON_WORDS)
        if not WEIGHT_OR_UNIT_ONLY_RE.match(norm) and not has_comparison_cue:
            prod, sku_score = match_product_fuzzy(norm, products)
            qty = extract_quantity(norm)
            has_order_cue = any(re.search(rf"\b{w}\b", norm) for w in ORDER_WORDS) or (qty is not None and prod is not None)
            has_rate_cue = any(w in norm for w in RATE_WORDS)

            if prod is not None and has_order_cue and not has_rate_cue:
                return NLUResult(
                    intent="PLACE_ORDER",
                    confidence=min(0.97, max(0.78, sku_score)),
                    sku_id=prod.id,
                    sku_name=prod.name,
                    qty=qty,
                    raw_normalized=norm,
                )

            if prod is not None and sku_score >= 0.78:
                return NLUResult(
                    intent="RATE_QUERY",
                    confidence=sku_score,
                    sku_id=prod.id,
                    sku_name=prod.name,
                    qty=qty,
                    raw_normalized=norm,
                )

        # 4) Simple greetings
        if any(re.search(rf"\b{re.escape(g)}\b", norm) for g in GREETING_PATTERNS) and len(norm.split()) <= 3:
            return NLUResult(intent="GREETING", confidence=0.92, raw_normalized=norm)

        # 5) Live Sarvam AI (deepseekv4.1-flash-1214) for natural Hindi/Hinglish, weights ("40 kg"), comparisons
        if allow_llm and self.settings.sarvam_api_key:
            sarvam_res = self._call_sarvam(
                raw_text=text,
                norm_text=norm,
                products=products,
                price_map=price_map or {},
                active_sku_id=active_sku_id,
                district=district,
                language=language,
                recent_messages=recent_messages or [],
            )
            if sarvam_res is not None:
                return sarvam_res

        # 6) Offline rule fallback if Sarvam key is absent or request failed
        prod, sku_score = match_product_fuzzy(norm, products)
        qty = extract_quantity(norm)
        if prod is not None:
            return NLUResult(
                intent="RATE_QUERY",
                confidence=sku_score,
                sku_id=prod.id,
                sku_name=prod.name,
                qty=qty,
                raw_normalized=norm,
            )
        return NLUResult(intent="UNKNOWN", confidence=0.25, qty=qty, raw_normalized=norm)

    def _call_sarvam(
        self,
        *,
        raw_text: str,
        norm_text: str,
        products: list[Product],
        price_map: dict[int, float],
        active_sku_id: int | None,
        district: str,
        language: str,
        recent_messages: list[str],
    ) -> NLUResult | None:
        """Call Sarvam AI v2 chat completions grounded strictly in live catalog prices."""
        prod_map = {p.id: p for p in products}
        active_prod = prod_map.get(active_sku_id) if active_sku_id else None
        active_line = (
            f"{active_prod.id}:{active_prod.name} (pack {active_prod.pack_size:g}{active_prod.unit}, "
            f"Rs. {int(round(price_map.get(active_prod.id, float(active_prod.base_price))))}/unit, stock: {active_prod.stock_status})"
            if active_prod
            else "None"
        )
        catalog_lines = "; ".join(
            f"{p.id}:{p.name} Rs.{int(round(price_map.get(p.id, float(p.base_price))))}"
            for p in products[:28]
        )
        lang_label = "English" if language == "en" else "short Hinglish (Hindi in Latin script)"
        history_block = " | ".join(recent_messages[-4:]) if recent_messages else "None"

        system_prompt = (
            "You are Gramik's B2B agri-input WhatsApp assistant in Uttar Pradesh. "
            "Use ONLY prices from the provided live catalog (never invent prices). "
            "Respond strictly with ONE valid JSON object with keys:\n"
            '- "intent": one of "RATE_QUERY", "PLACE_ORDER", "ORDER_STATUS", "LIST_PRODUCTS", "REQUEST_AGENT", "GENERAL_REPLY"\n'
            '- "sku_id": int from catalog or null\n'
            '- "qty": int (number of bags/units/packs, NOT kg weight!) or null\n'
            f'- "reply": concise {lang_label} WhatsApp message (max 2-3 short lines, Annexure A style) when intent is GENERAL_REPLY or when clarifying pack size/weight. Otherwise null.\n'
            "Rules:\n"
            "- When retailer asks for 'best', 'sasta', or 'cheapest' option, pick the lowest-priced matching SKU from the live catalog (set intent=RATE_QUERY and sku_id=<cheapest id>, or GENERAL_REPLY listing top 2 cheapest with exact live Rs. prices).\n"
            "- When retailer wants to buy/order with a bag count (e.g. '20 bag DAP buy karo', 'order 10 bori urea'), set intent=PLACE_ORDER, sku_id, and qty so the backend calculates total using the latest live price.\n"
            "- If retailer gives exact weight that divides evenly into pack size (e.g. '100 kg' for 50kg bag), set intent=PLACE_ORDER and qty=2. If it does NOT divide evenly (e.g. '40 kg' for a 50kg bag), set intent=GENERAL_REPLY and reply explaining the 50kg bag size + live bag rate and asking how many bags they want.\n"
            "- Orders always go to a human agent for final approval after confirmation. Only set REQUEST_AGENT if the user explicitly asks to talk to a human."
        )
        user_prompt = (
            f"District: {district or 'UP'}\n"
            f"Active SKU: {active_line}\n"
            f"Recent chat: {history_block}\n"
            f"Live catalog: {catalog_lines}\n"
            f"Retailer message: {raw_text!r}"
        )

        try:
            with httpx.Client(timeout=12.0) as client:
                resp = client.post(
                    "https://api.sarvam.ai/v2/chat/completions",
                    headers={
                        "api-subscription-key": self.settings.sarvam_api_key,
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": self.settings.sarvam_chat_model or "deepseekv4.1-flash-1214",
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                        "temperature": 0,
                        "max_tokens": 900,
                    },
                )
            if resp.status_code >= 300:
                logger.warning("Sarvam AI returned HTTP %s: %s", resp.status_code, resp.text[:200])
                return None

            content = resp.json()["choices"][0]["message"].get("content") or ""
            data = _extract_json_object(content)
            if not data:
                return None

            valid_intents = {
                "RATE_QUERY", "PLACE_ORDER", "ORDER_STATUS",
                "LIST_PRODUCTS", "REQUEST_AGENT", "GENERAL_REPLY", "UNKNOWN",
            }
            intent = str(data.get("intent") or "UNKNOWN")
            if intent not in valid_intents:
                intent = "UNKNOWN"

            sku_id = data.get("sku_id")
            matched_prod = prod_map.get(sku_id) if isinstance(sku_id, int) else None
            qty_raw = data.get("qty")
            qty_val = qty_raw if isinstance(qty_raw, int) and 1 <= qty_raw <= 5000 else None
            reply_raw = data.get("reply")
            reply_text = reply_raw.strip()[:450] if isinstance(reply_raw, str) and reply_raw.strip() else None

            return NLUResult(
                intent=intent,  # type: ignore[arg-type]
                confidence=0.88 if intent != "UNKNOWN" else 0.30,
                sku_id=matched_prod.id if matched_prod else None,
                sku_name=matched_prod.name if matched_prod else None,
                qty=qty_val,
                reply_text=reply_text,
                raw_normalized=norm_text,
                source="sarvam_ai",
            )
        except Exception:
            logger.exception("Sarvam AI call failed; falling back to rules")
            return None
