from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.db.base import get_db
from app.db.models import Conversation, DeliveryRoute, DeliveryStop, Order, OrderItem, Retailer, utcnow
from app.services.transport import WhatsAppTransport, realtime_hub

router = APIRouter(prefix="/api/routes", tags=["delivery-routing"])


class RouteStatusUpdate(BaseModel):
    status: Literal["planned", "in_transit", "completed"]


@router.get("")
def list_routes(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """List dark-store delivery routes with sequenced retailer stops."""
    routes = db.scalars(
        select(DeliveryRoute)
        .options(
            selectinload(DeliveryRoute.dark_store),
            selectinload(DeliveryRoute.stops)
            .selectinload(DeliveryStop.order)
            .selectinload(Order.items)
            .selectinload(OrderItem.product),
            selectinload(DeliveryRoute.stops).selectinload(DeliveryStop.retailer),
        )
        .order_by(DeliveryRoute.id.desc())
    ).all()

    out: list[dict[str, Any]] = []
    for rt in routes:
        out.append(
            {
                "id": rt.id,
                "route_code": rt.route_code,
                "dark_store_name": rt.dark_store.name if rt.dark_store else "UP Dark Store",
                "district": rt.dark_store.district if rt.dark_store else "",
                "dispatch_slot": rt.dispatch_slot,
                "vehicle_type": rt.vehicle_type,
                "driver_name": rt.driver_name,
                "driver_phone": rt.driver_phone,
                "total_bags": rt.total_bags,
                "total_weight_kg": rt.total_weight_kg,
                "total_distance_km": rt.total_distance_km,
                "status": rt.status,
                "created_at": rt.created_at,
                "stops": [
                    {
                        "id": s.id,
                        "stop_sequence": s.stop_sequence,
                        "order_id": s.order_id,
                        "order_number": s.order.order_number if s.order else "",
                        "order_total": float(s.order.total) if s.order else 0.0,
                        "order_status": s.order.status if s.order else "",
                        "items_summary": ", ".join(
                            f"{it.product.name} × {it.qty}"
                            for it in (s.order.items if s.order else [])
                            if it.product is not None
                        ),
                        "retailer_id": s.retailer_id,
                        "shop_name": s.retailer.shop_name if s.retailer else "",
                        "phone": s.retailer.phone if s.retailer else "",
                        "pin_code": s.pin_code,
                        "distance_from_prev_km": s.distance_from_prev_km,
                        "eta_window": s.eta_window,
                        "status": s.status,
                    }
                    for s in rt.stops
                ],
            }
        )
    return out


@router.post("/{route_id}/status")
def update_route_status(
    route_id: int,
    payload: RouteStatusUpdate,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Advance route dispatch status, cascade to orders/stops, and notify retailers on WhatsApp."""
    route = db.scalar(
        select(DeliveryRoute)
        .options(selectinload(DeliveryRoute.stops).selectinload(DeliveryStop.order))
        .where(DeliveryRoute.id == route_id)
    )
    if route is None:
        raise HTTPException(status_code=404, detail="Delivery route not found")

    route.status = payload.status
    transport = WhatsAppTransport()
    for stop in route.stops:
        if payload.status == "in_transit":
            stop.status = "in_transit"
            if stop.order:
                stop.order.status = "dispatched"
        elif payload.status == "completed":
            stop.status = "delivered"
            if stop.order:
                stop.order.status = "delivered"
        else:
            stop.status = "pending"
            if stop.order:
                stop.order.status = "confirmed"

        if payload.status in {"in_transit", "completed"} and stop.order:
            retailer = db.get(Retailer, stop.retailer_id)
            conv = db.scalar(select(Conversation).where(Conversation.retailer_id == stop.retailer_id))
            if retailer and conv:
                msg = (
                    f"Order #{stop.order.order_number} dispatch ho gaya! Route: {route.route_code} ({route.vehicle_type}). Driver: {route.driver_name} ({route.driver_phone}). ETA: {stop.eta_window}."
                    if payload.status == "in_transit"
                    else f"Order #{stop.order.order_number} deliver ho gaya! Gramik se judne ke liye dhanyavaad."
                )
                conv.updated_at = utcnow()
                transport.send_text(
                    db=db,
                    conversation=conv,
                    retailer=retailer,
                    body=msg,
                    direction="outbound_bot",
                    metadata={"route_code": route.route_code, "route_status": payload.status},
                    broadcast=False,
                )

    db.commit()
    realtime_hub.broadcast_sync("route_updated", {"route_id": route.id, "status": route.status})
    return {"id": route.id, "route_code": route.route_code, "status": route.status}
