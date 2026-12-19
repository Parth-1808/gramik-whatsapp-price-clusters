from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta, timezone
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.services.locks import pipeline_lock
from app.db.models import (
    Cluster,
    ClusterHistory,
    ClusterMember,
    Conversation,
    Location,
    PriceAlertLog,
    PriceCurrent,
    PriceHistory,
    Product,
    Retailer,
    RetailerCluster,
    utcnow,
)
from app.services.transport import WhatsAppTransport, realtime_hub


@dataclass(frozen=True)
class AlertDispatchSummary:
    """Summary of non-spam price alerts sent after a price run."""

    run_id: int
    clusters_evaluated: int
    clusters_triggered: int
    alerts_sent: int
    skipped_cooldown: int
    skipped_duplicate: int


def _fmt_price(val: float) -> str:
    return f"{int(round(val)):,}" if abs(val - round(val)) < 0.01 else f"{val:,.2f}"


def _fmt_ist_time(dt) -> str:
    ist = dt.astimezone(timezone(timedelta(hours=5, minutes=30)))
    return ist.strftime("%I:%M %p IST").lstrip("0")


def _as_utc(dt):
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


class AlertService:
    """M5: Threshold-triggered, non-spammy cluster price alerts with cooldown hysteresis."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def dispatch_for_run(
        self,
        db: Session,
        run_id: int,
        candidate_cluster_ids: list[int] | None = None,
        ignore_cooldown: bool = False,
    ) -> AlertDispatchSummary:
        """Send at most one Annexure A3 price alert per affected retailer for clusters crossing threshold."""
        with pipeline_lock:
            return self._dispatch_locked(
                db=db,
                run_id=run_id,
                candidate_cluster_ids=candidate_cluster_ids,
                ignore_cooldown=ignore_cooldown,
            )

    def _dispatch_locked(
        self,
        db: Session,
        run_id: int,
        candidate_cluster_ids: list[int] | None = None,
        ignore_cooldown: bool = False,
    ) -> AlertDispatchSummary:
        stmt = select(Cluster).where(Cluster.is_active.is_(True))
        if candidate_cluster_ids:
            stmt = stmt.where(Cluster.id.in_(candidate_cluster_ids))
        clusters = db.scalars(stmt).all()

        transport = WhatsAppTransport(settings=self.settings)
        now = utcnow()
        threshold = float(self.settings.alert_threshold_pct)
        emergency_threshold = max(5.0, threshold * 2.0)
        cooldown_delta = timedelta(minutes=int(self.settings.alert_cooldown_minutes))

        clusters_triggered = 0
        alerts_sent = 0
        skipped_cooldown = 0
        skipped_duplicate = 0

        products = {p.id: p for p in db.scalars(select(Product)).all()}
        locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}
        current_prices = {
            (pc.sku_id, pc.location_id): float(pc.price)
            for pc in db.scalars(select(PriceCurrent)).all()
        }
        conv_cache: dict[int, Conversation] = {
            c.retailer_id: c for c in db.scalars(select(Conversation)).all()
        }

        for cluster in clusters:
            members = db.scalars(
                select(ClusterMember).where(ClusterMember.cluster_id == cluster.id)
            ).all()
            if not members:
                continue

            new_avg = float(cluster.avg_price)
            baseline_avg = self._get_baseline_avg(db, cluster.id, current_run_id=run_id, members=members)
            if baseline_avg is None or baseline_avg <= 0:
                continue

            delta_pct = ((new_avg - baseline_avg) / baseline_avg) * 100.0
            if abs(delta_pct) < threshold:
                continue

            # Hysteresis / anti-flapping cooldown check unless emergency shock occurs.
            last_alert = db.scalar(
                select(PriceAlertLog)
                .where(PriceAlertLog.cluster_id == cluster.id)
                .order_by(PriceAlertLog.id.desc())
            )
            if (
                not ignore_cooldown
                and last_alert is not None
                and cooldown_delta.total_seconds() > 0
                and (_as_utc(now) - _as_utc(last_alert.sent_at)) < cooldown_delta
                and abs(delta_pct) < emergency_threshold
            ):
                skipped_cooldown += 1
                continue

            subscriptions = db.scalars(
                select(RetailerCluster).where(RetailerCluster.cluster_id == cluster.id)
            ).all()
            if not subscriptions:
                continue

            clusters_triggered += 1
            for sub in subscriptions:
                already_sent = db.scalar(
                    select(PriceAlertLog).where(
                        PriceAlertLog.run_id == run_id,
                        PriceAlertLog.cluster_id == cluster.id,
                        PriceAlertLog.retailer_id == sub.retailer_id,
                    )
                )
                if already_sent is not None:
                    skipped_duplicate += 1
                    continue

                retailer = db.get(Retailer, sub.retailer_id)
                if retailer is None:
                    continue

                # Pick member matching retailer's district first, else cluster's first member.
                rep_member = next(
                    (
                        m
                        for m in members
                        if locations.get(m.location_id)
                        and locations[m.location_id].district.lower() == retailer.district.lower()
                    ),
                    members[0],
                )
                rep_prod = products.get(rep_member.sku_id)
                rep_loc = locations.get(rep_member.location_id)
                if rep_prod is None or rep_loc is None:
                    continue

                new_px = current_prices.get((rep_prod.id, rep_loc.id), new_avg)
                old_px = self._get_previous_member_price(db, rep_prod.id, rep_loc.id, run_id) or baseline_avg
                diff = new_px - old_px
                sign = "+" if diff >= 0 else "-"
                diff_str = f"{sign}Rs. {_fmt_price(abs(diff))}"

                if retailer.language == "en":
                    alert_body = (
                        f"Rate update - {cluster.label}\n"
                        f"{rep_prod.name}: Rs. {_fmt_price(old_px)} -> Rs. {_fmt_price(new_px)} ({diff_str})\n"
                        f"Updated: {_fmt_ist_time(now)}\n"
                        f"1. Order now 2. Talk to agent"
                    )
                else:
                    alert_body = (
                        f"Rate update - {cluster.label}\n"
                        f"{rep_prod.name}: Rs. {_fmt_price(old_px)} -> Rs. {_fmt_price(new_px)} ({diff_str})\n"
                        f"Updated: {_fmt_ist_time(now)}\n"
                        f"1. Order karein 2. Agent se baat karein"
                    )

                conversation = conv_cache.get(retailer.id) or db.scalar(
                    select(Conversation).where(Conversation.retailer_id == retailer.id)
                )
                if conversation is None:
                    conversation = Conversation(
                        retailer_id=retailer.id,
                        state="PRICE_ALERT_SENT",
                        context_json={},
                        updated_at=now,
                    )
                    db.add(conversation)
                    db.flush()
                conv_cache[retailer.id] = conversation

                # Never hijack a retailer currently chatting with a human or mid-cart checkout.
                if conversation.state in {"NEW", "IDLE", "VIEWING_RATE", "PRICE_ALERT_SENT"}:
                    ctx = dict(conversation.context_json or {})
                    ctx.update(
                        {
                            "active_sku_id": rep_prod.id,
                            "active_location_id": rep_loc.id,
                            "active_cluster_id": cluster.id,
                            "alert_sku_id": rep_prod.id,
                            "alert_location_id": rep_loc.id,
                            "alert_cluster_id": cluster.id,
                        }
                    )
                    conversation.state = "PRICE_ALERT_SENT"
                    conversation.context_json = ctx
                    conversation.cluster_id = cluster.id
                    conversation.updated_at = now

                delivery = transport.send_text(
                    db=db,
                    conversation=conversation,
                    retailer=retailer,
                    body=alert_body,
                    direction="outbound_alert",
                    metadata={
                        "cluster_id": cluster.id,
                        "sku_id": rep_prod.id,
                        "location_id": rep_loc.id,
                        "delta_pct": round(delta_pct, 2),
                    },
                )
                db.add(
                    PriceAlertLog(
                        run_id=run_id,
                        cluster_id=cluster.id,
                        retailer_id=retailer.id,
                        old_avg_price=Decimal(f"{baseline_avg:.2f}"),
                        new_avg_price=Decimal(f"{new_avg:.2f}"),
                        delta_pct=round(delta_pct, 2),
                        message_id=delivery.message_id,
                        sent_at=now,
                    )
                )
                alerts_sent += 1

        db.commit()
        if alerts_sent > 0:
            realtime_hub.broadcast_sync(
                "alerts_dispatched",
                {"run_id": run_id, "alerts_sent": alerts_sent, "clusters_triggered": clusters_triggered},
            )
        return AlertDispatchSummary(
            run_id=run_id,
            clusters_evaluated=len(clusters),
            clusters_triggered=clusters_triggered,
            alerts_sent=alerts_sent,
            skipped_cooldown=skipped_cooldown,
            skipped_duplicate=skipped_duplicate,
        )

    def _get_baseline_avg(
        self,
        db: Session,
        cluster_id: int,
        current_run_id: int,
        members: list[ClusterMember] | None = None,
    ) -> float | None:
        """Compare against last alerted price, prior cluster snapshot, or member previous prices."""
        last_alert = db.scalar(
            select(PriceAlertLog)
            .where(PriceAlertLog.cluster_id == cluster_id, PriceAlertLog.run_id < current_run_id)
            .order_by(PriceAlertLog.id.desc())
        )
        if last_alert is not None:
            return float(last_alert.new_avg_price)

        prev_hist = db.scalar(
            select(ClusterHistory)
            .where(ClusterHistory.cluster_id == cluster_id, ClusterHistory.run_id < current_run_id)
            .order_by(ClusterHistory.run_id.desc())
        )
        if prev_hist is not None:
            return float(prev_hist.avg_price)

        # Newly split/created cluster: infer baseline from its members' previous prices.
        if members:
            prev_prices = [
                px
                for m in members
                if (px := self._get_previous_member_price(db, m.sku_id, m.location_id, current_run_id)) is not None
            ]
            if prev_prices:
                return sum(prev_prices) / len(prev_prices)
        return None

    def _get_previous_member_price(
        self,
        db: Session,
        sku_id: int,
        location_id: int,
        current_run_id: int,
    ) -> float | None:
        row = db.scalar(
            select(PriceHistory)
            .where(
                PriceHistory.sku_id == sku_id,
                PriceHistory.location_id == location_id,
                PriceHistory.run_id < current_run_id,
            )
            .order_by(PriceHistory.run_id.desc())
        )
        return float(row.price) if row is not None else None
