from __future__ import annotations

from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import (
    Agent,
    Cluster,
    ClusterChangeLog,
    ClusterHistory,
    ClusterMember,
    Location,
    PriceCurrent,
    Product,
    Retailer,
    RetailerCluster,
)
from app.services.clustering import ClusteringService
from app.services.transport import realtime_hub

router = APIRouter(prefix="/api/clusters", tags=["clusters"])


@router.get("")
def list_clusters(
    agent_id: int | None = Query(default=None),
    comparable_group: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> list[dict]:
    """List active price clusters with member SKU-locations, ownership, and 24h delta."""
    stmt = select(Cluster).where(Cluster.is_active.is_(True)).order_by(Cluster.comparable_group, Cluster.avg_price)
    if agent_id is not None:
        stmt = stmt.where(Cluster.agent_id == agent_id)
    if comparable_group:
        stmt = stmt.where(Cluster.comparable_group == comparable_group)

    clusters = db.scalars(stmt).all()
    if not clusters:
        return []

    cluster_ids = [c.id for c in clusters]
    agents = {a.id: a for a in db.scalars(select(Agent)).all()}
    products = {p.id: p for p in db.scalars(select(Product)).all()}
    locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}
    prices = {(pc.sku_id, pc.location_id): float(pc.price) for pc in db.scalars(select(PriceCurrent)).all()}

    members_by_cluster: dict[int, list[dict]] = defaultdict(list)
    for cm in db.scalars(select(ClusterMember).where(ClusterMember.cluster_id.in_(cluster_ids))).all():
        prod = products.get(cm.sku_id)
        loc = locations.get(cm.location_id)
        if prod is None or loc is None:
            continue
        members_by_cluster[cm.cluster_id].append(
            {
                "sku_id": prod.id,
                "sku_code": prod.sku_code,
                "sku_name": prod.name,
                "brand": prod.brand,
                "category": prod.category,
                "location_id": loc.id,
                "district": loc.district,
                "dark_store_code": loc.dark_store_code,
                "price": prices.get((prod.id, loc.id), 0.0),
                "since_run_id": cm.since_run_id,
            }
        )

    retailer_counts: dict[int, int] = defaultdict(int)
    for rc in db.scalars(select(RetailerCluster).where(RetailerCluster.cluster_id.in_(cluster_ids))).all():
        retailer_counts[rc.cluster_id] += 1

    # Load only the latest 24 ClusterHistory points per active cluster via SQL window function.
    hist_rank = func.row_number().over(
        partition_by=ClusterHistory.cluster_id,
        order_by=(ClusterHistory.recorded_at.desc(), ClusterHistory.id.desc()),
    ).label("rn")
    ranked_hist = (
        select(ClusterHistory.id.label("hid"), hist_rank)
        .where(ClusterHistory.cluster_id.in_(cluster_ids))
        .subquery()
    )
    hist_by_cluster: dict[int, list[ClusterHistory]] = defaultdict(list)
    for ch in db.scalars(
        select(ClusterHistory)
        .join(ranked_hist, ClusterHistory.id == ranked_hist.c.hid)
        .where(ranked_hist.c.rn <= 24)
        .order_by(ClusterHistory.cluster_id, ClusterHistory.recorded_at.asc(), ClusterHistory.id.asc())
    ).all():
        hist_by_cluster[ch.cluster_id].append(ch)

    result: list[dict] = []
    for c in clusters:
        agent = agents.get(c.agent_id)
        hist = hist_by_cluster.get(c.id, [])
        trend_delta_pct = 0.0
        if len(hist) >= 2 and float(hist[0].avg_price) > 0:
            trend_delta_pct = round(
                ((float(hist[-1].avg_price) - float(hist[0].avg_price)) / float(hist[0].avg_price)) * 100.0,
                2,
            )
        members = sorted(members_by_cluster.get(c.id, []), key=lambda m: (m["price"], m["district"]))
        result.append(
            {
                "id": c.id,
                "stable_key": c.stable_key,
                "label": c.label,
                "method": c.method,
                "comparable_group": c.comparable_group,
                "min_price": float(c.min_price),
                "max_price": float(c.max_price),
                "avg_price": float(c.avg_price),
                "agent_id": c.agent_id,
                "agent_name": agent.name if agent else "Unassigned",
                "member_count": len(members),
                "retailer_count": retailer_counts.get(c.id, 0),
                "trend_delta_pct": trend_delta_pct,
                "sparkline": [float(h.avg_price) for h in hist[-12:]],
                "members": members,
                "updated_at": c.updated_at,
            }
        )
    return result


