from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import Agent, Location, PriceCurrent, PriceHistory, PriceRun, Product, Retailer
from app.services.price_feed import PriceFeedService, PriceQuoteInput
from scripts.seed_data import seed_all


def test_seed_meets_assignment_minimums_and_is_idempotent(db_session: Session) -> None:
    """Verify seed produces 28 SKUs, 4 UP districts, 100 retailers, 3 agents, and 24 runs."""
    first = seed_all(db_session)
    assert first["products"] == 28
    assert first["locations"] == 4
    assert first["agents"] == 3
    assert first["retailers"] == 100
    assert first["price_runs"] == 24

    current_count = db_session.scalar(select(func.count(PriceCurrent.id)))
    history_count = db_session.scalar(select(func.count(PriceHistory.id)))
    assert current_count == 28 * 4
    assert history_count == 24 * 28 * 4

    # Re-running seed must add zero duplicates.
    second = seed_all(db_session)
    assert second == first
    assert db_session.scalar(select(func.count(PriceHistory.id))) == history_count


def test_price_feed_idempotency_and_current_price_updates(db_session: Session) -> None:
    """Re-running the same batch key skips duplicates while new runs update current + history."""
    seed_all(db_session)
    product = db_session.scalar(select(Product).where(Product.sku_code == "FERT-DAP-IFFCO-50"))
    location = db_session.scalar(select(Location).where(Location.district == "Barabanki"))
    assert product is not None and location is not None

    service = PriceFeedService()
    quotes = [PriceQuoteInput(sku_id=product.id, location_id=location.id, price=Decimal("1399.00"))]

    res1 = service.ingest_batch(db_session, quotes=quotes, source="simulator", idempotency_key="run:test:001")
    assert res1.duplicate_skipped is False
    assert res1.rows_in == 1
    assert res1.rows_changed == 1

    # Re-run exact same idempotency_key -> zero duplicate rows written.
    history_before = db_session.scalar(select(func.count(PriceHistory.id)))
    res2 = service.ingest_batch(db_session, quotes=quotes, source="simulator", idempotency_key="run:test:001")
    assert res2.duplicate_skipped is True
    assert res2.run_id == res1.run_id
    assert db_session.scalar(select(func.count(PriceHistory.id))) == history_before

    # Verify current price reflects the new quote.
    current = db_session.scalar(
        select(PriceCurrent).where(PriceCurrent.sku_id == product.id, PriceCurrent.location_id == location.id)
    )
    assert current is not None
    assert Decimal(str(current.price)) == Decimal("1399.00")


def test_csv_batch_ingestion_updates_prices(db_session: Session) -> None:
    """CSV loader parses sku_code + district + price and records run metadata."""
    seed_all(db_session)
    service = PriceFeedService()
    csv_payload = "sku_code,district,price\nFERT-DAP-IFFCO-50,Lucknow,1375\nFERT-UREA-IFFCO-45,Sitapur,275\n"

    result = service.ingest_csv_text(db_session, csv_payload, idempotency_key="csv:test:001")
    assert result.duplicate_skipped is False
    assert result.rows_in == 2
    assert result.status == "completed"

    run = db_session.scalar(select(PriceRun).where(PriceRun.id == result.run_id))
    assert run is not None and run.source == "csv_upload"
