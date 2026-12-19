from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.ext.mutable import MutableDict, MutableList
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


def utcnow() -> datetime:
    """Return timezone-aware UTC timestamp."""
    return datetime.now(timezone.utc)


class Product(Base):
    """Agri-input SKU catalog (Annexure B: product)."""

    __tablename__ = "product"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sku_code: Mapped[str] = mapped_column(String(40), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    aliases: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    category: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    brand: Mapped[str] = mapped_column(String(80), nullable=False)
    pack_size: Mapped[float] = mapped_column(Float, nullable=False)
    unit: Mapped[str] = mapped_column(String(20), nullable=False)
    pack_weight_kg: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    comparable_group: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    base_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    stock_status: Mapped[str] = mapped_column(String(30), nullable=False, default="Available")


class Location(Base):
    """Gramik district dark stores in Uttar Pradesh."""

    __tablename__ = "location"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    district: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    state: Mapped[str] = mapped_column(String(80), nullable=False, default="Uttar Pradesh")
    dark_store_code: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    pin_codes: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)


class PriceRun(Base):
    """Hourly or triggered price ingestion batch (Annexure B: price_run)."""

    __tablename__ = "price_run"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="simulator")
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="running")
    rows_in: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_changed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    idempotency_key: Mapped[str] = mapped_column(String(120), unique=True, nullable=False, index=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)


