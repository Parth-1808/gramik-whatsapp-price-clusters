from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Message, Retailer
from app.schemas.api import MessageOut, RetailerOut

router = APIRouter(prefix="/api/retailers", tags=["retailers"])


@router.get("", response_model=list[RetailerOut])
def list_retailers(
    district: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[RetailerOut]:
    """List onboarded and simulated UP agri-input retailers."""
    stmt = select(Retailer).order_by(Retailer.id).limit(limit)
    if district:
        stmt = stmt.where(Retailer.district == district)
    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                Retailer.shop_name.ilike(pattern),
                Retailer.owner_name.ilike(pattern),
                Retailer.phone.ilike(pattern),
            )
        )

    retailers = db.scalars(stmt).all()
    return [
        RetailerOut(
            id=r.id,
            phone=r.phone,
            shop_name=r.shop_name,
            owner_name=r.owner_name,
            pin_code=r.pin_code,
            district=r.district,
            language=r.language,
            onboarded=r.onboarded,
            preferred_skus=list(r.preferred_skus or []),
        )
        for r in retailers
    ]


@router.get("/{retailer_id}/messages", response_model=list[MessageOut])
def get_retailer_messages(
    retailer_id: int,
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> list[MessageOut]:
    """Return full chronological WhatsApp message log for a retailer."""
    retailer = db.get(Retailer, retailer_id)
    if retailer is None:
        raise HTTPException(status_code=404, detail="Retailer not found")

    msgs = db.scalars(
        select(Message)
        .where(Message.retailer_id == retailer_id)
        .order_by(Message.timestamp.asc(), Message.id.asc())
        .limit(limit)
    ).all()
    return [
        MessageOut(
            id=m.id,
            conversation_id=m.conversation_id,
            retailer_id=m.retailer_id,
            agent_id=m.agent_id,
            state=m.state,
            direction=m.direction,
            msg_type=m.msg_type,
            body=m.body,
            wa_message_id=m.wa_message_id,
            metadata_json=dict(m.metadata_json or {}),
            timestamp=m.timestamp,
        )
        for m in msgs
    ]
