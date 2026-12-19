from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import Agent, Cluster, ClusterMember, Conversation, Location, Retailer, RetailerCluster, utcnow
from app.services.transport import WhatsAppTransport, realtime_hub


@dataclass(frozen=True)
class HandoverResult:
    """Result of routing a retailer chat to a human sales agent."""

    conversation_id: int
    assigned_agent_id: int
    assigned_agent_name: str
    primary_agent_id: int
    primary_agent_name: str
    cluster_id: int | None
    is_load_balanced: bool
    bot_notice: str


class HandoverService:
    """M6: Route retailer chats to cluster-owning agents with load-balanced overflow."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def escalate(
        self,
        db: Session,
        retailer: Retailer,
        conversation: Conversation,
        reason: str,
        transport: WhatsAppTransport | None = None,
        send_notice: bool = True,
    ) -> HandoverResult:
        """Assign chat to the cluster's agent (or least-loaded active backup if overloaded)."""
        cluster = self._resolve_target_cluster(db, retailer, conversation)
        active_agents = db.scalars(select(Agent).where(Agent.active.is_(True)).order_by(Agent.id)).all()
        if not active_agents:
            active_agents = db.scalars(select(Agent).order_by(Agent.id)).all()
        if not active_agents:
            raise ValueError("No agents available for handover.")

        primary_agent = (
            db.get(Agent, cluster.agent_id)
            if cluster is not None and cluster.agent_id is not None
            else active_agents[0]
        )
        if primary_agent is None or not primary_agent.active:
            primary_agent = active_agents[0]

        # Count currently open HUMAN_HANDOVER chats per active agent (Bonus #3 load balancing).
        queue_counts: dict[int, int] = {a.id: 0 for a in active_agents}
        rows = db.execute(
            select(Conversation.agent_id, func.count(Conversation.id))
            .where(
                Conversation.state == "HUMAN_HANDOVER",
                Conversation.agent_id.is_not(None),
                Conversation.id != conversation.id,
            )
            .group_by(Conversation.agent_id)
        ).all()
        for ag_id, cnt in rows:
            if ag_id in queue_counts:
                queue_counts[ag_id] = int(cnt)

        cap = min(primary_agent.max_concurrent_chats, self.settings.max_active_chats_per_agent)
        primary_load = queue_counts.get(primary_agent.id, 0)
        assigned_agent = primary_agent
        is_load_balanced = False

        if primary_load >= cap and len(active_agents) > 1:
            candidate = min(active_agents, key=lambda a: (queue_counts.get(a.id, 0), a.id))
            if candidate.id != primary_agent.id and queue_counts.get(candidate.id, 0) < primary_load:
                assigned_agent = candidate
                is_load_balanced = True

        conversation.state = "HUMAN_HANDOVER"
        conversation.agent_id = assigned_agent.id
        conversation.primary_agent_id = primary_agent.id
        conversation.cluster_id = cluster.id if cluster else conversation.cluster_id
        conversation.handover_reason = reason
        conversation.is_load_balanced = is_load_balanced
        conversation.updated_at = utcnow()
        db.flush()

        if retailer.language == "en":
            notice = f"Connecting you to {assigned_agent.name}. They will reply shortly."
        else:
            notice = f"Aapko {assigned_agent.name} se jod rahe hain. Wo jaldi reply karenge."

        if send_notice:
            tx = transport or WhatsAppTransport(settings=self.settings)
            tx.send_text(
                db=db,
                conversation=conversation,
                retailer=retailer,
                body=notice,
                direction="outbound_bot",
                agent_id=assigned_agent.id,
                metadata={
                    "handover": True,
                    "reason": reason,
                    "is_load_balanced": is_load_balanced,
                    "primary_agent_name": primary_agent.name,
                },
            )

        realtime_hub.broadcast_sync(
            "agent_queue_update",
            {
                "conversation_id": conversation.id,
                "retailer_id": retailer.id,
                "assigned_agent_id": assigned_agent.id,
                "primary_agent_id": primary_agent.id,
                "is_load_balanced": is_load_balanced,
                "reason": reason,
            },
        )
        return HandoverResult(
            conversation_id=conversation.id,
            assigned_agent_id=assigned_agent.id,
            assigned_agent_name=assigned_agent.name,
            primary_agent_id=primary_agent.id,
            primary_agent_name=primary_agent.name,
            cluster_id=cluster.id if cluster else None,
            is_load_balanced=is_load_balanced,
            bot_notice=notice,
        )

    def _resolve_target_cluster(
        self,
        db: Session,
        retailer: Retailer,
        conversation: Conversation,
    ) -> Cluster | None:
        ctx = dict(conversation.context_json or {})
        cid = ctx.get("active_cluster_id") or ctx.get("alert_cluster_id") or conversation.cluster_id
        if cid:
            c = db.get(Cluster, int(cid))
            if c is not None and c.is_active:
                return c

        active_sku_id = ctx.get("active_sku_id")
        active_loc_id = ctx.get("active_location_id")
        if active_sku_id and active_loc_id:
            cm = db.scalar(
                select(ClusterMember).where(
                    ClusterMember.sku_id == int(active_sku_id),
                    ClusterMember.location_id == int(active_loc_id),
                )
            )
            if cm is not None:
                return db.get(Cluster, cm.cluster_id)

        if retailer.district:
            loc = db.scalar(select(Location).where(Location.district == retailer.district))
            if loc is not None:
                cm = db.scalar(select(ClusterMember).where(ClusterMember.location_id == loc.id))
                if cm is not None:
                    return db.get(Cluster, cm.cluster_id)

        sub = db.scalar(select(RetailerCluster).where(RetailerCluster.retailer_id == retailer.id))
        if sub is not None:
            return db.get(Cluster, sub.cluster_id)

        return db.scalar(select(Cluster).where(Cluster.is_active.is_(True)).order_by(Cluster.id))
