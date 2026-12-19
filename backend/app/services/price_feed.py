from __future__ import annotations

import csv
import hashlib
import io
import random
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Location, PriceCurrent, PriceHistory, PriceRun, Product, utcnow


@dataclass(frozen=True)
class PriceQuoteInput:
    """Normalized price observation for one (sku_id, location_id) in a batch."""

    sku_id: int
    location_id: int
    price: Decimal


@dataclass(frozen=True)
class PriceFeedResult:
    """Summary returned after running or skipping an idempotent price batch."""

    run_id: int
    source: str
    status: str
    rows_in: int
    rows_changed: int
    duplicate_skipped: bool
    idempotency_key: str


def _quantize_price(value: float | Decimal) -> Decimal:
    """Round prices cleanly to 2 decimal places (or whole rupees when simulated)."""
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class PriceFeedService:
    """M1: Idempotent price ingestion, CSV batch loader, and hourly simulator."""

    _run_lock = threading.Lock()

    def ingest_batch(
        self,
        db: Session,
        quotes: list[PriceQuoteInput],
        source: str = "simulator",
        idempotency_key: str | None = None,
        recorded_at: datetime | None = None,
        post_run_hook: Callable[[Session, int], None] | None = None,
    ) -> PriceFeedResult:
        """Ingest a price batch idempotently, updating current prices and appending history."""
        ts = recorded_at or utcnow()
        if not idempotency_key:
            payload_sig = "|".join(f"{q.sku_id}:{q.location_id}:{q.price}" for q in sorted(quotes, key=lambda x: (x.sku_id, x.location_id)))
            digest = hashlib.sha256(f"{source}:{ts.isoformat()}:{payload_sig}".encode()).hexdigest()[:16]
            idempotency_key = f"{source}:{ts.strftime('%Y%m%d%H%M%S')}:{digest}"

        existing_run = db.scalar(select(PriceRun).where(PriceRun.idempotency_key == idempotency_key))
        if existing_run is not None and existing_run.status == "completed":
            return PriceFeedResult(
                run_id=existing_run.id,
                source=existing_run.source,
                status=existing_run.status,
                rows_in=existing_run.rows_in,
                rows_changed=existing_run.rows_changed,
                duplicate_skipped=True,
                idempotency_key=existing_run.idempotency_key,
            )

        with self._run_lock:
            # Double-check inside lock for concurrent triggers with the same key.
            existing_run = db.scalar(select(PriceRun).where(PriceRun.idempotency_key == idempotency_key))
            if existing_run is not None and existing_run.status == "completed":
                return PriceFeedResult(
                    run_id=existing_run.id,
                    source=existing_run.source,
                    status=existing_run.status,
                    rows_in=existing_run.rows_in,
                    rows_changed=existing_run.rows_changed,
                    duplicate_skipped=True,
                    idempotency_key=existing_run.idempotency_key,
                )

            run = existing_run or PriceRun(
                started_at=ts,
                source=source,
                status="running",
                idempotency_key=idempotency_key,
            )
            if existing_run is None:
                db.add(run)
                db.flush()

            try:
                # Deduplicate quotes within the same batch by (sku_id, location_id) keeping last.
                deduped: dict[tuple[int, int], Decimal] = {
                    (q.sku_id, q.location_id): _quantize_price(q.price) for q in quotes
                }

                current_map: dict[tuple[int, int], PriceCurrent] = {
                    (pc.sku_id, pc.location_id): pc for pc in db.scalars(select(PriceCurrent)).all()
                }
                existing_history_keys: set[tuple[int, int]] = set(
                    db.execute(
                        select(PriceHistory.sku_id, PriceHistory.location_id).where(PriceHistory.run_id == run.id)
                    ).all()
                )

                rows_changed = 0
                for (sku_id, location_id), new_price in deduped.items():
                    if (sku_id, location_id) not in existing_history_keys:
                        db.add(
                            PriceHistory(
                                sku_id=sku_id,
                                location_id=location_id,
                                price=new_price,
                                run_id=run.id,
                                recorded_at=ts,
                            )
                        )

                    current = current_map.get((sku_id, location_id))
                    if current is None:
                        db.add(
                            PriceCurrent(
                                sku_id=sku_id,
                                location_id=location_id,
                                price=new_price,
                                updated_at=ts,
                            )
                        )
                        rows_changed += 1
                    elif Decimal(str(current.price)) != new_price:
                        current.price = new_price
                        current.updated_at = ts
                        rows_changed += 1

                run.rows_in = len(deduped)
                run.rows_changed = rows_changed
                run.finished_at = ts if recorded_at else utcnow()
                run.status = "completed"
                run.error_message = None
                db.commit()
            except Exception as exc:
                db.rollback()
                failed_run = db.scalar(select(PriceRun).where(PriceRun.id == run.id))
                if failed_run is not None:
                    failed_run.status = "failed"
                    failed_run.finished_at = utcnow()
                    failed_run.error_message = str(exc)[:1000]
                    db.commit()
                raise

        if post_run_hook is not None:
            post_run_hook(db, run.id)

        return PriceFeedResult(
            run_id=run.id,
            source=run.source,
            status=run.status,
            rows_in=run.rows_in,
            rows_changed=run.rows_changed,
            duplicate_skipped=False,
            idempotency_key=run.idempotency_key,
        )

    def generate_simulated_quotes(
        self,
        db: Session,
        shock_district: str | None = None,
        shock_group: str | None = None,
        shock_pct: float = 0.0,
        seed: int | None = None,
    ) -> list[PriceQuoteInput]:
        """Generate realistic correlated hourly price movements across all SKUs and districts."""
        rng = random.Random(seed)
        products = db.scalars(select(Product).order_by(Product.id)).all()
        locations = db.scalars(select(Location).order_by(Location.id)).all()
        current_prices = {
            (pc.sku_id, pc.location_id): float(pc.price)
            for pc in db.scalars(select(PriceCurrent)).all()
        }

        # Group-level market drift + district-level supply factor create realistic cluster dynamics.
        group_drift = {
            p.comparable_group: rng.uniform(-0.014, 0.016)
            for p in products
        }
        district_factor = {
            loc.district: rng.uniform(-0.006, 0.008)
            for loc in locations
        }

        quotes: list[PriceQuoteInput] = []
        for prod in products:
            base = float(prod.base_price)
            for loc in locations:
                prev = current_prices.get((prod.id, loc.id), base)
                noise = rng.uniform(-0.006, 0.006)
                pct_delta = group_drift[prod.comparable_group] + district_factor[loc.district] + noise

                # Mean reversion toward product base_price to stay within realistic UP mandi bounds.
                reversion = ((base - prev) / base) * 0.12
                pct_delta += reversion

                if shock_district and loc.district.lower() == shock_district.lower():
                    if not shock_group or prod.comparable_group.lower() == shock_group.lower():
                        pct_delta = shock_pct / 100.0

                raw_new = max(base * 0.80, min(base * 1.25, prev * (1.0 + pct_delta)))
                # Round to nearest Rs. 1 for high-value bags (>= Rs 200), nearest Rs. 0.50 otherwise.
                rounded = float(round(raw_new)) if raw_new >= 200 else round(raw_new * 2.0) / 2.0
                quotes.append(
                    PriceQuoteInput(
                        sku_id=prod.id,
                        location_id=loc.id,
                        price=_quantize_price(rounded),
                    )
                )
        return quotes

    def ingest_csv_text(
        self,
        db: Session,
        csv_text: str,
        idempotency_key: str,
        source: str = "csv_upload",
        post_run_hook: Callable[[Session, int], None] | None = None,
    ) -> PriceFeedResult:
        """Ingest a CSV payload with columns (sku_code|sku, district|dark_store_code, price)."""
        products_by_code = {p.sku_code.lower(): p for p in db.scalars(select(Product)).all()}
        products_by_name = {p.name.lower(): p for p in db.scalars(select(Product)).all()}
        locs_by_code = {loc.dark_store_code.lower(): loc for loc in db.scalars(select(Location)).all()}
        locs_by_district = {loc.district.lower(): loc for loc in db.scalars(select(Location)).all()}

        reader = csv.DictReader(io.StringIO(csv_text.strip()))
        quotes: list[PriceQuoteInput] = []
        for idx, row in enumerate(reader, start=1):
            norm = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
            sku_key = (norm.get("sku_code") or norm.get("sku") or norm.get("product") or "").lower()
            loc_key = (
                norm.get("dark_store_code") or norm.get("location_code") or norm.get("district") or ""
            ).lower()
            price_raw = norm.get("price") or norm.get("rate") or ""

            product = products_by_code.get(sku_key) or products_by_name.get(sku_key)
            location = locs_by_code.get(loc_key) or locs_by_district.get(loc_key)
            if product is None or location is None or not price_raw:
                raise ValueError(f"Invalid CSV row {idx}: sku='{sku_key}', location='{loc_key}', price='{price_raw}'")

            quotes.append(
                PriceQuoteInput(
                    sku_id=product.id,
                    location_id=location.id,
                    price=_quantize_price(float(price_raw)),
                )
            )

        if not quotes:
            raise ValueError("CSV payload contains no price rows.")

        return self.ingest_batch(
            db=db,
            quotes=quotes,
            source=source,
            idempotency_key=idempotency_key,
            post_run_hook=post_run_hook,
        )


def compute_hourly_slot_key(dt: datetime | None = None, prefix: str = "hourly") -> str:
    """Build deterministic idempotency key aligned to the minute/hour window."""
    ts = dt or utcnow()
    return f"{prefix}:{ts.astimezone(timezone.utc).strftime('%Y%m%d_%H%M')}"
