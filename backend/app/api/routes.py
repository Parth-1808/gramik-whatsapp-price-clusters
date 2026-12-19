from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import (
    DeliveryRoute,
    DeliveryStop,
    Location,
    Order,
    OrderItem,
    PaymentTransaction,
    Product,
    Retailer,
)
from app.services.transport import realtime_hub

router = APIRouter(prefix="/api", tags=["orders-and-routing"])


class RouteStatusUpdate(BaseModel):
    status: str


@router.get("/routes")
def list_delivery_routes(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Return dark-store dispatch routes with ordered stops, weights, and ETAs."""
    routes = db.scalars(select(DeliveryRoute).order_by(DeliveryRoute.id.desc())).all()
    if not routes:
        return []

    locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}
    retailers = {r.id: r for r in db.scalars(select(Retailer)).all()}
    orders = {o.id: o for o in db.scalars(select(Order)).all()}
    products = {p.id: p for p in db.scalars(select(Product)).all()}

    order_items_map: dict[int, list[OrderItem]] = {}
    for item in db.scalars(select(OrderItem)).all():
        order_items_map.setdefault(item.order_id, []).append(item)

    out: list[dict[str, Any]] = []
    for route in routes:
        store = locations.get(route.dark_store_id)
        stops_data: list[dict[str, Any]] = []
        for stop in route.stops:
            order = orders.get(stop.order_id)
            ret = retailers.get(stop.retailer_id)
            items = order_items_map.get(stop.order_id, [])
            weight_kg = sum(it.qty * (products[it.sku_id].pack_weight_kg if it.sku_id in products else 1.0) for it in items)
            item_summary = ", ".join(
                f"{products[it.sku_id].name if it.sku_id in products else it.sku_id} x {it.qty}"
                for it in items
            )
            stops_data.append(
                {
                    "id": stop.id,
                    "stop_sequence": stop.stop_sequence,
                    "order_id": stop.order_id,
                    "order_number": order.order_number if order else f"#{stop.order_id}",
                    "payment_status": order.payment_status if order else "unknown",
                    "order_total": float(order.total) if order else 0.0,
                    "items_summary": item_summary,
                    "weight_kg": round(weight_kg, 2),
                    "retailer_id": stop.retailer_id,
                    "shop_name": ret.shop_name if ret else "",
                    "pin_code": ret.pin_code if ret else "",
                    "district": ret.district if ret else "",
                    "distance_from_prev_km": stop.distance_from_prev_km,
                    "eta_window": stop.eta_window,
                    "lat": stop.lat,
                    "lng": stop.lng,
                    "status": stop.status,
                }
            )

        out.append(
            {
                "id": route.id,
                "route_code": route.route_code,
                "dispatch_slot": route.dispatch_slot,
                "vehicle_type": route.vehicle_type,
                "driver_name": route.driver_name,
                "driver_phone": route.driver_phone,
                "total_weight_kg": route.total_weight_kg,
                "total_distance_km": route.total_distance_km,
                "status": route.status,
                "created_at": route.created_at,
                "dark_store": (
                    {
                        "id": store.id,
                        "name": store.name,
                        "district": store.district,
                        "dark_store_code": store.dark_store_code,
                        "lat": store.lat,
                        "lng": store.lng,
                    }
                    if store
                    else None
                ),
                "stops": stops_data,
            }
        )
    return out


@router.post("/routes/{route_id}/status")
def update_route_status(
    route_id: int,
    req: RouteStatusUpdate,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Update dispatch route lifecycle (planned -> in_transit -> completed)."""
    if req.status not in {"planned", "in_transit", "completed"}:
        raise HTTPException(status_code=400, detail="Invalid route status")
    route = db.get(DeliveryRoute, route_id)
    if route is None:
        raise HTTPException(status_code=404, detail="Route not found")

    route.status = req.status
    for stop in route.stops:
        order = db.get(Order, stop.order_id)
        if req.status == "in_transit":
            if order is not None and order.status != "cancelled":
                order.status = "dispatched"
        elif req.status == "completed":
            stop.status = "delivered"
            if order is not None and order.status != "cancelled":
                order.status = "delivered"
    db.commit()
    realtime_hub.broadcast_sync("route_updated", {"route_id": route.id, "status": route.status})
    return {"id": route.id, "route_code": route.route_code, "status": route.status}


@router.get("/orders")
def list_orders(
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    """List recent orders with payment UTR status and delivery route metadata."""
    orders = db.scalars(select(Order).order_by(Order.id.desc()).limit(limit)).all()
    if not orders:
        return []

    retailers = {r.id: r for r in db.scalars(select(Retailer)).all()}
    products = {p.id: p for p in db.scalars(select(Product)).all()}
    payments = {
        pt.order_id: pt
        for pt in db.scalars(select(PaymentTransaction).order_by(PaymentTransaction.id.asc())).all()
    }
    stops = {st.order_id: st for st in db.scalars(select(DeliveryStop)).all()}
    routes = {rt.id: rt for rt in db.scalars(select(DeliveryRoute)).all()}

    out: list[dict[str, Any]] = []
    for order in orders:
        ret = retailers.get(order.retailer_id)
        pt = payments.get(order.id)
        stop = stops.get(order.id)
        route = routes.get(stop.route_id) if stop else None
        out.append(
            {
                "id": order.id,
                "order_number": order.order_number,
                "retailer_id": order.retailer_id,
                "shop_name": ret.shop_name if ret else "",
                "district": ret.district if ret else "",
                "status": order.status,
                "payment_status": order.payment_status,
                "utr_number": pt.utr_number if pt else None,
                "payment_id": pt.id if pt else None,
                "total": float(order.total),
                "route_code": route.route_code if route else None,
                "eta_window": stop.eta_window if stop else None,
                "items": [
                    {
                        "sku_id": it.sku_id,
                        "sku_name": products[it.sku_id].name if it.sku_id in products else str(it.sku_id),
                        "qty": it.qty,
                        "unit_price": float(it.unit_price),
                    }
                    for it in order.items
                ],
                "created_at": order.created_at,
            }
        )
    return out