class PriceCurrent(Base):
    """Latest active price per (sku_id, location_id) (Annexure B: price_current)."""

    __tablename__ = "price_current"
    __table_args__ = (
        UniqueConstraint("sku_id", "location_id", name="uq_price_current_sku_loc"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sku_id: Mapped[int] = mapped_column(ForeignKey("product.id", ondelete="CASCADE"), nullable=False, index=True)
    location_id: Mapped[int] = mapped_column(ForeignKey("location.id", ondelete="CASCADE"), nullable=False, index=True)
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    product: Mapped["Product"] = relationship()
    location: Mapped["Location"] = relationship()


class PriceHistory(Base):
    """Append-only price history per run (Annexure B: price_history)."""

    __tablename__ = "price_history"
    __table_args__ = (
        UniqueConstraint("sku_id", "location_id", "run_id", name="uq_price_history_sku_loc_run"),
        Index("ix_price_history_sku_loc_time", "sku_id", "location_id", "recorded_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sku_id: Mapped[int] = mapped_column(ForeignKey("product.id", ondelete="CASCADE"), nullable=False)
    location_id: Mapped[int] = mapped_column(ForeignKey("location.id", ondelete="CASCADE"), nullable=False)
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    run_id: Mapped[int] = mapped_column(ForeignKey("price_run.id", ondelete="CASCADE"), nullable=False, index=True)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Agent(Base):
    """Gramik human sales agent owning price clusters (Annexure B: agent)."""

    __tablename__ = "agent"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    phone: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    email: Mapped[str] = mapped_column(String(120), nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    max_concurrent_chats: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    primary_districts: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)


class Cluster(Base):
    """Dynamic SKU-location price cluster (Annexure B: cluster)."""

    __tablename__ = "cluster"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    stable_key: Mapped[str] = mapped_column(String(120), unique=True, nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(220), nullable=False)
    method: Mapped[str] = mapped_column(String(80), nullable=False)
    comparable_group: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    min_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    max_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    avg_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    agent_id: Mapped[int] = mapped_column(ForeignKey("agent.id"), nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    agent: Mapped["Agent"] = relationship()


class ClusterMember(Base):
    """Current membership mapping each SKU-location to 1 cluster (Annexure B: cluster_member)."""

    __tablename__ = "cluster_member"
    __table_args__ = (
        UniqueConstraint("sku_id", "location_id", name="uq_cluster_member_sku_loc"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    cluster_id: Mapped[int] = mapped_column(ForeignKey("cluster.id", ondelete="CASCADE"), nullable=False, index=True)
    sku_id: Mapped[int] = mapped_column(ForeignKey("product.id", ondelete="CASCADE"), nullable=False)
    location_id: Mapped[int] = mapped_column(ForeignKey("location.id", ondelete="CASCADE"), nullable=False)
    since_run_id: Mapped[int] = mapped_column(ForeignKey("price_run.id"), nullable=False)

    cluster: Mapped["Cluster"] = relationship()
    product: Mapped["Product"] = relationship()
    location: Mapped["Location"] = relationship()


class ClusterChangeLog(Base):
    """Audit trail of cluster lifecycle changes (Annexure B: cluster_change_log)."""

    __tablename__ = "cluster_change_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("price_run.id", ondelete="CASCADE"), nullable=False, index=True)
    cluster_id: Mapped[int | None] = mapped_column(ForeignKey("cluster.id", ondelete="SET NULL"), nullable=True, index=True)
    change_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    details: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ClusterHistory(Base):
    """24-hour price trend snapshots per cluster (Bonus #1)."""

    __tablename__ = "cluster_history"
    __table_args__ = (
        UniqueConstraint("run_id", "cluster_id", name="uq_cluster_history_run_cluster"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("price_run.id", ondelete="CASCADE"), nullable=False, index=True)
    cluster_id: Mapped[int] = mapped_column(ForeignKey("cluster.id", ondelete="CASCADE"), nullable=False, index=True)
    min_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    max_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    avg_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    member_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Retailer(Base):
    """B2B agri-input retailer on WhatsApp (Annexure B: retailer)."""

    __tablename__ = "retailer"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    phone: Mapped[str] = mapped_column(String(30), unique=True, nullable=False, index=True)
    shop_name: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    owner_name: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    pin_code: Mapped[str] = mapped_column(String(12), nullable=False, default="")
    district: Mapped[str] = mapped_column(String(80), nullable=False, default="", index=True)
    language: Mapped[str] = mapped_column(String(10), nullable=False, default="hi")
    preferred_skus: Mapped[list[int]] = mapped_column(MutableList.as_mutable(JSON), nullable=False, default=list)
    onboarded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lng: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class RetailerCluster(Base):
    """Subscription link between retailers and active clusters (Annexure B: retailer_cluster)."""

    __tablename__ = "retailer_cluster"

    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), primary_key=True)
    cluster_id: Mapped[int] = mapped_column(ForeignKey("cluster.id", ondelete="CASCADE"), primary_key=True)
    subscribed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Conversation(Base):
    """Active conversation state and agent handover routing (Annexure B: conversation)."""

    __tablename__ = "conversation"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), unique=True, nullable=False)
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("agent.id", ondelete="SET NULL"), nullable=True, index=True)
    primary_agent_id: Mapped[int | None] = mapped_column(ForeignKey("agent.id", ondelete="SET NULL"), nullable=True)
    cluster_id: Mapped[int | None] = mapped_column(ForeignKey("cluster.id", ondelete="SET NULL"), nullable=True)
    state: Mapped[str] = mapped_column(String(40), nullable=False, default="NEW", index=True)
    handover_reason: Mapped[str | None] = mapped_column(String(160), nullable=True)
    is_load_balanced: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    context_json: Mapped[dict[str, Any]] = mapped_column(MutableDict.as_mutable(JSON), nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    retailer: Mapped["Retailer"] = relationship()


class Message(Base):
    """Full WhatsApp chat & agent message audit log (Annexure B: message)."""

    __tablename__ = "message"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversation.id", ondelete="CASCADE"), nullable=False, index=True)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("agent.id", ondelete="SET NULL"), nullable=True)
    state: Mapped[str] = mapped_column(String(40), nullable=False)
    direction: Mapped[str] = mapped_column(String(30), nullable=False)
    msg_type: Mapped[str] = mapped_column(String(30), nullable=False, default="text")
    body: Mapped[str] = mapped_column(Text, nullable=False)
    wa_message_id: Mapped[str] = mapped_column(String(120), unique=True, nullable=False, index=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)


class PriceAlertLog(Base):
    """Anti-spam alert ledger ensuring 1 alert per change per retailer (M5)."""

    __tablename__ = "price_alert_log"
    __table_args__ = (
        UniqueConstraint("run_id", "cluster_id", "retailer_id", name="uq_alert_run_cluster_retailer"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("price_run.id", ondelete="CASCADE"), nullable=False, index=True)
    cluster_id: Mapped[int] = mapped_column(ForeignKey("cluster.id", ondelete="CASCADE"), nullable=False, index=True)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), nullable=False, index=True)
    old_avg_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    new_avg_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    delta_pct: Mapped[float] = mapped_column(Float, nullable=False)
    message_id: Mapped[int | None] = mapped_column(ForeignKey("message.id", ondelete="SET NULL"), nullable=True)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PriceLock(Base):
    """Rate lock holding a quoted price for a configurable window (Bonus #5)."""

    __tablename__ = "price_lock"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), nullable=False, index=True)
    sku_id: Mapped[int] = mapped_column(ForeignKey("product.id", ondelete="CASCADE"), nullable=False)
    location_id: Mapped[int] = mapped_column(ForeignKey("location.id", ondelete="CASCADE"), nullable=False)
    locked_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active")
    locked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Order(Base):
    """Retailer order header (Annexure B: order)."""

    __tablename__ = "order"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_number: Mapped[str] = mapped_column(String(30), unique=True, nullable=False, index=True)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), nullable=False, index=True)
    location_id: Mapped[int] = mapped_column(ForeignKey("location.id"), nullable=False)
    price_lock_id: Mapped[int | None] = mapped_column(ForeignKey("price_lock.id", ondelete="SET NULL"), nullable=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="confirmed")
    payment_status: Mapped[str] = mapped_column(String(30), nullable=False, default="awaiting_payment")
    total: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    items: Mapped[list["OrderItem"]] = relationship(back_populates="order", cascade="all, delete-orphan")
    retailer: Mapped["Retailer"] = relationship()
    location: Mapped["Location"] = relationship()


