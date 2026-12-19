from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment
from sklearn.cluster import AgglomerativeClustering
from sqlalchemy import delete, func, select, tuple_
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.services.locks import pipeline_lock
from app.db.models import (
    Agent,
    Cluster,
    ClusterChangeLog,
    ClusterHistory,
    ClusterMember,
    Location,
    PriceCurrent,
    PriceHistory,
    PriceRun,
    Product,
    Retailer,
    RetailerCluster,
    utcnow,
)

CLUSTERING_METHOD_NAME = "agglomerative_level_comovement_v1"


@dataclass
class MemberPoint:
    """Feature representation of a single (sku_id, location_id) observation."""

    sku_id: int
    location_id: int
    sku_name: str
    comparable_group: str
    district: str
    price: float
    deltas: tuple[float, float, float, float]  # 1h, 3h, 6h, 24h relative deltas


@dataclass(frozen=True)
class ClusteringSummary:
    """Summary returned after recomputing clusters."""

    run_id: int
    groups_processed: int
    active_clusters: int
    created_count: int
    removed_count: int
    range_changed_count: int
    member_moved_count: int
    changed_cluster_ids: list[int]


def _format_inr(amount: float) -> str:
    """Format INR cleanly for cluster labels (e.g., 1,350 or 175.50)."""
    if abs(amount - round(amount)) < 0.01:
        return f"{int(round(amount)):,}"
    return f"{amount:,.2f}"


def _human_group_title(comparable_group: str, sample_sku_name: str) -> str:
    """Produce a concise market title like 'DAP 50kg' or 'Urea 45kg' from group key."""
    mapping = {
        "DAP_50KG": "DAP 50kg",
        "UREA_45KG": "Urea 45kg",
        "NPK_12_32_16_50KG": "NPK 12:32:16 50kg",
        "MOP_50KG": "MOP Potash 50kg",
        "SSP_50KG": "SSP 50kg",
        "MAIZE_SEED_5KG": "Hybrid Maize 5kg",
        "PADDY_SEED_3KG": "Hybrid Paddy 3kg",
        "MUSTARD_SEED_1KG": "Mustard Seed 1kg",
        "WHEAT_SEED_40KG": "Wheat Seed 40kg",
        "GLYPHOSATE_1L": "Glyphosate 1L",
        "IMIDA_250ML": "Imidacloprid 250ml",
        "FUNGICIDE_1KG": "Fungicide 1kg",
        "CHLORO_1L": "Chlorpyrifos 1L",
        "ZINC_500G": "Chelated Zinc 500g",
        "SULPHUR_3KG": "Sulphur 90% 3kg",
        "WSF_1KG": "NPK 19:19:19 WSF 1kg",
        "HUMIC_5KG": "Humic Granules 5kg",
    }
    return mapping.get(comparable_group, sample_sku_name)


def _format_cluster_label(comparable_group: str, members: list[MemberPoint]) -> str:
    """Build Section 2.2 style label: 'DAP 50kg, Barabanki & Lucknow, Rs. 1,340-1,360'."""
    title = _human_group_title(comparable_group, members[0].sku_name)
    districts = sorted({m.district for m in members})
    if len(districts) == 1:
        loc_part = districts[0]
    elif len(districts) == 2:
        loc_part = f"{districts[0]} & {districts[1]}"
    elif len(districts) == 3:
        loc_part = f"{districts[0]}, {districts[1]} & {districts[2]}"
    else:
        loc_part = "All 4 UP Districts"

    prices = [m.price for m in members]
    min_p, max_p = min(prices), max(prices)
    if abs(max_p - min_p) < 0.01:
        price_part = f"Rs. {_format_inr(min_p)}"
    else:
        price_part = f"Rs. {_format_inr(min_p)}-{_format_inr(max_p)}"
    return f"{title}, {loc_part}, {price_part}"


