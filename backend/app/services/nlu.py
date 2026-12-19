from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Literal

import httpx
from rapidfuzz import fuzz

from app.config import Settings, get_settings
from app.db.models import Product

IntentType = Literal[
    "GREETING",
    "SELECT_OPTION",
    "REQUEST_AGENT",
    "ORDER_STATUS",
    "LIST_PRODUCTS",
    "PAY_REQUEST",
    "COD_REQUEST",
    "UTR_SUBMITTED",
    "PLACE_ORDER",
    "RATE_QUERY",
    "UNKNOWN",
]

# Map common Devanagari agri-terms and numerals to normalized Hinglish ASCII for uniform matching.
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
STATUS_PATTERNS = ("status", "track", "kahan pahuncha", "mera order", "delivery status")
LIST_PATTERNS = ("aur products", "more products", "products", "catalog", "catalogue", "menu", "list", "items", "kya kya")
GREETING_PATTERNS = ("namaste", "namaskar", "hello", "hi", "hey", "ram ram", "pranam", "start")
RATE_WORDS = ("rate", "bhav", "bhaw", "price", "daam", "dam", "kitne ka", "kitna hai", "cost", "today")
ORDER_WORDS = ("order", "bhejo", "chahiye", "lena hai", "book", "confirm", "kharidna", "mangwana")
COD_WORDS = ("cod", "cash", "credit", "udhar", "skip", "baad mein", "later")
PAY_WORDS = ("pay", "qr", "upi", "payment")


@dataclass(frozen=True)
class NLUResult:
    """Structured intent & entity extraction output from Hindi/Hinglish/English NLU."""

    intent: IntentType
    confidence: float
    sku_id: int | None = None
    sku_name: str | None = None
    qty: int | None = None
    utr_number: str | None = None
    option_number: int | None = None
    raw_normalized: str = ""
    source: str = "rules"


def normalize_hinglish(text: str) -> str:
    """Normalize Devanagari numerals/terms and whitespace into clean lowercase Hinglish."""
    cleaned = text.translate(DEVANAGARI_DIGITS).strip()
    for dev_term, latin_term in DEVANAGARI_TERMS.items():
        cleaned = cleaned.replace(dev_term, f" {latin_term} ")
    cleaned = re.sub(r"\s+", " ", cleaned.lower()).strip()
    return cleaned


def extract_utr_number(text: str) -> str | None:
    """Extract a 12-digit UPI UTR reference number if present."""
    normalized = text.translate(DEVANAGARI_DIGITS)
    match = re.search(r"\b(\d{12})\b", normalized)
    return match.group(1) if match else None


def extract_pin_code(text: str) -> str | None:
    """Extract a valid 6-digit Indian PIN code."""
    normalized = text.translate(DEVANAGARI_DIGITS)
    match = re.search(r"\b([1-9]\d{5})\b", normalized)
    return match.group(1) if match else None


def extract_quantity(normalized_text: str) -> int | None:
    """Extract bag/unit quantity while ignoring 6-digit PINs, 12-digit UTRs, and pack sizes like 50kg."""
    # Prefer explicit quantity-unit pairings first (e.g. '20 bag', '15 bori', 'qty 10').
    explicit = re.search(
        r"\b(\d{1,4})\s*(?:bag|bags|bori|bora|packet|packets|pkt|bottle|bottles|unit|units|pcs|dabba|qty)\b",
        normalized_text,
    )
    if explicit:
        val = int(explicit.group(1))
        return val if 1 <= val <= 5000 else None

    # Strip known pack suffixes (50kg, 45kg, 250ml, 500g, 1l, 19:19:19) before reading standalone integer.
    stripped = re.sub(r"\b\d+\s*(?:kg|g|ml|l)\b", " ", normalized_text)
    stripped = re.sub(r"\b\d+:\d+:\d+\b", " ", stripped)
    stripped = re.sub(r"\b\d{6,}\b", " ", stripped)
    # Remove isolated prices like "rs 1350" or "1350 mein"
    stripped = re.sub(r"\brs\.?\s*\d+\b", " ", stripped)

    nums = [int(n) for n in re.findall(r"\b(\d{1,4})\b", stripped)]
    if len(nums) == 1 and 1 <= nums[0] <= 5000:
        return nums[0]
    return None