class OrderItem(Base):
    """Line item inside an order (Annexure B: order_item)."""

    __tablename__ = "order_item"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("order.id", ondelete="CASCADE"), nullable=False, index=True)
    sku_id: Mapped[int] = mapped_column(ForeignKey("product.id"), nullable=False)
    qty: Mapped[int] = mapped_column(Integer, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)

    order: Mapped["Order"] = relationship(back_populates="items")
    product: Mapped["Product"] = relationship()


class PaymentTransaction(Base):
    """Sandbox UPI QR + UTR payment verification ledger (Extension)."""

    __tablename__ = "payment_transaction"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("order.id", ondelete="CASCADE"), nullable=False, index=True)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), nullable=False, index=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    upi_vpa: Mapped[str] = mapped_column(String(80), nullable=False)
    upi_uri: Mapped[str] = mapped_column(Text, nullable=False)
    qr_svg: Mapped[str] = mapped_column(Text, nullable=False)
    utr_number: Mapped[str | None] = mapped_column(String(32), unique=True, nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="awaiting_payment", index=True)
    verified_by_agent_id: Mapped[int | None] = mapped_column(ForeignKey("agent.id", ondelete="SET NULL"), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(240), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class DeliveryRoute(Base):
    """Dark-store batched dispatch route across UP pin zones (Extension)."""

    __tablename__ = "delivery_route"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    route_code: Mapped[str] = mapped_column(String(40), unique=True, nullable=False, index=True)
    dark_store_id: Mapped[int] = mapped_column(ForeignKey("location.id"), nullable=False, index=True)
    dispatch_slot: Mapped[str] = mapped_column(String(60), nullable=False)
    vehicle_type: Mapped[str] = mapped_column(String(40), nullable=False)
    driver_name: Mapped[str] = mapped_column(String(80), nullable=False)
    driver_phone: Mapped[str] = mapped_column(String(30), nullable=False)
    total_weight_kg: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    total_distance_km: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="planned")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    dark_store: Mapped["Location"] = relationship()
    stops: Mapped[list["DeliveryStop"]] = relationship(
        back_populates="route", cascade="all, delete-orphan", order_by="DeliveryStop.stop_sequence"
    )


class DeliveryStop(Base):
    """Ordered retailer stop along a Dark Store delivery route (Extension)."""

    __tablename__ = "delivery_stop"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    route_id: Mapped[int] = mapped_column(ForeignKey("delivery_route.id", ondelete="CASCADE"), nullable=False, index=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("order.id", ondelete="CASCADE"), unique=True, nullable=False)
    retailer_id: Mapped[int] = mapped_column(ForeignKey("retailer.id", ondelete="CASCADE"), nullable=False)
    stop_sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    distance_from_prev_km: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    eta_window: Mapped[str] = mapped_column(String(60), nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="pending")

    route: Mapped["DeliveryRoute"] = relationship(back_populates="stops")
    order: Mapped["Order"] = relationship()
    retailer: Mapped["Retailer"] = relationship()
