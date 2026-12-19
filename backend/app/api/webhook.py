from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import Message, utcnow
from app.schemas.whatsapp import (
    MetaChange,
    MetaContact,
    MetaContactProfile,
    MetaEntry,
    MetaInboundMessage,
    MetaTextContent,
    MetaValue,
    MetaWebhookPayload,
    SimulatorInboundRequest,
)
from app.services.transport import (
    WhatsAppTransport,
    get_or_create_retailer_conversation,
    normalize_phone,
    realtime_hub,
    verify_meta_signature,
)
from app.services.whatsapp_bot import WhatsAppBotEngine

router = APIRouter(tags=["whatsapp"])


def process_whatsapp_payload(
    db: Session,
    payload: MetaWebhookPayload,
    settings: Settings,
) -> dict[str, Any]:
    """Process a Meta WhatsApp Cloud API webhook payload idempotently."""
    transport = WhatsAppTransport(settings=settings)
    bot_engine = WhatsAppBotEngine(settings=settings)
    processed = 0
    duplicates_skipped = 0
    outbound_replies: list[dict[str, Any]] = []
    inbound_records: list[dict[str, Any]] = []
    last_retailer: dict[str, Any] | None = None
    last_state: str | None = None

    for entry in payload.entry:
        for change in entry.changes:
            contacts_map = {normalize_phone(c.wa_id): c.profile.name for c in change.value.contacts}
            for inbound in change.value.messages:
                if db.scalar(select(Message).where(Message.wa_message_id == inbound.id)) is not None:
                    duplicates_skipped += 1
                    continue

                norm_phone = normalize_phone(inbound.from_phone)
                retailer, conversation = get_or_create_retailer_conversation(
                    db=db,
                    phone=norm_phone,
                    profile_name=contacts_map.get(norm_phone, ""),
                )

                body_text, msg_type, msg_meta = inbound.extract_body_and_type()
                inbound_msg = Message(
                    conversation_id=conversation.id,
                    retailer_id=retailer.id,
                    agent_id=conversation.agent_id,
                    state=conversation.state,
                    direction="inbound",
                    msg_type=msg_type,
                    body=body_text,
                    wa_message_id=inbound.id,
                    metadata_json=msg_meta,
                    timestamp=utcnow(),
                )
                db.add(inbound_msg)
                db.flush()

                inbound_record = {
                    "id": inbound_msg.id,
                    "conversation_id": conversation.id,
                    "retailer_id": retailer.id,
                    "agent_id": inbound_msg.agent_id,
                    "phone": retailer.phone,
                    "direction": "inbound",
                    "msg_type": msg_type,
                    "body": body_text,
                    "state": conversation.state,
                    "wa_message_id": inbound.id,
                    "metadata_json": msg_meta,
                    "timestamp": inbound_msg.timestamp.isoformat(),
                }
                inbound_records.append(inbound_record)

                outbound_replies.extend(
                    bot_engine.handle_inbound(
                        db=db,
                        retailer=retailer,
                        conversation=conversation,
                        raw_body=body_text,
                        transport=transport,
                    )
                )
                last_state = conversation.state
                last_retailer = {
                    "id": retailer.id,
                    "phone": retailer.phone,
                    "shop_name": retailer.shop_name,
                    "owner_name": retailer.owner_name,
                    "pin_code": retailer.pin_code,
                    "district": retailer.district,
                    "language": retailer.language,
                    "onboarded": retailer.onboarded,
                    "preferred_skus": list(retailer.preferred_skus or []),
                }
                processed += 1

    db.commit()
    if inbound_records:
        # Emit one scoped event after commit so connected consoles refresh cleanly without storms.
        realtime_hub.broadcast_sync(
            "chat_updated",
            {
                "retailer_id": last_retailer["id"] if last_retailer else None,
                "phone": last_retailer["phone"] if last_retailer else None,
                "state": last_state,
            },
        )
    return {
        "status": "ok",
        "processed": processed,
        "duplicates_skipped": duplicates_skipped,
        "conversation_state": last_state,
        "retailer": last_retailer,
        "inbound_message": inbound_records[-1] if inbound_records else None,
        "replies": outbound_replies,
    }