def match_product_fuzzy(
    normalized_text: str,
    products: list[Product],
) -> tuple[Product | None, float]:
    """Match Hinglish/Hindi SKU aliases and fuzzy product names against catalog."""
    if not normalized_text or not products:
        return None, 0.0

    # Strip generic noise words so fuzzy score focuses on the product/brand tokens.
    noise = {"ka", "ki", "ke", "rate", "bhav", "price", "batao", "chahiye", "bhejo", "order", "bag", "bags", "bori", "mein", "rs"}
    tokens = [t for t in re.split(r"[^a-z0-9:]+", normalized_text) if t and t not in noise and not t.isdigit()]
    query = " ".join(tokens).strip() or normalized_text

    best_prod: Product | None = None
    best_score = 0.0

    for prod in products:
        candidates = [prod.name.lower(), prod.sku_code.lower(), *(a.lower() for a in (prod.aliases or []))]
        for cand in candidates:
            if not cand:
                continue
            # Exact token/phrase containment gets strong confidence boost.
            if cand in normalized_text and len(cand) >= 3:
                score = 0.96 if len(cand) >= 5 else 0.90
            elif query in cand and len(query) >= 3:
                score = 0.88
            else:
                # Blend WRatio and token_set_ratio for Hinglish typos ("yuria" -> "urea", "daap" -> "dap").
                r1 = fuzz.WRatio(query, cand) / 100.0
                r2 = fuzz.token_set_ratio(query, cand) / 100.0
                score = max(r1, r2 * 0.95)
            if score > best_score:
                best_score = score
                best_prod = prod

    return (best_prod, round(best_score, 3)) if best_score >= 0.68 else (None, round(best_score, 3))


