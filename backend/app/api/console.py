from __future__ import annotations

from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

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
    OrderItem,
    PriceCurrent,
    Product,
    Retailer,
    RetailerCluster,
    utcnow,
)
from app.services.routing import DeliveryRoutingService
from app.services.transport import WhatsAppTransport, realtime_hub

router = APIRouter(prefix="/api/console", tags=["agent-console"])

ACTIVE_QUEUE_STATES = ("ORDER_APPROVAL", "HUMAN_HANDOVER", "PRICE_ALERT_SENT")
WAITING_STATES = ("ORDER_APPROVAL", "HUMAN_HANDOVER")


class AgentReplyRequest(BaseModel):
    agent_id: int
    body: str = Field(min_length=1, max_length=2000)


class OrderDecisionRequest(BaseModel):
    agent_id: int
    approved: bool = True
    note: str = ""


@router.get("/agents")
def list_agents(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """List human sales agents with pending approvals/handovers and owned cluster count."""
    agents = db.scalars(select(Agent).order_by(Agent.id)).all()
    queue_counts = dict(
        db.execute(
            select(Conversation.agent_id, func.count(Conversation.id))
            .where(Conversation.state.in_(WAITING_STATES), Conversation.agent_id.is_not(None))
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
    """Return pending order approvals, handovers, and alerts with live cluster prices & 24h trends."""
    stmt = select(Conversation).order_by(Conversation.updated_at.desc())
    if include_all_active:
        stmt = stmt.where(Conversation.state.in_(ACTIVE_QUEUE_STATES))
    else:
        stmt = stmt.where(Conversation.state.in_(WAITING_STATES))
    if agent_id is not None:
        stmt = stmt.where(Conversation.agent_id == agent_id)

    convs = db.scalars(stmt).all()
    if not convs:
        return []

    conv_ids = [c.id for c in convs]
    retailer_ids = list({c.retailer_id for c in convs})

    agents = {a.id: a for a in db.scalars(select(Agent)).all()}
    products = {p.id: p for p in db.scalars(select(Product)).all()}
    locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}
    prices = {(pc.sku_id, pc.location_id): float(pc.price) for pc in db.scalars(select(PriceCurrent)).all()}
    retailers = {r.id: r for r in db.scalars(select(Retailer).where(Retailer.id.in_(retailer_ids))).all()}

    all_clusters = {c.id: c for c in db.scalars(select(Cluster)).all()}
    active_cluster_by_retailer: dict[int, int] = {}
    for rc in db.scalars(select(RetailerCluster).where(RetailerCluster.retailer_id.in_(retailer_ids))).all():
        cl = all_clusters.get(rc.cluster_id)
        if cl is not None and cl.is_active and rc.retailer_id not in active_cluster_by_retailer:
            active_cluster_by_retailer[rc.retailer_id] = cl.id

    def _resolve_cluster(conv: Conversation) -> Cluster | None:
        cl = all_clusters.get(conv.cluster_id) if conv.cluster_id else None
        if cl is not None and cl.is_active:
            return cl
        fallback_id = active_cluster_by_retailer.get(conv.retailer_id)
        return all_clusters.get(fallback_id) if fallback_id is not None else cl

    resolved_clusters = {conv.id: _resolve_cluster(conv) for conv in convs}
    cluster_ids = list({cl.id for cl in resolved_clusters.values() if cl is not None})

    members_by_cluster: dict[int, list[dict[str, Any]]] = defaultdict(list)
    trend_by_cluster: dict[int, list[ClusterHistory]] = defaultdict(list)
    if cluster_ids:
        for cm in db.scalars(select(ClusterMember).where(ClusterMember.cluster_id.in_(cluster_ids))).all():
            members_by_cluster[cm.cluster_id].append(
                {
                    "sku_id": cm.sku_id,
                    "location_id": cm.location_id,
                    "sku_name": products[cm.sku_id].name if cm.sku_id in products else str(cm.sku_id),
                    "district": locations[cm.location_id].district if cm.location_id in locations else "",
                    "price": prices.get((cm.sku_id, cm.location_id), 0.0),
                }
            )
        hist_rank = func.row_number().over(
            partition_by=ClusterHistory.cluster_id,
            order_by=(ClusterHistory.recorded_at.desc(), ClusterHistory.id.desc()),
        ).label("rn")
        ranked_hist = (
            select(ClusterHistory.id.label("hid"), hist_rank)
            .where(ClusterHistory.cluster_id.in_(cluster_ids))
            .subquery()
        )
        for ch_row in db.scalars(
            select(ClusterHistory)
            .join(ranked_hist, ClusterHistory.id == ranked_hist.c.hid)
            .where(ranked_hist.c.rn <= 24)
            .order_by(ClusterHistory.cluster_id, ClusterHistory.recorded_at.desc(), ClusterHistory.id.desc())
        ).all():
            trend_by_cluster[ch_row.cluster_id].append(ch_row)

    latest_order_by_retailer: dict[int, Order] = {}
    for order in db.scalars(
        select(Order)
        .options(selectinload(Order.items).selectinload(OrderItem.product))
        .where(Order.retailer_id.in_(retailer_ids))
        .order_by(Order.id.desc())
    ).all():
        if order.retailer_id not in latest_order_by_retailer:
            latest_order_by_retailer[order.retailer_id] = order

    latest_order_ids = [o.id for o in latest_order_by_retailer.values()]
    stop_by_order: dict[int, DeliveryStop] = {}
    route_by_id: dict[int, DeliveryRoute] = {}
    if latest_order_ids:
        for st in db.scalars(select(DeliveryStop).where(DeliveryStop.order_id.in_(latest_order_ids))).all():
            stop_by_order[st.order_id] = st
        rt_ids = list({st.route_id for st in stop_by_order.values()})
        if rt_ids:
            route_by_id = {
                rt.id: rt for rt in db.scalars(select(DeliveryRoute).where(DeliveryRoute.id.in_(rt_ids))).all()
            }

    msg_rank = func.row_number().over(
        partition_by=Message.conversation_id,
        order_by=(Message.timestamp.desc(), Message.id.desc()),
    ).label("rn")
    ranked_msgs = select(Message.id.label("mid"), msg_rank).where(Message.conversation_id.in_(conv_ids)).subquery()
    msgs_by_conv: dict[int, list[Message]] = defaultdict(list)
    for m in db.scalars(
        select(Message)
        .join(ranked_msgs, Message.id == ranked_msgs.c.mid)
        .where(ranked_msgs.c.rn <= 25)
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

        latest_order = latest_order_by_retailer.get(retailer.id)
        order_data = None
        if latest_order is not None:
            store = locations.get(latest_order.location_id)
            stop = stop_by_order.get(latest_order.id)
            rt = route_by_id.get(stop.route_id) if stop else None
            order_data = {
                "id": latest_order.id,
                "order_number": latest_order.order_number,
                "total": float(latest_order.total),
                "status": latest_order.status,
                "hub_name": store.name if store else retailer.district,
                "route_code": rt.route_code if rt else None,
                "stop_sequence": stop.stop_sequence if stop else None,
                "eta_window": stop.eta_window if stop else None,
                "items": [
                    {
                        "sku_name": it.product.name if it.product else f"SKU {it.sku_id}",
                        "qty": it.qty,
                        "unit_price": float(it.unit_price),
                    }
                    for it in latest_order.items
                ],
            }

        assigned_agent = agents.get(conv.agent_id) if conv.agent_id else None
        queue_items.append(
            {
                "conversation_id": conv.id,
                "state": conv.state,
                "handover_reason": conv.handover_reason,
                "assigned_agent_id": conv.agent_id,
                "assigned_agent_name": assigned_agent.name if assigned_agent else None,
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
                "latest_order": order_data,
                "messages": [
                    {
                        "id": m.id,
                        "direction": m.direction,
                        "msg_type": m.msg_type,
                        "body": m.body,
                        "timestamp": m.timestamp,
                    }
                    for m in msgs_by_conv.get(conv.id, [])
                ],
            }
        )

    return queue_items


@router.post("/orders/{order_id}/decision")
def decide_order_approval(
    order_id: int,
    req: OrderDecisionRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Approve or reject a pending retailer order and notify the retailer on WhatsApp."""
    order = db.get(Order, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    retailer = db.get(Retailer, order.retailer_id)
    agent = db.get(Agent, req.agent_id)
    if retailer is None or agent is None:
        raise HTTPException(status_code=404, detail="Retailer or agent not found")

    order.status = "confirmed" if req.approved else "rejected"
    now = utcnow()
    total_str = f"{int(round(float(order.total))):,}"
    note_suffix = f" ({req.note.strip()})" if req.note.strip() else ""
    route_code = None
    eta_window = None
    stop_seq = None
    if req.approved:
        stop = DeliveryRoutingService().assign_order_to_route(db, order)
        rt = db.get(DeliveryRoute, stop.route_id)
        route_code = rt.route_code if rt else None
        eta_window = stop.eta_window
        stop_seq = stop.stop_sequence
        vehicle = rt.vehicle_type if rt else "Gramik Van"
        notice = (
            f"Agent ({agent.name}): Order #{order.order_number} approve ho gaya! "
            f"Total: Rs. {total_str}.\n"
            f"Dispatch: {route_code} (Stop #{stop_seq} · {vehicle}) · ETA: {eta_window}.{note_suffix}"
        )
    else:
        notice = (
            f"Agent ({agent.name}): Order #{order.order_number} abhi approve nahi hua{note_suffix}. "
            "Kripya rate ya quantity ke liye reply karein."
        )

    conv = db.scalar(select(Conversation).where(Conversation.retailer_id == retailer.id))
    delivery = None
    if conv is not None:
        conv.state = "IDLE"
        conv.handover_reason = None
        conv.agent_id = agent.id
        conv.updated_at = now
        delivery = WhatsAppTransport(settings=settings).send_text(
            db=db,
            conversation=conv,
            retailer=retailer,
            body=notice,
            direction="outbound_agent",
            agent_id=agent.id,
            metadata={"order_id": order.id, "order_status": order.status},
            broadcast=False,
        )

    db.commit()
    realtime_hub.broadcast_sync(
        "agent_queue_update",
        {
            "conversation_id": conv.id if conv else None,
            "retailer_id": retailer.id,
            "phone": retailer.phone,
            "order_id": order.id,
            "order_status": order.status,
        },
    )
    return {
        "order_id": order.id,
        "order_number": order.order_number,
        "status": order.status,
        "route_code": route_code,
        "stop_sequence": stop_seq,
        "eta_window": eta_window,
        "body": notice,
        "message_id": delivery.message_id if delivery else None,
        "wa_message_id": delivery.wa_message_id if delivery else None,
        "timestamp": delivery.message.timestamp.isoformat() if (delivery and delivery.message) else now.isoformat(),
    }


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
        broadcast=False,
    )
    db.commit()
    realtime_hub.broadcast_sync(
        "agent_queue_update",
        {
            "conversation_id": conv.id,
            "retailer_id": retailer.id,
            "phone": retailer.phone,
            "agent_id": agent.id,
        },
    )
    return {
        "status": "sent",
        "message_id": delivery.message_id,
        "wa_message_id": delivery.wa_message_id,
        "channel": delivery.channel,
        "body": formatted,
        "timestamp": delivery.message.timestamp.isoformat() if delivery.message else utcnow().isoformat(),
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
    conv.updated_at = utcnow()
    db.commit()
    realtime_hub.broadcast_sync(
        "agent_queue_update",
        {"conversation_id": conv.id, "retailer_id": conv.retailer_id, "resolved": True},
    )
    return {"status": "resolved", "conversation_id": conv.id}
