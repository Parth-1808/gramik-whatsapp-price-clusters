from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Location, PriceCurrent, PriceHistory, Product
from app.schemas.api import LocationOut, PriceHistoryPointOut, ProductPriceOut

router = APIRouter(prefix="/api/catalog", tags=["catalog"])


@router.get("/locations", response_model=list[LocationOut])
def list_locations(db: Session = Depends(get_db)) -> list[LocationOut]:
    """Return all UP district dark stores."""
    locations = db.scalars(select(Location).order_by(Location.id)).all()
    return [
        LocationOut(
            id=loc.id,
            name=loc.name,
            district=loc.district,
            state=loc.state,
            dark_store_code=loc.dark_store_code,
            pin_codes=list(loc.pin_codes or []),
            lat=loc.lat,
            lng=loc.lng,
        )
        for loc in locations
    ]


@router.get("/products")
def list_products(
    category: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Return catalog SKUs with metadata and aliases."""
    stmt = select(Product).order_by(Product.id)
    if category:
        stmt = stmt.where(Product.category == category)
    products = db.scalars(stmt).all()
    return [
        {
            "id": p.id,
            "sku_code": p.sku_code,
            "name": p.name,
            "aliases": list(p.aliases or []),
            "category": p.category,
            "brand": p.brand,
            "pack_size": p.pack_size,
            "unit": p.unit,
            "pack_weight_kg": p.pack_weight_kg,
            "comparable_group": p.comparable_group,
            "base_price": float(p.base_price),
            "stock_status": p.stock_status,
        }
        for p in products
    ]


@router.get("/prices/current", response_model=list[ProductPriceOut])
def list_current_prices(
    district: str | None = Query(default=None),
    category: str | None = Query(default=None),
    sku_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
) -> list[ProductPriceOut]:
    """Return latest live prices across SKUs and UP dark stores."""
    stmt = (
        select(PriceCurrent, Product, Location)
        .join(Product, PriceCurrent.sku_id == Product.id)
        .join(Location, PriceCurrent.location_id == Location.id)
        .order_by(Product.id, Location.id)
    )
    if district:
        stmt = stmt.where(Location.district == district)
    if category:
        stmt = stmt.where(Product.category == category)
    if sku_id is not None:
        stmt = stmt.where(Product.id == sku_id)

    rows = db.execute(stmt).all()
    return [
        ProductPriceOut(
            sku_id=prod.id,
            sku_code=prod.sku_code,
            name=prod.name,
            category=prod.category,
            brand=prod.brand,
            pack_size=prod.pack_size,
            unit=prod.unit,
            comparable_group=prod.comparable_group,
            stock_status=prod.stock_status,
            location_id=loc.id,
            district=loc.district,
            dark_store_code=loc.dark_store_code,
            price=float(pc.price),
            updated_at=pc.updated_at,
        )
        for pc, prod, loc in rows
    ]


@router.get("/prices/history", response_model=list[PriceHistoryPointOut])
def get_price_history(
    sku_id: int = Query(...),
    location_id: int = Query(...),
    limit: int = Query(default=48, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[PriceHistoryPointOut]:
    """Return time-ordered price history for a SKU-location pair."""
    rows = db.scalars(
        select(PriceHistory)
        .where(PriceHistory.sku_id == sku_id, PriceHistory.location_id == location_id)
        .order_by(PriceHistory.recorded_at.desc())
        .limit(limit)
    ).all()
    return [
        PriceHistoryPointOut(
            run_id=row.run_id,
            price=float(row.price),
            recorded_at=row.recorded_at,
        )
        for row in reversed(rows)
    ]