class HinglishNLU:
    """Hybrid Hindi/Hinglish/English intent + SKU parser with optional LLM fallback."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def parse(self, text: str, products: list[Product]) -> NLUResult:
        """Parse user text into a structured intent and validated DB SKU/entities."""
        norm = normalize_hinglish(text)
        if not norm:
            return NLUResult(intent="UNKNOWN", confidence=0.0, raw_normalized=norm)

        # 1) Single-digit numeric menu option (1, 2, 3, ...)
        if re.fullmatch(r"\d{1,2}", norm):
            return NLUResult(
                intent="SELECT_OPTION",
                confidence=1.0,
                option_number=int(norm),
                raw_normalized=norm,
            )

        # 2) 12-digit UPI UTR detection
        utr = extract_utr_number(norm)
        if utr:
            return NLUResult(intent="UTR_SUBMITTED", confidence=0.99, utr_number=utr, raw_normalized=norm)

        # 3) Explicit operational intents
        if any(pat in norm for pat in AGENT_PATTERNS):
            return NLUResult(intent="REQUEST_AGENT", confidence=0.95, raw_normalized=norm)

        if any(pat in norm for pat in STATUS_PATTERNS):
            return NLUResult(intent="ORDER_STATUS", confidence=0.95, raw_normalized=norm)

        if any(pat in norm for pat in LIST_PATTERNS):
            return NLUResult(intent="LIST_PRODUCTS", confidence=0.92, raw_normalized=norm)

        if any(re.search(rf"\b{re.escape(w)}\b", norm) for w in COD_WORDS):
            return NLUResult(intent="COD_REQUEST", confidence=0.90, raw_normalized=norm)

        if any(re.search(rf"\b{re.escape(w)}\b", norm) for w in PAY_WORDS):
            return NLUResult(intent="PAY_REQUEST", confidence=0.90, raw_normalized=norm)

        # 4) Product & quantity extraction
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

        if prod is not None:
            return NLUResult(
                intent="RATE_QUERY",
                confidence=sku_score,
                sku_id=prod.id,
                sku_name=prod.name,
                qty=qty,
                raw_normalized=norm,
            )

        # 5) Greetings (checked after SKU check so "Namaste DAP ka rate" resolves to RATE_QUERY)
        if any(re.search(rf"\b{re.escape(g)}\b", norm) for g in GREETING_PATTERNS):
            return NLUResult(intent="GREETING", confidence=0.92, raw_normalized=norm)

        # 6) Optional LLM structured extraction fallback when API key is configured
        if self.settings.nlu_provider != "offline" and (
            self.settings.sarvam_api_key or self.settings.openai_api_key or self.settings.gemini_api_key
        ):
            llm_res = self._try_llm_fallback(text, norm, products)
            if llm_res is not None:
                return llm_res

        return NLUResult(intent="UNKNOWN", confidence=0.25, qty=qty, raw_normalized=norm)

    @staticmethod
    def _extract_json_object(raw_content: str) -> dict | None:
        """Parse JSON object cleanly even if wrapped in thinking tags or markdown fences."""
        cleaned = re.sub(r"<think>.*?</think>", "", raw_content, flags=re.DOTALL).strip()
        fenced = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if not fenced:
            return None
        try:
            parsed = json.loads(fenced.group(0))
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            return None

    def _try_llm_fallback(
        self,
        raw_text: str,
        norm_text: str,
        products: list[Product],
    ) -> NLUResult | None:
        """Optional structured LLM intent parser validated strictly against catalog SKUs."""
        catalog_lines = ", ".join(f"{p.id}:{p.name}" for p in products[:28])
        prompt = (
            "Classify this Indian agri-input retailer WhatsApp message (Hindi, Hinglish, or English) "
            "into strict JSON only with keys: "
            "intent (RATE_QUERY|PLACE_ORDER|REQUEST_AGENT|ORDER_STATUS|LIST_PRODUCTS|UNKNOWN), "
            "sku_id (int or null from catalog), qty (int or null). "
            f"Catalog: [{catalog_lines}]. Message: {raw_text!r}"
        )
        try:
            content: str | None = None
            provider_pref = (self.settings.nlu_provider or "auto").lower()

            if self.settings.sarvam_api_key and provider_pref in {"auto", "sarvam", "deepseek"}:
                with httpx.Client(timeout=8.0) as client:
                    resp = client.post(
                        "https://api.sarvam.ai/v2/chat/completions",
                        headers={
                            "api-subscription-key": self.settings.sarvam_api_key,
                            "Content-Type": "application/json",
                        },
                        json={
                            "model": self.settings.sarvam_chat_model or "deepseekv4.1-flash-1214",
                            "messages": [
                                {"role": "system", "content": "Return a single valid JSON object only."},
                                {"role": "user", "content": prompt},
                            ],
                            "temperature": 0,
                            "max_tokens": 180,
                        },
                    )
                if resp.status_code < 300:
                    content = resp.json()["choices"][0]["message"]["content"]

            if not content and self.settings.openai_api_key and provider_pref in {"auto", "openai"}:
                with httpx.Client(timeout=6.0) as client:
                    resp = client.post(
                        "https://api.openai.com/v1/chat/completions",
                        headers={"Authorization": f"Bearer {self.settings.openai_api_key}"},
                        json={
                            "model": "gpt-4o-mini",
                            "response_format": {"type": "json_object"},
                            "messages": [{"role": "user", "content": prompt}],
                            "temperature": 0,
                        },
                    )
                if resp.status_code < 300:
                    content = resp.json()["choices"][0]["message"]["content"]

            if not content and self.settings.gemini_api_key and provider_pref in {"auto", "gemini"}:
                url = (
                    "https://generativelanguage.googleapis.com/v1beta/models/"
                    f"gemini-2.0-flash:generateContent?key={self.settings.gemini_api_key}"
                )
                with httpx.Client(timeout=6.0) as client:
                    resp = client.post(
                        url,
                        json={
                            "contents": [{"parts": [{"text": prompt}]}],
                            "generationConfig": {"responseMimeType": "application/json", "temperature": 0},
                        },
                    )
                if resp.status_code < 300:
                    content = resp.json()["candidates"][0]["content"]["parts"][0]["text"]

            if not content:
                return None
            data = self._extract_json_object(content)
            if not data:
                return None
            valid_intents = {"RATE_QUERY", "PLACE_ORDER", "REQUEST_AGENT", "ORDER_STATUS", "LIST_PRODUCTS", "UNKNOWN"}
            intent = data.get("intent", "UNKNOWN")
            if intent not in valid_intents:
                return None
            prod_map = {p.id: p for p in products}
            sku_id = data.get("sku_id")
            matched_prod = prod_map.get(sku_id) if isinstance(sku_id, int) else None
            qty_val = data.get("qty") if isinstance(data.get("qty"), int) and 1 <= data.get("qty", 0) <= 5000 else None
            return NLUResult(
                intent=intent,
                confidence=0.80 if intent != "UNKNOWN" else 0.30,
                sku_id=matched_prod.id if matched_prod else None,
                sku_name=matched_prod.name if matched_prod else None,
                qty=qty_val,
                raw_normalized=norm_text,
                source="llm_fallback",
            )
        except Exception:
            return None