@router.get("/webhook/whatsapp")
def verify_whatsapp_webhook(
    hub_mode: str = Query(alias="hub.mode", default=""),
    hub_verify_token: str = Query(alias="hub.verify_token", default=""),
    hub_challenge: str = Query(alias="hub.challenge", default=""),
    settings: Settings = Depends(get_settings),
) -> PlainTextResponse:
    """Meta WhatsApp Cloud API GET webhook verification challenge."""
    if hub_mode == "subscribe" and hub_verify_token == settings.whatsapp_verify_token:
        return PlainTextResponse(content=hub_challenge, status_code=200)
    raise HTTPException(status_code=403, detail="Invalid WhatsApp webhook verification token.")


@router.post("/webhook/whatsapp")
async def receive_whatsapp_webhook(
    request: Request,
    x_hub_signature_256: str | None = Header(default=None),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Receive Meta WhatsApp Cloud API webhook events with HMAC validation & idempotency."""
    raw_body = await request.body()
    if not verify_meta_signature(raw_body, x_hub_signature_256, settings.whatsapp_app_secret):
        raise HTTPException(status_code=401, detail="Invalid X-Hub-Signature-256 header.")

    payload = MetaWebhookPayload.model_validate_json(raw_body)
    return process_whatsapp_payload(db=db, payload=payload, settings=settings)


@router.post("/api/simulator/whatsapp")
def send_from_whatsapp_simulator(
    req: SimulatorInboundRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Wrap simulator input into an official Meta Cloud API payload and run the same webhook handler."""
    if settings.whatsapp_mode != "simulator":
        raise HTTPException(
            status_code=403,
            detail="Simulator endpoint is disabled when WHATSAPP_MODE=meta. Send messages via real WhatsApp.",
        )
    norm_phone = normalize_phone(req.phone)
    wamid = req.wa_message_id or f"wamid.in.{uuid.uuid4().hex[:20]}"

    meta_payload = MetaWebhookPayload(
        object="whatsapp_business_account",
        entry=[
            MetaEntry(
                id="gramik-simulator-waba",
                changes=[
                    MetaChange(
                        field="messages",
                        value=MetaValue(
                            contacts=[
                                MetaContact(
                                    profile=MetaContactProfile(name=req.profile_name),
                                    wa_id=norm_phone.lstrip("+"),
                                )
                            ],
                            messages=[
                                MetaInboundMessage(
                                    **{
                                        "from": norm_phone.lstrip("+"),
                                        "id": wamid,
                                        "timestamp": str(int(utcnow().timestamp())),
                                        "type": "text",
                                        "text": MetaTextContent(body=req.body),
                                    }
                                )
                            ],
                        ),
                    )
                ],
            )
        ],
    )
    return process_whatsapp_payload(db=db, payload=meta_payload, settings=settings)


@router.get("/api/whatsapp/config")
def get_whatsapp_config_status(settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    """Expose non-secret WhatsApp webhook & transport readiness status."""
    missing: list[str] = []
    if settings.whatsapp_mode == "meta":
        if not settings.whatsapp_phone_number_id:
            missing.append("WHATSAPP_PHONE_NUMBER_ID")
        if not settings.whatsapp_access_token:
            missing.append("WHATSAPP_ACCESS_TOKEN")
        if not settings.whatsapp_app_secret:
            missing.append("WHATSAPP_APP_SECRET")
    return {
        "mode": settings.whatsapp_mode,
        "simulator_enabled": settings.whatsapp_mode == "simulator",
        "live_ready": settings.whatsapp_mode == "meta" and len(missing) == 0,
        "missing_env_vars": missing,
        "webhook_path": "/webhook/whatsapp",
        "api_version": settings.whatsapp_api_version,
        "hmac_signature_enforced": bool(settings.whatsapp_app_secret),
    }