@router.get("/changes")
def list_cluster_changes(
    run_id: int | None = Query(default=None),
    change_type: str | None = Query(default=None),
    limit: int = Query(default=60, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Return cluster diff history (created, removed, range_changed, member_moved)."""
    stmt = select(ClusterChangeLog).order_by(ClusterChangeLog.id.desc()).limit(limit)
    if run_id is not None:
        stmt = stmt.where(ClusterChangeLog.run_id == run_id)
    if change_type:
        stmt = stmt.where(ClusterChangeLog.change_type == change_type)
    logs = db.scalars(stmt).all()
    return [
        {
            "id": log.id,
            "run_id": log.run_id,
            "cluster_id": log.cluster_id,
            "change_type": log.change_type,
            "details": dict(log.details or {}),
            "created_at": log.created_at,
        }
        for log in logs
    ]


@router.get("/{cluster_id}/trend")
def get_cluster_trend(
    cluster_id: int,
    limit: int = Query(default=48, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Return 24-hour min/avg/max trend series for a cluster (Bonus #1)."""
    cluster = db.get(Cluster, cluster_id)
    if cluster is None:
        raise HTTPException(status_code=404, detail="Cluster not found")
    rows = db.scalars(
        select(ClusterHistory)
        .where(ClusterHistory.cluster_id == cluster_id)
        .order_by(ClusterHistory.recorded_at.desc(), ClusterHistory.id.desc())
        .limit(limit)
    ).all()
    return [
        {
            "run_id": row.run_id,
            "min_price": float(row.min_price),
            "avg_price": float(row.avg_price),
            "max_price": float(row.max_price),
            "member_count": row.member_count,
            "recorded_at": row.recorded_at,
        }
        for row in reversed(rows)
    ]


@router.get("/{cluster_id}/retailers")
def get_cluster_retailers(
    cluster_id: int,
    db: Session = Depends(get_db),
) -> list[dict]:
    """Return real retailers subscribed to a cluster so ops can jump straight to their chat."""
    cluster = db.get(Cluster, cluster_id)
    if cluster is None:
        raise HTTPException(status_code=404, detail="Cluster not found")
    rows = db.scalars(
        select(Retailer)
        .join(RetailerCluster, RetailerCluster.retailer_id == Retailer.id)
        .where(RetailerCluster.cluster_id == cluster_id)
        .order_by(Retailer.district, Retailer.shop_name)
    ).all()
    return [
        {
            "id": r.id,
            "phone": r.phone,
            "shop_name": r.shop_name,
            "owner_name": r.owner_name,
            "district": r.district,
            "pin_code": r.pin_code,
            "language": r.language,
        }
        for r in rows
    ]


@router.post("/recompute")
def recompute_clusters_endpoint(db: Session = Depends(get_db)) -> dict:
    """Recompute all clusters against latest live prices."""
    service = ClusteringService()
    try:
        summary = service.recompute(db)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    realtime_hub.broadcast_sync(
        "cluster_updated",
        {
            "run_id": summary.run_id,
            "active_clusters": summary.active_clusters,
            "created": summary.created_count,
            "removed": summary.removed_count,
            "range_changed": summary.range_changed_count,
            "member_moved": summary.member_moved_count,
        },
    )
    return {
        "run_id": summary.run_id,
        "groups_processed": summary.groups_processed,
        "active_clusters": summary.active_clusters,
        "created_count": summary.created_count,
        "removed_count": summary.removed_count,
        "range_changed_count": summary.range_changed_count,
        "member_moved_count": summary.member_moved_count,
    }
