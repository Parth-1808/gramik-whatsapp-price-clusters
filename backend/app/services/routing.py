from __future__ import annotations

import math
from datetime import timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import DeliveryRoute, DeliveryStop, Location, Order, OrderItem, Product, Retailer, utcnow

DISPATCH_DRIVERS = [
    ("Sunil Kumar", "+919839551101"),
    ("Dinesh Chauhan", "+919839551102"),
    ("Manoj Yadav", "+919839551103"),
    ("Raju Nishad", "+919839551104"),
]


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculate great-circle distance in km between two UP coordinates."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)), 2)


def choose_vehicle_type(total_weight_kg: float) -> str:
    """Select optimal last-mile agri-input vehicle based on batch weight."""
    if total_weight_kg <= 300.0:
        return "E-Cart (300kg)"
    if total_weight_kg <= 1500.0:
        return "Tata Ace (1.5T)"
    return "Mahindra Bolero Pickup (2.5T)"


def current_dispatch_slot() -> str:
    """Choose next UP dark-store dispatch window using IST (UTC+5:30)."""
    ist_now = utcnow().astimezone(timezone(timedelta(hours=5, minutes=30)))
    if ist_now.hour < 11:
        return "Today 14:00-18:00"
    return "Tomorrow 07:00-11:00"


class DeliveryRoutingService:
    """Dark-store hub matching & nearest-neighbor multi-stop delivery batching."""

    def assign_order_to_route(self, db: Session, order: Order) -> DeliveryStop:
        """Assign an order to its nearest Dark Store route and re-sequence stops cleanly."""
        existing = db.scalar(select(DeliveryStop).where(DeliveryStop.order_id == order.id))
        if existing is not None:
            return existing

        retailer = db.get(Retailer, order.retailer_id)
        dark_store = self._pick_dark_store(db, order, retailer)
        order_weight = self._compute_order_weight_kg(db, order.id)

        r_lat = retailer.lat if (retailer and retailer.lat is not None) else dark_store.lat + 0.03
        r_lng = retailer.lng if (retailer and retailer.lng is not None) else dark_store.lng + 0.03
        slot = current_dispatch_slot()

        # Find an open planned route at this dark store with capacity under 2500 kg.
        open_routes = db.scalars(
            select(DeliveryRoute)
            .where(
                DeliveryRoute.dark_store_id == dark_store.id,
                DeliveryRoute.status == "planned",
                DeliveryRoute.dispatch_slot == slot,
            )
            .order_by(DeliveryRoute.id.desc())
        ).all()

        target_route: DeliveryRoute | None = None
        for r in open_routes:
            if r.total_weight_kg + order_weight <= 2500.0:
                target_route = r
                break

        if target_route is None:
            seq_num = (db.scalar(select(func.count(DeliveryRoute.id))) or 0) + 1
            store_tag = dark_store.dark_store_code.split("-")[1] if "-" in dark_store.dark_store_code else "UP"
            driver_name, driver_phone = DISPATCH_DRIVERS[(seq_num - 1) % len(DISPATCH_DRIVERS)]
            target_route = DeliveryRoute(
                route_code=f"RT-{store_tag}-{seq_num:02d}",
                dark_store_id=dark_store.id,
                dispatch_slot=slot,
                vehicle_type=choose_vehicle_type(order_weight),
                driver_name=driver_name,
                driver_phone=driver_phone,
                total_weight_kg=0.0,
                total_distance_km=0.0,
                status="planned",
                created_at=utcnow(),
            )
            db.add(target_route)
            db.flush()

        new_stop = DeliveryStop(
            route_id=target_route.id,
            order_id=order.id,
            retailer_id=order.retailer_id,
            stop_sequence=999,
            distance_from_prev_km=0.0,
            eta_window=slot,
            lat=r_lat,
            lng=r_lng,
            status="pending",
        )
        db.add(new_stop)
        db.flush()

        self._resequence_route(db, target_route, dark_store)
        return new_stop

    def _resequence_route(self, db: Session, route: DeliveryRoute, dark_store: Location) -> None:
        """Order stops via nearest-neighbor TSP from Dark Store and compute weight/distance/ETAs."""
        stops = list(
            db.scalars(select(DeliveryStop).where(DeliveryStop.route_id == route.id)).all()
        )
        if not stops:
            return

        remaining = list(stops)
        ordered: list[tuple[DeliveryStop, float]] = []
        curr_lat, curr_lng = dark_store.lat, dark_store.lng
        total_km = 0.0
        total_kg = 0.0

        while remaining:
            nearest = min(remaining, key=lambda s: haversine_km(curr_lat, curr_lng, s.lat, s.lng))
            leg_km = haversine_km(curr_lat, curr_lng, nearest.lat, nearest.lng)
            total_km += leg_km
            total_kg += self._compute_order_weight_kg(db, nearest.order_id)
            ordered.append((nearest, leg_km))
            curr_lat, curr_lng = nearest.lat, nearest.lng
            remaining.remove(nearest)

        base_hour = 14 if "14:00" in route.dispatch_slot else 7
        day_label = "Today" if "Today" in route.dispatch_slot else "Tomorrow"
        cum_minutes = 20

        for idx, (stop, leg_km) in enumerate(ordered, start=1):
            cum_minutes += int(round((leg_km / 28.0) * 60)) + 15
            eta_min_start = max(15, cum_minutes - 15)
            eta_min_end = cum_minutes + 25
            h1, m1 = divmod(base_hour * 60 + eta_min_start, 60)
            h2, m2 = divmod(base_hour * 60 + eta_min_end, 60)
            stop.stop_sequence = idx
            stop.distance_from_prev_km = leg_km
            stop.eta_window = f"{day_label} {h1:02d}:{m1:02d}-{h2:02d}:{m2:02d}"

        route.total_weight_kg = round(total_kg, 2)
        route.total_distance_km = round(total_km, 2)
        route.vehicle_type = choose_vehicle_type(total_kg)
        db.flush()

    def _pick_dark_store(self, db: Session, order: Order, retailer: Retailer | None) -> Location:
        """Select Dark Store matching retailer pin code/district or nearest coordinates."""
        locations = db.scalars(select(Location).order_by(Location.id)).all()
        if retailer and retailer.pin_code:
            for loc in locations:
                if retailer.pin_code in (loc.pin_codes or []):
                    return loc
        if retailer and retailer.district:
            for loc in locations:
                if loc.district.lower() == retailer.district.lower():
                    return loc
        loc = db.get(Location, order.location_id)
        return loc or locations[0]

    def _compute_order_weight_kg(self, db: Session, order_id: int) -> float:
        """Compute total cargo weight in kg for an order."""
        rows = db.execute(
            select(OrderItem.qty, Product.pack_weight_kg)
            .join(Product, OrderItem.sku_id == Product.id)
            .where(OrderItem.order_id == order_id)
        ).all()
        return float(sum(qty * weight for qty, weight in rows))
