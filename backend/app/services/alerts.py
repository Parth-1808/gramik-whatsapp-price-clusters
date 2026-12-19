from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import timedelta, timezone
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import (
    Cluster,
    ClusterHistory,
    ClusterMember,
    Conversation,
    Location,
    Message,
    PriceAlertLog,
    PriceCurrent,
    PriceHistory,
    Product,
    Retailer,
    RetailerCluster,
    utcnow,
)
from app.services.locks import pipeline_lock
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
    alerted_retailer_ids: list[int] = field(default_factory=list)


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
        if not clusters:
            return AlertDispatchSummary(
                run_id=run_id,
                clusters_evaluated=0,
                clusters_triggered=0,
                alerts_sent=0,
                skipped_cooldown=0,
                skipped_duplicate=0,
            )

        transport = WhatsAppTransport(settings=self.settings)
        now = utcnow()
        threshold = float(self.settings.alert_threshold_pct)
        emergency_threshold = max(5.0, threshold * 2.0)
        cooldown_delta = timedelta(minutes=int(self.settings.alert_cooldown_minutes))

        cluster_ids = [c.id for c in clusters]
        products = {p.id: p for p in db.scalars(select(Product)).all()}
        locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}
        current_prices = {
            (pc.sku_id, pc.location_id): float(pc.price)
            for pc in db.scalars(select(PriceCurrent)).all()
        }
        conv_cache: dict[int, Conversation] = {
            c.retailer_id: c for c in db.scalars(select(Conversation)).all()
        }
        retailers_map: dict[int, Retailer] = {
            r.id: r for r in db.scalars(select(Retailer)).all()
        }

        members_by_cluster: dict[int, list[ClusterMember]] = defaultdict(list)
        member_sku_ids: set[int] = set()
        for cm in db.scalars(select(ClusterMember).where(ClusterMember.cluster_id.in_(cluster_ids))).all():
            members_by_cluster[cm.cluster_id].append(cm)
            member_sku_ids.add(cm.sku_id)

        subs_by_cluster: dict[int, list[RetailerCluster]] = defaultdict(list)
        for sub in db.scalars(select(RetailerCluster).where(RetailerCluster.cluster_id.in_(cluster_ids))).all():
            subs_by_cluster[sub.cluster_id].append(sub)

        last_alert_any: dict[int, PriceAlertLog] = {}
        last_alert_before_run: dict[int, PriceAlertLog] = {}
        for alert_row in db.scalars(
            select(PriceAlertLog)
            .where(PriceAlertLog.cluster_id.in_(cluster_ids))
            .order_by(PriceAlertLog.id.desc())
        ).all():
            if alert_row.cluster_id not in last_alert_any:
                last_alert_any[alert_row.cluster_id] = alert_row
            if alert_row.run_id < run_id and alert_row.cluster_id not in last_alert_before_run:
                last_alert_before_run[alert_row.cluster_id] = alert_row

        prev_hist_by_cluster: dict[int, ClusterHistory] = {}
        for ch_row in db.scalars(
            select(ClusterHistory)
            .where(ClusterHistory.cluster_id.in_(cluster_ids), ClusterHistory.run_id < run_id)
            .order_by(ClusterHistory.run_id.desc())
        ).all():
            if ch_row.cluster_id not in prev_hist_by_cluster:
                prev_hist_by_cluster[ch_row.cluster_id] = ch_row

        sent_pairs_for_run: set[tuple[int, int]] = set(
            db.execute(
                select(PriceAlertLog.cluster_id, PriceAlertLog.retailer_id).where(PriceAlertLog.run_id == run_id)
            ).all()
        )

        # Preload latest prior price per (sku_id, location_id) across recent runs in 1 query.
        prev_price_map: dict[tuple[int, int], float] = {}
        if member_sku_ids:
            hist_stmt = (
                select(PriceHistory.sku_id, PriceHistory.location_id, PriceHistory.price)
                .where(
                    PriceHistory.sku_id.in_(member_sku_ids),
                    PriceHistory.run_id < run_id,
                    PriceHistory.run_id >= max(1, run_id - 20),
                )
                .order_by(PriceHistory.run_id.desc(), PriceHistory.id.desc())
            )
            for s_id, l_id, px in db.execute(hist_stmt).all():
                if (s_id, l_id) not in prev_price_map:
                    prev_price_map[(s_id, l_id)] = float(px)

        clusters_triggered = 0
        skipped_cooldown = 0
        skipped_duplicate = 0

        # Pass 1: filter triggered clusters & ensure Conversation rows exist before flushing once.
        pending_items: list[tuple[Cluster, Retailer, Product, Location, float, float, float, float, float]] = []
        created_new_convs = False

        for cluster in clusters:
            members = members_by_cluster.get(cluster.id, [])
            if not members:
                continue

            new_avg = float(cluster.avg_price)
            baseline_avg = self._resolve_baseline_avg(
                db=db,
                cluster_id=cluster.id,
                current_run_id=run_id,
                members=members,
                last_alert_before=last_alert_before_run.get(cluster.id),
                prev_hist=prev_hist_by_cluster.get(cluster.id),
                prev_price_map=prev_price_map,
            )
            if baseline_avg is None or baseline_avg <= 0:
                continue

            delta_pct = ((new_avg - baseline_avg) / baseline_avg) * 100.0
            if abs(delta_pct) < threshold:
                continue

            # Hysteresis / anti-flapping cooldown check unless emergency shock occurs.
            last_alert = last_alert_any.get(cluster.id)
            if (
                not ignore_cooldown
                and last_alert is not None
                and cooldown_delta.total_seconds() > 0
                and (_as_utc(now) - _as_utc(last_alert.sent_at)) < cooldown_delta
                and abs(delta_pct) < emergency_threshold
            ):
                skipped_cooldown += 1
                continue

            subscriptions = subs_by_cluster.get(cluster.id, [])
            if not subscriptions:
                continue

            clusters_triggered += 1
            for sub in subscriptions:
                pair = (cluster.id, sub.retailer_id)
                if pair in sent_pairs_for_run:
                    skipped_duplicate += 1
                    continue

                retailer = retailers_map.get(sub.retailer_id)
                if retailer is None:
                    continue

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
                old_px = prev_price_map.get((rep_prod.id, rep_loc.id))
                if old_px is None:
                    old_px = self._get_previous_member_price(db, rep_prod.id, rep_loc.id, run_id) or baseline_avg
                    prev_price_map[(rep_prod.id, rep_loc.id)] = old_px

                if retailer.id not in conv_cache:
                    conv = Conversation(
                        retailer_id=retailer.id,
                        state="PRICE_ALERT_SENT",
                        context_json={},
                        updated_at=now,
                    )
                    db.add(conv)
                    conv_cache[retailer.id] = conv
                    created_new_convs = True

                sent_pairs_for_run.add(pair)
                pending_items.append(
                    (cluster, retailer, rep_prod, rep_loc, baseline_avg, new_avg, delta_pct, old_px, new_px)
                )

        if created_new_convs:
            db.flush()

        # Pass 2: create outbound alert messages in batch, flush once, then log & broadcast.
        pending_logs: list[tuple[int, int, float, float, float, Conversation, Retailer, Message]] = []
        for cluster, retailer, rep_prod, rep_loc, baseline_avg, new_avg, delta_pct, old_px, new_px in pending_items:
            diff = new_px - old_px
            sign = "+" if diff >= 0 else "-"
            diff_str = f"{sign}Rs. {_fmt_price(abs(diff))}"

            if retailer.language == "en":
                alert_body = (
                    f"Rate update - {cluster.label}\n"
                    f"{rep_prod.name}: Rs. {_fmt_price(old_px)} → Rs. {_fmt_price(new_px)} ({diff_str})\n"
                    f"Updated: {_fmt_ist_time(now)}\n"
                    f"1. Order now 2. Talk to agent"
                )
            else:
                alert_body = (
                    f"Rate update - {cluster.label}\n"
                    f"{rep_prod.name}: Rs. {_fmt_price(old_px)} → Rs. {_fmt_price(new_px)} ({diff_str})\n"
                    f"Updated: {_fmt_ist_time(now)}\n"
                    f"1. Order karein 2. Agent se baat karein"
                )

            conversation = conv_cache[retailer.id]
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
                auto_flush=False,
                broadcast=False,
            )
            if delivery.message is not None:
                pending_logs.append(
                    (cluster.id, retailer.id, baseline_avg, new_avg, delta_pct, conversation, retailer, delivery.message)
                )

        if pending_logs:
            db.flush()
            db.add_all(
                [
                    PriceAlertLog(
                        run_id=run_id,
                        cluster_id=c_id,
                        retailer_id=r_id,
                        old_avg_price=Decimal(f"{b_avg:.2f}"),
                        new_avg_price=Decimal(f"{n_avg:.2f}"),
                        delta_pct=round(d_pct, 2),
                        message_id=msg.id,
                        sent_at=now,
                    )
                    for c_id, r_id, b_avg, n_avg, d_pct, _, _, msg in pending_logs
                ]
            )

        db.commit()
        alerts_sent = len(pending_logs)
        alerted_retailer_ids = sorted({r_id for _, r_id, *_ in pending_logs})
        if alerts_sent > 0:
            realtime_hub.broadcast_sync(
                "alerts_dispatched",
                {
                    "run_id": run_id,
                    "alerts_sent": alerts_sent,
                    "clusters_triggered": clusters_triggered,
                    "retailer_ids": alerted_retailer_ids,
                },
            )

        return AlertDispatchSummary(
            run_id=run_id,
            clusters_evaluated=len(clusters),
            clusters_triggered=clusters_triggered,
            alerts_sent=alerts_sent,
            skipped_cooldown=skipped_cooldown,
            skipped_duplicate=skipped_duplicate,
            alerted_retailer_ids=alerted_retailer_ids,
        )

    def _resolve_baseline_avg(
        self,
        db: Session,
        cluster_id: int,
        current_run_id: int,
        members: list[ClusterMember],
        last_alert_before: PriceAlertLog | None,
        prev_hist: ClusterHistory | None,
        prev_price_map: dict[tuple[int, int], float],
    ) -> float | None:
        """Compare against last alerted price, prior cluster snapshot, or member previous prices."""
        if last_alert_before is not None:
            return float(last_alert_before.new_avg_price)
        if prev_hist is not None:
            return float(prev_hist.avg_price)
        prev_prices: list[float] = []
        for m in members:
            px = prev_price_map.get((m.sku_id, m.location_id))
            if px is None:
                px = self._get_previous_member_price(db, m.sku_id, m.location_id, current_run_id)
                if px is not None:
                    prev_price_map[(m.sku_id, m.location_id)] = px
            if px is not None:
                prev_prices.append(px)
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
