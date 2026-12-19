from __future__ import annotations

from collections import defaultdict
from datetime import timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import (
    Agent,
    Cluster,
    ClusterHistory,
    ClusterMember,
    Conversation,
    DeliveryRoute,
    DeliveryStop,
    Location,
    Message,
    Order,
    PaymentTransaction,
    PriceCurrent,
    PriceLock,
    Product,
    Retailer,
    RetailerCluster,
    utcnow,
)
from app.services.routing import DeliveryRoutingService
from app.services.transport import WhatsAppTransport, realtime_hub

router = APIRouter(prefix="/api/console", tags=["agent-console"])


def _as_utc(dt):
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


class AgentReplyRequest(BaseModel):
    agent_id: int
    body: str = Field(min_length=1, max_length=2000)


class VerifyPaymentRequest(BaseModel):
    agent_id: int
    approved: bool = True
    notes: str = ""


@router.get("/agents")
def list_agents(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """List human sales agents with active queue load and owned cluster count."""
    agents = db.scalars(select(Agent).order_by(Agent.id)).all()
    queue_counts = dict(
        db.execute(
            select(Conversation.agent_id, func.count(Conversation.id))
            .where(Conversation.state == "HUMAN_HANDOVER", Conversation.agent_id.is_not(None))
            .group_by(Conversation.agent_id)
        ).all()
    )
    cluster_counts = dict(
        db.execute(
            select(Cluster.agent_id, func.count(Cluster.id))
            .where(Cluster.is_active.is_(True))
            .group_by(Cluster.agent_id)
        ).all()
    )
    return [
        {
            "id": a.id,
            "name": a.name,
            "phone": a.phone,
            "email": a.email,
            "active": a.active,
            "max_concurrent_chats": a.max_concurrent_chats,
            "primary_districts": list(a.primary_districts or []),
            "active_queue_count": int(queue_counts.get(a.id, 0)),
            "owned_clusters_count": int(cluster_counts.get(a.id, 0)),
        }
        for a in agents
    ]


@router.get("/queue")
def get_agent_queue(
    agent_id: int | None = Query(default=None),
    include_all_active: bool = Query(default=False),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    """Return handover chats with live cluster prices, 24h trends, price locks, and pending UTRs."""
    stmt = select(Conversation).order_by(Conversation.updated_at.desc())
    if include_all_active:
        stmt = stmt.where(Conversation.state.in_(["HUMAN_HANDOVER", "AWAITING_UTR", "PRICE_ALERT_SENT"]))
    else:
        stmt = stmt.where(Conversation.state == "HUMAN_HANDOVER")
    if agent_id is not None:
        stmt = stmt.where(Conversation.agent_id == agent_id)

    convs = db.scalars(stmt).all()
    if not convs:
        return []

    conv_ids = [c.id for c in convs]
    retailer_ids = list({c.retailer_id for c in convs})
    now = utcnow()

    agents = {a.id: a for a in db.scalars(select(Agent)).all()}
    products = {p.id: p for p in db.scalars(select(Product)).all()}
    locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}
    prices = {(pc.sku_id, pc.location_id): float(pc.price) for pc in db.scalars(select(PriceCurrent)).all()}
    retailers = {
        r.id: r for r in db.scalars(select(Retailer).where(Retailer.id.in_(retailer_ids))).all()
    }

    # Bulk-load clusters and map active fallback cluster per retailer when conv.cluster_id is stale/inactive.
    all_clusters = {c.id: c for c in db.scalars(select(Cluster)).all()}
    active_cluster_by_retailer: dict[int, int] = {}
    for rc in db.scalars(
        select(RetailerCluster).where(RetailerCluster.retailer_id.in_(retailer_ids))
    ).all():
        cl = all_clusters.get(rc.cluster_id)
        if cl is not None and cl.is_active and rc.retailer_id not in active_cluster_by_retailer:
            active_cluster_by_retailer[rc.retailer_id] = cl.id

    def _resolve_cluster(conv: Conversation) -> Cluster | None:
        cl = all_clusters.get(conv.cluster_id) if conv.cluster_id else None
        if cl is not None and cl.is_active:
            return cl
        fallback_id = active_cluster_by_retailer.get(conv.retailer_id)
        if fallback_id is not None:
            return all_clusters.get(fallback_id)
        return cl

    resolved_clusters = {conv.id: _resolve_cluster(conv) for conv in convs}
    cluster_ids = list({cl.id for cl in resolved_clusters.values() if cl is not None})

    members_by_cluster: dict[int, list[dict[str, Any]]] = defaultdict(list)
    trend_by_cluster: dict[int, list[ClusterHistory]] = defaultdict(list)
    if cluster_ids:
        for cm in db.scalars(
            select(ClusterMember).where(ClusterMember.cluster_id.in_(cluster_ids))
        ).all():
            members_by_cluster[cm.cluster_id].append(
                {
                    "sku_id": cm.sku_id,
                    "sku_name": products[cm.sku_id].name if cm.sku_id in products else str(cm.sku_id),
                    "district": locations[cm.location_id].district if cm.location_id in locations else "",
                    "price": prices.get((cm.sku_id, cm.location_id), 0.0),
                }
            )
        for ch_row in db.scalars(
            select(ClusterHistory)
            .where(ClusterHistory.cluster_id.in_(cluster_ids))
            .order_by(ClusterHistory.recorded_at.desc(), ClusterHistory.id.desc())
        ).all():
            bucket = trend_by_cluster[ch_row.cluster_id]
            if len(bucket) < 24:
                bucket.append(ch_row)

    latest_lock_by_retailer: dict[int, PriceLock] = {}
    for lock in db.scalars(
        select(PriceLock)
        .where(PriceLock.retailer_id.in_(retailer_ids), PriceLock.status == "active")
        .order_by(PriceLock.id.desc())
    ).all():
        if lock.retailer_id not in latest_lock_by_retailer:
            latest_lock_by_retailer[lock.retailer_id] = lock

    latest_order_by_retailer: dict[int, Order] = {}
    for order in db.scalars(
        select(Order)
        .where(Order.retailer_id.in_(retailer_ids))
        .order_by(Order.id.desc())
    ).all():
        if order.retailer_id not in latest_order_by_retailer:
            latest_order_by_retailer[order.retailer_id] = order

    order_ids = [o.id for o in latest_order_by_retailer.values()]
    stop_by_order: dict[int, DeliveryStop] = {}
    route_by_id: dict[int, DeliveryRoute] = {}
    latest_txn_by_order: dict[int, PaymentTransaction] = {}
    if order_ids:
        for st in db.scalars(select(DeliveryStop).where(DeliveryStop.order_id.in_(order_ids))).all():
            stop_by_order[st.order_id] = st
        route_ids = list({st.route_id for st in stop_by_order.values()})
        if route_ids:
            route_by_id = {
                rt.id: rt for rt in db.scalars(select(DeliveryRoute).where(DeliveryRoute.id.in_(route_ids))).all()
            }
        for txn in db.scalars(
            select(PaymentTransaction)
            .where(PaymentTransaction.order_id.in_(order_ids))
            .order_by(PaymentTransaction.id.desc())
        ).all():
            if txn.order_id not in latest_txn_by_order:
                latest_txn_by_order[txn.order_id] = txn

    # Bulk-load latest 20 messages per conversation via window function.
    msg_rank = func.row_number().over(
        partition_by=Message.conversation_id,
        order_by=(Message.timestamp.desc(), Message.id.desc()),
    ).label("rn")
    ranked_msgs = (
        select(Message.id.label("mid"), msg_rank)
        .where(Message.conversation_id.in_(conv_ids))
        .subquery()
    )
    msgs_by_conv: dict[int, list[Message]] = defaultdict(list)
    for m in db.scalars(
        select(Message)
        .join(ranked_msgs, Message.id == ranked_msgs.c.mid)
        .where(ranked_msgs.c.rn <= 20)
        .order_by(Message.conversation_id, Message.timestamp.asc(), Message.id.asc())
    ).all():
        msgs_by_conv[m.conversation_id].append(m)

    queue_items: list[dict[str, Any]] = []
    for conv in convs:
        retailer = retailers.get(conv.retailer_id)
        if retailer is None:
            continue

        cluster = resolved_clusters.get(conv.id)
        cluster_data = None
        if cluster is not None:
            members = sorted(members_by_cluster.get(cluster.id, []), key=lambda m: m["price"])
            trend_rows = trend_by_cluster.get(cluster.id, [])
            cluster_data = {
                "id": cluster.id,
                "label": cluster.label,
                "min_price": float(cluster.min_price),
                "max_price": float(cluster.max_price),
                "avg_price": float(cluster.avg_price),
                "members": members,
                "trend_24h": [
                    {
                        "run_id": tr.run_id,
                        "avg_price": float(tr.avg_price),
                        "min_price": float(tr.min_price),
                        "max_price": float(tr.max_price),
                        "recorded_at": tr.recorded_at,
                    }
                    for tr in reversed(trend_rows)
                ],
            }

        active_lock = latest_lock_by_retailer.get(retailer.id)
        lock_data = None
        if active_lock is not None and _as_utc(active_lock.expires_at) > now:
            lock_prod = products.get(active_lock.sku_id)
            lock_data = {
                "id": active_lock.id,
                "sku_name": lock_prod.name if lock_prod else f"SKU {active_lock.sku_id}",
                "locked_price": float(active_lock.locked_price),
                "expires_at": active_lock.expires_at,
                "seconds_remaining": int((_as_utc(active_lock.expires_at) - now).total_seconds()),
            }

        latest_order = latest_order_by_retailer.get(retailer.id)
        order_data = None
        pending_payment = None
        if latest_order is not None:
            stop = stop_by_order.get(latest_order.id)
            route = route_by_id.get(stop.route_id) if stop else None
            store = locations.get(route.dark_store_id) if route else locations.get(latest_order.location_id)
            order_data = {
                "id": latest_order.id,
                "order_number": latest_order.order_number,
                "total": float(latest_order.total),
                "status": latest_order.status,
                "payment_status": latest_order.payment_status,
                "dark_store": store.name if store else "",
                "route_code": route.route_code if route else None,
                "stop_sequence": stop.stop_sequence if stop else None,
                "eta_window": stop.eta_window if stop else None,
            }
            txn = latest_txn_by_order.get(latest_order.id)
            if txn is not None:
                pending_payment = {
                    "id": txn.id,
                    "order_id": txn.order_id,
                    "order_number": latest_order.order_number,
                    "amount": float(txn.amount),
                    "utr_number": txn.utr_number,
                    "status": txn.status,
                }

        msgs = msgs_by_conv.get(conv.id, [])
        assigned_agent = agents.get(conv.agent_id) if conv.agent_id else None
        primary_agent = agents.get(conv.primary_agent_id) if conv.primary_agent_id else None

        queue_items.append(
            {
                "conversation_id": conv.id,
                "state": conv.state,
                "handover_reason": conv.handover_reason,
                "is_load_balanced": conv.is_load_balanced,
                "assigned_agent_id": conv.agent_id,
                "assigned_agent_name": assigned_agent.name if assigned_agent else None,
                "primary_agent_id": conv.primary_agent_id,
                "primary_agent_name": primary_agent.name if primary_agent else None,
                "updated_at": conv.updated_at,
                "retailer": {
                    "id": retailer.id,
                    "phone": retailer.phone,
                    "shop_name": retailer.shop_name,
                    "owner_name": retailer.owner_name,
                    "pin_code": retailer.pin_code,
                    "district": retailer.district,
                    "language": retailer.language,
                },
                "cluster": cluster_data,
                "active_price_lock": lock_data,
                "latest_order": order_data,
                "payment": pending_payment,
                "messages": [
                    {
                        "id": m.id,
                        "direction": m.direction,
                        "msg_type": m.msg_type,
                        "body": m.body,
                        "metadata_json": dict(m.metadata_json or {}),
                        "timestamp": m.timestamp,
                    }
                    for m in msgs
                ],
            }
        )

    return queue_items


@router.post("/chats/{conversation_id}/reply")
def send_agent_reply(
    conversation_id: int,
    req: AgentReplyRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Send a human agent reply from the console straight to the retailer on WhatsApp."""
    conv = db.get(Conversation, conversation_id)
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    retailer = db.get(Retailer, conv.retailer_id)
    agent = db.get(Agent, req.agent_id)
    if retailer is None or agent is None:
        raise HTTPException(status_code=404, detail="Retailer or agent not found")

    formatted = f"Agent ({agent.name}): {req.body.strip()}"
    conv.agent_id = agent.id
    conv.state = "HUMAN_HANDOVER"
    conv.updated_at = utcnow()

    delivery = WhatsAppTransport(settings=settings).send_text(
        db=db,
        conversation=conv,
        retailer=retailer,
        body=formatted,
        direction="outbound_agent",
        agent_id=agent.id,
        metadata={"agent_name": agent.name},
    )
    db.commit()
    realtime_hub.broadcast_sync(
        "agent_queue_update",
        {"conversation_id": conv.id, "retailer_id": retailer.id, "agent_id": agent.id},
    )
    return {
        "status": "sent",
        "message_id": delivery.message_id,
        "wa_message_id": delivery.wa_message_id,
        "channel": delivery.channel,
        "body": formatted,
    }


@router.post("/chats/{conversation_id}/resolve")
def resolve_handover_chat(
    conversation_id: int,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Close human handover and return retailer conversation cleanly to IDLE bot mode."""
    conv = db.get(Conversation, conversation_id)
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    conv.state = "IDLE"
    conv.handover_reason = None
    conv.is_load_balanced = False
    conv.updated_at = utcnow()
    db.commit()
    realtime_hub.broadcast_sync(
        "agent_queue_update",
        {"conversation_id": conv.id, "retailer_id": conv.retailer_id, "resolved": True},
    )
    return {"status": "resolved", "conversation_id": conv.id}


@router.post("/payments/{payment_id}/verify")
def verify_utr_payment(
    payment_id: int,
    req: VerifyPaymentRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Verify or reject a retailer's submitted UTR, trigger delivery route, and notify WhatsApp."""
    txn = db.get(PaymentTransaction, payment_id)
    if txn is None:
        raise HTTPException(status_code=404, detail="Payment transaction not found")

    order = db.get(Order, txn.order_id)
    retailer = db.get(Retailer, txn.retailer_id)
    agent = db.get(Agent, req.agent_id)
    if order is None or retailer is None or agent is None:
        raise HTTPException(status_code=404, detail="Order, retailer, or agent not found")

    now = utcnow()
    txn.verified_by_agent_id = agent.id
    txn.notes = req.notes.strip() or None
    txn.updated_at = now

    route_code = None
    eta_window = None
    if req.approved:
        txn.status = "verified"
        order.payment_status = "verified"
        order.status = "paid"
        stop = DeliveryRoutingService().assign_order_to_route(db, order)
        route = db.get(DeliveryRoute, stop.route_id)
        route_code = route.route_code if route else None
        eta_window = stop.eta_window
        notice = (
            f"Agent ({agent.name}): Namaste {retailer.owner_name or 'ji'}, "
            f"Order #{order.order_number} ka UTR {txn.utr_number or ''} verify ho gaya!\n"
            f"Dispatch Route: {route_code} (Stop #{stop.stop_sequence}) · ETA: {eta_window}."
        )
    else:
        txn.status = "rejected"
        txn.utr_number = None
        order.payment_status = "rejected"
        notice = (
            f"Agent ({agent.name}): Order #{order.order_number} ka UTR match nahi hua"
            f"{f' ({req.notes})' if req.notes else ''}. Kripya sahi 12-digit UTR dobara bhejein."
        )

    conv = db.scalar(select(Conversation).where(Conversation.retailer_id == retailer.id))
    if conv is not None:
        if req.approved:
            conv.state = "HUMAN_HANDOVER"
            conv.handover_reason = f"utr_verified:{txn.utr_number or order.order_number}"
        else:
            conv.state = "AWAITING_UTR"
        conv.updated_at = now
        WhatsAppTransport(settings=settings).send_text(
            db=db,
            conversation=conv,
            retailer=retailer,
            body=notice,
            direction="outbound_agent",
            agent_id=agent.id,
            metadata={"payment_id": txn.id, "payment_status": txn.status},
        )

    db.commit()
    realtime_hub.broadcast_sync(
        "payment_updated",
        {
            "payment_id": txn.id,
            "order_id": order.id,
            "order_number": order.order_number,
            "status": txn.status,
            "route_code": route_code,
        },
    )
    if req.approved:
        realtime_hub.broadcast_sync("route_updated", {"order_id": order.id, "route_code": route_code})

    return {
        "payment_id": txn.id,
        "status": txn.status,
        "order_number": order.order_number,
        "order_status": order.status,
        "route_code": route_code,
        "eta_window": eta_window,
    }
