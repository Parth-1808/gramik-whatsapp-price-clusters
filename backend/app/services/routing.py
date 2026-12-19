from __future__ import annotations

import hashlib
import math

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.db.models import DeliveryRoute, DeliveryStop, Location, Order, OrderItem, Retailer, utcnow

# Reference coordinates for Gramik's 4 UP dark stores (no DB column bloat needed).
HUB_COORDS: dict[str, tuple[float, float]] = {
    "Barabanki": (26.9261, 81.1912),
    "Lucknow": (26.8467, 80.9462),
    "Sitapur": (27.5680, 80.6790),
    "Hardoi": (27.3945, 80.1311),
}

HUB_DRIVERS: dict[str, tuple[str, str]] = {
    "Barabanki": ("Suresh Maurya", "+919839200101"),
    "Lucknow": ("Ramesh Yadav", "+919839200102"),
    "Sitapur": ("Vikram Singh", "+919839200103"),
    "Hardoi": ("Dinesh Pal", "+919839200104"),
}


def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)), 1)


def _coords_for_retailer(district: str, pin_code: str, retailer_id: int) -> tuple[float, float]:
    """Derive stable local stop coordinates within ~2–14 km of the district dark store."""
    base_lat, base_lng = HUB_COORDS.get(district, (26.8467, 80.9462))
    digest = hashlib.sha256(f"{pin_code}:{retailer_id}".encode()).digest()
    dlat = ((digest[0] / 255.0) - 0.5) * 0.14
    dlng = ((digest[1] / 255.0) - 0.5) * 0.14
    return (round(base_lat + dlat, 5), round(base_lng + dlng, 5))


def _item_weight_kg(pack_size: float, unit: str, qty: int) -> float:
    u = unit.lower()
    if u in {"kg", "l"}:
        unit_kg = pack_size
    elif u in {"g", "ml"}:
        unit_kg = pack_size / 1000.0
    else:
        unit_kg = 1.0
    return round(unit_kg * qty, 1)


def _pick_vehicle(total_weight_kg: float) -> str:
    if total_weight_kg <= 300:
        return "E-Rickshaw (300kg)"
    if total_weight_kg <= 800:
        return "Mini Pickup (800kg)"
    if total_weight_kg <= 1800:
        return "Tata Ace (1.8T)"
    return "Eicher Truck (3.5T)"


def _eta_window_for_stop(stop_seq: int) -> str:
    slots = [
        "Today 3:00–4:30 PM",
        "Today 4:30–6:00 PM",
        "Today 6:00–7:30 PM",
        "Tomorrow 8:30–10:00 AM",
        "Tomorrow 10:00–11:30 AM",
    ]
    return slots[min(stop_seq - 1, len(slots) - 1)]


class DeliveryRoutingService:
    """Batch approved orders per UP dark store into nearest-neighbor multi-stop routes."""

    def assign_order_to_route(self, db: Session, order: Order) -> DeliveryStop:
        """Assign an approved order to an open planned route for its dark store (idempotent)."""
        existing = db.scalar(select(DeliveryStop).where(DeliveryStop.order_id == order.id))
        if existing is not None:
            return existing

        store = db.get(Location, order.location_id)
        retailer = db.get(Retailer, order.retailer_id)
        district = store.district if store else (retailer.district if retailer else "Barabanki")
        hub_code = store.dark_store_code.split("-")[1] if (store and "-" in store.dark_store_code) else "UP"

        route = db.scalar(
            select(DeliveryRoute)
            .where(DeliveryRoute.dark_store_id == order.location_id, DeliveryRoute.status == "planned")
            .order_by(DeliveryRoute.id.desc())
        )
        if route is None:
            seq = (db.scalar(select(func.count(DeliveryRoute.id))) or 0) + 1
            code = f"RT-{hub_code}-{seq:03d}"
            while db.scalar(select(DeliveryRoute).where(DeliveryRoute.route_code == code)) is not None:
                seq += 1
                code = f"RT-{hub_code}-{seq:03d}"
            driver_name, driver_phone = HUB_DRIVERS.get(district, ("Gramik Driver", "+919839200100"))
            route = DeliveryRoute(
                route_code=code,
                dark_store_id=order.location_id,
                dispatch_slot="Same-Day Evening Wave",
                vehicle_type="E-Rickshaw (300kg)",
                driver_name=driver_name,
                driver_phone=driver_phone,
                total_bags=0,
                total_weight_kg=0.0,
                total_distance_km=0.0,
                status="planned",
                created_at=utcnow(),
            )
            db.add(route)
            db.flush()

        stop = DeliveryStop(
            route_id=route.id,
            order_id=order.id,
            retailer_id=order.retailer_id,
            stop_sequence=1,
            pin_code=retailer.pin_code if retailer else "",
            distance_from_prev_km=0.0,
            eta_window="Today 3:00–4:30 PM",
            status="pending",
        )
        db.add(stop)
        db.flush()

        self.recompute_route_metrics(db, route.id)
        db.refresh(stop)
        return stop

    def recompute_route_metrics(self, db: Session, route_id: int) -> None:
        """Order stops via greedy nearest-neighbor from dark store and refresh vehicle/distance."""
        route = db.scalar(
            select(DeliveryRoute)
            .options(
                selectinload(DeliveryRoute.dark_store),
                selectinload(DeliveryRoute.stops).selectinload(DeliveryStop.order).selectinload(Order.items).selectinload(OrderItem.product),
                selectinload(DeliveryRoute.stops).selectinload(DeliveryStop.retailer),
            )
            .where(DeliveryRoute.id == route_id)
        )
        if route is None or not route.stops:
            return

        district = route.dark_store.district if route.dark_store else "Barabanki"
        cur_lat, cur_lng = HUB_COORDS.get(district, (26.8467, 80.9462))

        remaining = list(route.stops)
        ordered: list[tuple[DeliveryStop, float]] = []
        total_dist = 0.0
        total_bags = 0
        total_kg = 0.0

        for stop in remaining:
            if stop.order:
                for it in stop.order.items:
                    total_bags += int(it.qty)
                    if it.product:
                        total_kg += _item_weight_kg(it.product.pack_size, it.product.unit, it.qty)

        while remaining:
            def _dist(s: DeliveryStop) -> float:
                slat, slng = _coords_for_retailer(district, s.pin_code, s.retailer_id)
                return _haversine_km(cur_lat, cur_lng, slat, slng)

            nearest = min(remaining, key=_dist)
            leg_km = max(1.2, _dist(nearest))
            total_dist += leg_km
            cur_lat, cur_lng = _coords_for_retailer(district, nearest.pin_code, nearest.retailer_id)
            ordered.append((nearest, round(leg_km, 1)))
            remaining.remove(nearest)

        for idx, (stop, leg_km) in enumerate(ordered, start=1):
            stop.stop_sequence = idx
            stop.distance_from_prev_km = leg_km
            stop.eta_window = _eta_window_for_stop(idx)

        route.total_bags = total_bags
        route.total_weight_kg = round(total_kg, 1)
        route.total_distance_km = round(total_dist, 1)
        route.vehicle_type = _pick_vehicle(total_kg)
        db.flush()