class ClusteringService:
    """M2/M3: Two-stage Market-Grouped Agglomerative Clustering with Hungarian ID matching."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def recompute(
        self,
        db: Session,
        run_id: int | None = None,
        comparable_groups: list[str] | None = None,
        recorded_at: datetime | None = None,
        sync_retailers: bool = True,
    ) -> ClusteringSummary:
        """Re-cluster current prices (full catalog or scoped groups), log diffs, and sync retailers."""
        with pipeline_lock:
            return self._recompute_locked(
                db=db,
                run_id=run_id,
                comparable_groups=comparable_groups,
                recorded_at=recorded_at,
                sync_retailers=sync_retailers,
            )

    def _recompute_locked(
        self,
        db: Session,
        run_id: int | None = None,
        comparable_groups: list[str] | None = None,
        recorded_at: datetime | None = None,
        sync_retailers: bool = True,
    ) -> ClusteringSummary:
        if run_id is None:
            latest_run = db.scalar(select(PriceRun).order_by(PriceRun.id.desc()))
            if latest_run is None:
                raise ValueError("Cannot cluster without at least one PriceRun in the database.")
            run_id = latest_run.id

        agents = db.scalars(select(Agent).where(Agent.active.is_(True)).order_by(Agent.id)).all()
        if not agents:
            agents = db.scalars(select(Agent).order_by(Agent.id)).all()
        if not agents:
            raise ValueError("Cannot assign cluster ownership without at least one Agent.")

        products = {p.id: p for p in db.scalars(select(Product)).all()}
        locations = {loc.id: loc for loc in db.scalars(select(Location)).all()}

        current_rows = db.scalars(select(PriceCurrent)).all()
        if comparable_groups:
            target_groups = set(comparable_groups)
            current_rows = [
                pc for pc in current_rows
                if products.get(pc.sku_id) and products[pc.sku_id].comparable_group in target_groups
            ]
        else:
            target_groups = {
                products[pc.sku_id].comparable_group
                for pc in current_rows
                if pc.sku_id in products
            }

        # Load recent price history observations scoped to target SKUs in 1 query.
        target_sku_ids_for_hist = (
            sorted({pc.sku_id for pc in current_rows}) if comparable_groups else None
        )
        history_map = self._load_recent_history(
            db, up_to_run_id=run_id, sku_ids=target_sku_ids_for_hist
        )

        # Group SKU-locations into comparable product markets.
        grouped_points: dict[str, list[MemberPoint]] = defaultdict(list)
        for pc in current_rows:
            prod = products.get(pc.sku_id)
            loc = locations.get(pc.location_id)
            if prod is None or loc is None:
                continue
            price = float(pc.price)
            hist_prices = history_map.get((pc.sku_id, pc.location_id), [price])
            deltas = self._compute_movement_profile(price, hist_prices)
            grouped_points[prod.comparable_group].append(
                MemberPoint(
                    sku_id=prod.id,
                    location_id=loc.id,
                    sku_name=prod.name,
                    comparable_group=prod.comparable_group,
                    district=loc.district,
                    price=price,
                    deltas=deltas,
                )
            )

        # Snapshot existing active clusters & memberships before updating.
        existing_clusters_by_group: dict[str, list[Cluster]] = defaultdict(list)
        old_member_cluster: dict[tuple[int, int], int] = {}
        old_member_since_run: dict[tuple[int, int], int] = {}
        old_cluster_members: dict[int, set[tuple[int, int]]] = defaultdict(set)

        active_clusters = db.scalars(
            select(Cluster).where(Cluster.is_active.is_(True), Cluster.comparable_group.in_(target_groups))
        ).all()
        active_cluster_ids = [c.id for c in active_clusters]
        for c in active_clusters:
            existing_clusters_by_group[c.comparable_group].append(c)

        if active_cluster_ids:
            for cm in db.scalars(
                select(ClusterMember).where(ClusterMember.cluster_id.in_(active_cluster_ids))
            ).all():
                key = (cm.sku_id, cm.location_id)
                old_member_cluster[key] = cm.cluster_id
                old_member_since_run[key] = cm.since_run_id
                old_cluster_members[cm.cluster_id].add(key)

        created_count = 0
        removed_count = 0
        range_changed_count = 0
        member_moved_count = 0
        changed_cluster_ids: set[int] = set()
        now = recorded_at or utcnow()

        # Track cluster load per agent for balanced assignment of newly split clusters.
        agent_cluster_counts: dict[int, int] = {a.id: 0 for a in agents}
        for c in db.scalars(select(Cluster).where(Cluster.is_active.is_(True))).all():
            if c.agent_id in agent_cluster_counts:
                agent_cluster_counts[c.agent_id] += 1

        # Clear memberships by target SKU IDs to guarantee zero stale/duplicate (sku_id, location_id) rows.
        target_sku_ids = sorted({p.sku_id for pts in grouped_points.values() for p in pts})
        if target_sku_ids:
            db.execute(delete(ClusterMember).where(ClusterMember.sku_id.in_(target_sku_ids)))

        existing_hist_map: dict[int, ClusterHistory] = {
            ch.cluster_id: ch
            for ch in db.scalars(select(ClusterHistory).where(ClusterHistory.run_id == run_id)).all()
        }

        for group_name, points in sorted(grouped_points.items()):
            new_partitions = self._cluster_group(points)
            old_clusters = existing_clusters_by_group.get(group_name, [])

            matched_pairs, unmatched_old, unmatched_new = self._match_clusters_hungarian(
                old_clusters=old_clusters,
                old_cluster_members=old_cluster_members,
                new_partitions=new_partitions,
            )

            # 1) Deactivate removed clusters
            for old_c in unmatched_old:
                old_c.is_active = False
                old_c.updated_at = now
                removed_count += 1
                db.add(
                    ClusterChangeLog(
                        run_id=run_id,
                        cluster_id=old_c.id,
                        change_type="removed",
                        details={
                            "comparable_group": group_name,
                            "label": old_c.label,
                            "old_avg": float(old_c.avg_price),
                        },
                        created_at=now,
                    )
                )

            # 2) Update persisted (matched) clusters
            new_membership_assignment: list[tuple[Cluster, list[MemberPoint]]] = []
            for old_c, members in matched_pairs:
                prices = [m.price for m in members]
                new_min = Decimal(f"{min(prices):.2f}")
                new_max = Decimal(f"{max(prices):.2f}")
                new_avg = Decimal(f"{sum(prices) / len(prices):.2f}")
                new_label = _format_cluster_label(group_name, members)

                old_min = Decimal(str(old_c.min_price))
                old_max = Decimal(str(old_c.max_price))
                old_avg = Decimal(str(old_c.avg_price))

                if old_min != new_min or old_max != new_max or abs(float(old_avg) - float(new_avg)) >= 0.01:
                    range_changed_count += 1
                    changed_cluster_ids.add(old_c.id)
                    db.add(
                        ClusterChangeLog(
                            run_id=run_id,
                            cluster_id=old_c.id,
                            change_type="range_changed",
                            details={
                                "comparable_group": group_name,
                                "label": new_label,
                                "old_min": float(old_min),
                                "old_max": float(old_max),
                                "old_avg": float(old_avg),
                                "new_min": float(new_min),
                                "new_max": float(new_max),
                                "new_avg": float(new_avg),
                            },
                            created_at=now,
                        )
                    )

                old_c.label = new_label
                old_c.method = CLUSTERING_METHOD_NAME
                old_c.min_price = new_min
                old_c.max_price = new_max
                old_c.avg_price = new_avg
                old_c.is_active = True
                old_c.updated_at = now
                new_membership_assignment.append((old_c, members))

            # 3) Create newly split/discovered clusters (single batch flush per group)
            pending_new: list[tuple[Cluster, list[MemberPoint], str, Decimal, Decimal, Decimal, Agent]] = []
            for members in unmatched_new:
                prices = [m.price for m in members]
                new_min = Decimal(f"{min(prices):.2f}")
                new_max = Decimal(f"{max(prices):.2f}")
                new_avg = Decimal(f"{sum(prices) / len(prices):.2f}")
                new_label = _format_cluster_label(group_name, members)
                chosen_agent = self._pick_agent_for_members(agents, members, agent_cluster_counts)
                agent_cluster_counts[chosen_agent.id] = agent_cluster_counts.get(chosen_agent.id, 0) + 1

                cluster = Cluster(
                    stable_key=f"{group_name}:{run_id}:{uuid.uuid4().hex[:8]}",
                    label=new_label,
                    method=CLUSTERING_METHOD_NAME,
                    comparable_group=group_name,
                    min_price=new_min,
                    max_price=new_max,
                    avg_price=new_avg,
                    agent_id=chosen_agent.id,
                    is_active=True,
                    updated_at=now,
                )
                db.add(cluster)
                pending_new.append((cluster, members, new_label, new_min, new_max, new_avg, chosen_agent))

            if pending_new:
                db.flush()
                for cluster, members, new_label, new_min, new_max, new_avg, chosen_agent in pending_new:
                    created_count += 1
                    changed_cluster_ids.add(cluster.id)
                    db.add(
                        ClusterChangeLog(
                            run_id=run_id,
                            cluster_id=cluster.id,
                            change_type="created",
                            details={
                                "comparable_group": group_name,
                                "label": new_label,
                                "member_count": len(members),
                                "min_price": float(new_min),
                                "max_price": float(new_max),
                                "avg_price": float(new_avg),
                                "agent_name": chosen_agent.name,
                            },
                            created_at=now,
                        )
                    )
                    new_membership_assignment.append((cluster, members))

            # 4) Persist new memberships and detect member_moved events
            for cluster, members in new_membership_assignment:
                for m in members:
                    key = (m.sku_id, m.location_id)
                    prev_cluster_id = old_member_cluster.get(key)
                    since_run = (
                        old_member_since_run.get(key, run_id)
                        if prev_cluster_id == cluster.id
                        else run_id
                    )
                    db.add(
                        ClusterMember(
                            cluster_id=cluster.id,
                            sku_id=m.sku_id,
                            location_id=m.location_id,
                            since_run_id=since_run,
                        )
                    )
                    if prev_cluster_id is not None and prev_cluster_id != cluster.id:
                        member_moved_count += 1
                        changed_cluster_ids.add(cluster.id)
                        db.add(
                            ClusterChangeLog(
                                run_id=run_id,
                                cluster_id=cluster.id,
                                change_type="member_moved",
                                details={
                                    "sku_id": m.sku_id,
                                    "location_id": m.location_id,
                                    "sku_name": m.sku_name,
                                    "district": m.district,
                                    "price": m.price,
                                    "from_cluster_id": prev_cluster_id,
                                    "to_cluster_id": cluster.id,
                                    "to_label": cluster.label,
                                },
                                created_at=now,
                            )
                        )

                # Record/update ClusterHistory snapshot for 24h cluster trend chart (Bonus #1)
                existing_hist = existing_hist_map.get(cluster.id)
                if existing_hist is None:
                    hist_row = ClusterHistory(
                        run_id=run_id,
                        cluster_id=cluster.id,
                        min_price=cluster.min_price,
                        max_price=cluster.max_price,
                        avg_price=cluster.avg_price,
                        member_count=len(members),
                        recorded_at=now,
                    )
                    db.add(hist_row)
                    existing_hist_map[cluster.id] = hist_row
                else:
                    existing_hist.min_price = cluster.min_price
                    existing_hist.max_price = cluster.max_price
                    existing_hist.avg_price = cluster.avg_price
                    existing_hist.member_count = len(members)
                    existing_hist.recorded_at = now

        db.flush()
        if sync_retailers:
            self.sync_retailer_clusters(db)
        db.commit()

        active_total = db.scalar(select(func.count(Cluster.id)).where(Cluster.is_active.is_(True))) or 0
        return ClusteringSummary(
            run_id=run_id,
            groups_processed=len(grouped_points),
            active_clusters=active_total,
            created_count=created_count,
            removed_count=removed_count,
            range_changed_count=range_changed_count,
            member_moved_count=member_moved_count,
            changed_cluster_ids=sorted(changed_cluster_ids),
        )

    def sync_retailer_clusters(self, db: Session) -> int:
        """Link every retailer to active clusters via diff-only updates (avoids rewrite churn)."""
        existing_pairs: set[tuple[int, int]] = set(
            db.execute(select(RetailerCluster.retailer_id, RetailerCluster.cluster_id)).all()
        )
        retailers = db.scalars(select(Retailer)).all()
        locations = {loc.district: loc.id for loc in db.scalars(select(Location)).all()}

        # Map (sku_id, location_id) -> cluster_id and fallback sku_id -> set[cluster_id]
        sku_loc_to_cluster: dict[tuple[int, int], int] = {}
        sku_to_clusters: dict[int, set[int]] = defaultdict(set)
        for cm in db.scalars(select(ClusterMember)).all():
            sku_loc_to_cluster[(cm.sku_id, cm.location_id)] = cm.cluster_id
            sku_to_clusters[cm.sku_id].add(cm.cluster_id)

        desired_pairs: set[tuple[int, int]] = set()
        for retailer in retailers:
            loc_id = locations.get(retailer.district)
            pref_skus = list(retailer.preferred_skus or [])
            if not pref_skus and loc_id is not None:
                retailer_links = 0
                for (_s_id, l_id), c_id in sku_loc_to_cluster.items():
                    if l_id == loc_id and (retailer.id, c_id) not in desired_pairs:
                        desired_pairs.add((retailer.id, c_id))
                        retailer_links += 1
                        if retailer_links >= 3:
                            break
                continue

            for sku_id in pref_skus:
                if loc_id is not None and (sku_id, loc_id) in sku_loc_to_cluster:
                    desired_pairs.add((retailer.id, sku_loc_to_cluster[(sku_id, loc_id)]))
                else:
                    for c_id in sku_to_clusters.get(sku_id, set()):
                        desired_pairs.add((retailer.id, c_id))

        to_remove = sorted(existing_pairs - desired_pairs)
        if to_remove:
            # Batch tuple IN deletes in chunks to stay below parameter limits across drivers.
            for idx in range(0, len(to_remove), 200):
                chunk = to_remove[idx : idx + 200]
                db.execute(
                    delete(RetailerCluster).where(
                        tuple_(RetailerCluster.retailer_id, RetailerCluster.cluster_id).in_(chunk)
                    )
                )

        now = utcnow()
        to_add = sorted(desired_pairs - existing_pairs)
        if to_add:
            db.add_all(
                [
                    RetailerCluster(retailer_id=r_id, cluster_id=c_id, subscribed_at=now)
                    for r_id, c_id in to_add
                ]
            )
        return len(desired_pairs)

    def _cluster_group(self, points: list[MemberPoint]) -> list[list[MemberPoint]]:
        """Cluster one comparable product group using weighted level + co-movement distance."""
        if len(points) <= 1:
            return [points] if points else []

        prices = np.array([p.price for p in points], dtype=float)
        median_price = float(np.median(prices))
        if median_price <= 0:
            median_price = 1.0

        alpha = float(self.settings.price_weight_alpha)
        threshold = float(self.settings.max_cluster_spread_pct) / 100.0
        n = len(points)

        dist_matrix = np.zeros((n, n), dtype=float)
        for i in range(n):
            for j in range(i + 1, n):
                price_diff = abs(points[i].price - points[j].price) / median_price
                move_diff = float(
                    np.mean(np.abs(np.array(points[i].deltas) - np.array(points[j].deltas)))
                )
                d = alpha * price_diff + (1.0 - alpha) * move_diff
                dist_matrix[i, j] = d
                dist_matrix[j, i] = d

        model = AgglomerativeClustering(
            n_clusters=None,
            metric="precomputed",
            linkage="complete",
            distance_threshold=threshold,
        )
        labels = model.fit_predict(dist_matrix)

        buckets: dict[int, list[MemberPoint]] = defaultdict(list)
        for idx, lbl in enumerate(labels):
            buckets[int(lbl)].append(points[idx])

        # Sort clusters deterministically by ascending average price.
        return sorted(buckets.values(), key=lambda grp: sum(m.price for m in grp) / len(grp))

    def _match_clusters_hungarian(
        self,
        old_clusters: list[Cluster],
        old_cluster_members: dict[int, set[tuple[int, int]]],
        new_partitions: list[list[MemberPoint]],
    ) -> tuple[list[tuple[Cluster, list[MemberPoint]]], list[Cluster], list[list[MemberPoint]]]:
        """Match previous and new clusters via Hungarian assignment to preserve stable cluster IDs."""
        if not old_clusters or not new_partitions:
            return [], list(old_clusters), list(new_partitions)

        num_old = len(old_clusters)
        num_new = len(new_partitions)
        cost = np.full((num_old, num_new), 1e6, dtype=float)

        new_sets = [{(m.sku_id, m.location_id) for m in part} for part in new_partitions]
        new_avgs = [sum(m.price for m in part) / len(part) for part in new_partitions]

        for i, old_c in enumerate(old_clusters):
            old_set = old_cluster_members.get(old_c.id, set())
            old_avg = float(old_c.avg_price)
            for j, new_set in enumerate(new_sets):
                overlap = len(old_set & new_set)
                if overlap == 0:
                    continue
                union_sz = len(old_set | new_set)
                jaccard = overlap / union_sz if union_sz else 0.0
                price_sim = 1.0 - min(1.0, abs(old_avg - new_avgs[j]) / max(old_avg, 1.0))
                score = jaccard * 10.0 + price_sim
                cost[i, j] = -score

        row_ind, col_ind = linear_sum_assignment(cost)
        matched_old_idx: set[int] = set()
        matched_new_idx: set[int] = set()
        matched: list[tuple[Cluster, list[MemberPoint]]] = []

        for r, c in zip(row_ind, col_ind):
            if cost[r, c] < 1e5:
                matched_old_idx.add(int(r))
                matched_new_idx.add(int(c))
                matched.append((old_clusters[int(r)], new_partitions[int(c)]))

        unmatched_old = [old_clusters[i] for i in range(num_old) if i not in matched_old_idx]
        unmatched_new = [new_partitions[j] for j in range(num_new) if j not in matched_new_idx]
        return matched, unmatched_old, unmatched_new

    def _pick_agent_for_members(
        self,
        agents: list[Agent],
        members: list[MemberPoint],
        agent_cluster_counts: dict[int, int],
    ) -> Agent:
        """Pick an agent matching member districts, breaking ties by lowest cluster count."""
        member_districts = {m.district for m in members}
        district_matches = [
            a for a in agents if set(a.primary_districts or []) & member_districts
        ]
        pool = district_matches or agents
        return min(pool, key=lambda a: (agent_cluster_counts.get(a.id, 0), a.id))

    def _load_recent_history(
        self,
        db: Session,
        up_to_run_id: int,
        sku_ids: list[int] | None = None,
    ) -> dict[tuple[int, int], list[float]]:
        """Load price observations up to up_to_run_id ordered chronologically per SKU-location."""
        stmt = (
            select(PriceHistory.sku_id, PriceHistory.location_id, PriceHistory.price)
            .where(PriceHistory.run_id <= up_to_run_id)
        )
        if sku_ids:
            stmt = stmt.where(PriceHistory.sku_id.in_(sku_ids))
        rows = db.execute(stmt.order_by(PriceHistory.run_id.asc(), PriceHistory.id.asc())).all()
        hist: dict[tuple[int, int], list[float]] = defaultdict(list)
        for sku_id, location_id, price in rows:
            hist[(sku_id, location_id)].append(float(price))
        return hist

    @staticmethod
    def _compute_movement_profile(current_price: float, history: list[float]) -> tuple[float, float, float, float]:
        """Compute (1-step, 3-step, 6-step, 24-step) relative price movement features."""
        if not history:
            return (0.0, 0.0, 0.0, 0.0)

        def _delta(steps_back: int) -> float:
            idx = max(0, len(history) - 1 - steps_back)
            ref = history[idx]
            return (current_price - ref) / ref if ref > 0 else 0.0

        return (_delta(1), _delta(3), _delta(6), _delta(24))
