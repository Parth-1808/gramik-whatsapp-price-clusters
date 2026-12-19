from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field


class LocationOut(BaseModel):
    id: int
    name: str
    district: str
    state: str
    dark_store_code: str
    pin_codes: list[str]
    lat: float
    lng: float


class ProductPriceOut(BaseModel):
    sku_id: int
    sku_code: str
    name: str
    category: str
    brand: str
    pack_size: float
    unit: str
    comparable_group: str
    stock_status: str
    location_id: int
    district: str
    dark_store_code: str
    price: float
    updated_at: datetime


class PriceHistoryPointOut(BaseModel):
    run_id: int
    price: float
    recorded_at: datetime


class PriceRunOut(BaseModel):
    id: int
    started_at: datetime
    finished_at: datetime | None
    source: str
    status: str
    rows_in: int
    rows_changed: int
    idempotency_key: str
    error_message: str | None = None


class TriggerPriceRunRequest(BaseModel):
    shock_district: str | None = None
    shock_group: str | None = None
    shock_pct: float = Field(default=0.0, ge=-30.0, le=30.0)
    idempotency_key: str | None = None
    ignore_alert_cooldown: bool = False


class CsvIngestRequest(BaseModel):
    csv_text: str
    idempotency_key: str


class RetailerOut(BaseModel):
    id: int
    phone: str
    shop_name: str
    owner_name: str
    pin_code: str
    district: str
    language: str
    onboarded: bool
    preferred_skus: list[int]


class MessageOut(BaseModel):
    id: int
    conversation_id: int
    retailer_id: int
    agent_id: int | None
    state: str
    direction: str
    msg_type: str
    body: str
    wa_message_id: str
    metadata_json: dict[str, Any]
    timestamp: datetime
