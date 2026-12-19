from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from rapidfuzz import fuzz

from app.db.models import Product

IntentType = Literal[
    "GREETING",
    "SELECT_OPTION",
    "REQUEST_AGENT",
    "ORDER_STATUS",
    "LIST_PRODUCTS",
    "PLACE_ORDER",
    "RATE_QUERY",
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
ORDER_WORDS = ("order", "bhejo", "chahiye", "lena hai", "book", "confirm", "kharidna", "mangwana")


@dataclass(frozen=True)
class NLUResult:
    """Structured intent & entity extraction output from Hindi/Hinglish/English NLU."""

    intent: IntentType
    confidence: float
    sku_id: int | None = None
    sku_name: str | None = None
    qty: int | None = None
    option_number: int | None = None
    raw_normalized: str = ""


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

    stripped = re.sub(r"\b\d+\s*(?:kg|g|ml|l)\b", " ", normalized_text)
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


class HinglishNLU:
    """Fast local Hindi/Devanagari/Hinglish/English intent & fuzzy SKU parser (Bonus #2)."""

    def parse(self, text: str, products: list[Product]) -> NLUResult:
        """Parse user text into a structured intent and validated catalog SKU/entities."""
        norm = normalize_hinglish(text)
        if not norm:
            return NLUResult(intent="UNKNOWN", confidence=0.0, raw_normalized=norm)

        # 1) Single/double-digit menu selection (1, 2, 3, ...)
        if re.fullmatch(r"\d{1,2}", norm):
            return NLUResult(intent="SELECT_OPTION", confidence=1.0, option_number=int(norm), raw_normalized=norm)

        # 2) Explicit operational intents
        if any(pat in norm for pat in AGENT_PATTERNS):
            return NLUResult(intent="REQUEST_AGENT", confidence=0.95, raw_normalized=norm)

        if any(pat in norm for pat in STATUS_PATTERNS):
            return NLUResult(intent="ORDER_STATUS", confidence=0.95, raw_normalized=norm)

        if any(pat in norm for pat in LIST_PATTERNS):
            return NLUResult(intent="LIST_PRODUCTS", confidence=0.92, raw_normalized=norm)

        # 3) Product & quantity extraction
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

        # 4) Greetings (checked after SKU so "Namaste DAP ka rate" resolves to RATE_QUERY)
        if any(re.search(rf"\b{re.escape(g)}\b", norm) for g in GREETING_PATTERNS):
            return NLUResult(intent="GREETING", confidence=0.92, raw_normalized=norm)

        return NLUResult(intent="UNKNOWN", confidence=0.25, qty=qty, raw_normalized=norm)
