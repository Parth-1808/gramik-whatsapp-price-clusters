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
    MetaAudioContent,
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
from app.services.stt import VoiceNoteTranscriber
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

    for entry in payload.entry:
        for change in entry.changes:
            contacts_map = {
                normalize_phone(c.wa_id): c.profile.name
                for c in change.value.contacts
            }
            for inbound in change.value.messages:
                existing = db.scalar(select(Message).where(Message.wa_message_id == inbound.id))
                if existing is not None:
                    duplicates_skipped += 1
                    continue

                norm_phone = normalize_phone(inbound.from_phone)
                profile_name = contacts_map.get(norm_phone, "")
                retailer, conversation = get_or_create_retailer_conversation(
                    db=db,
                    phone=norm_phone,
                    profile_name=profile_name,
                )

                body_text, msg_type, msg_meta = inbound.extract_body_and_type()

                # In live Meta Cloud API mode, download inbound audio bytes and transcribe immediately.
                if (
                    msg_type == "audio"
                    and not body_text
                    and not msg_meta.get("audio_base64")
                    and msg_meta.get("audio_id")
                    and settings.whatsapp_mode == "meta"
                ):
                    downloaded = transport.download_meta_media(str(msg_meta["audio_id"]))
                    if downloaded is not None:
                        audio_bytes, dl_mime = downloaded
                        stt_res = VoiceNoteTranscriber(settings=settings).transcribe(
                            audio_bytes=audio_bytes,
                            mime_type=dl_mime,
                        )
                        if stt_res.success and stt_res.text:
                            body_text = stt_res.text
                            msg_meta["transcript_hint"] = stt_res.text
                            msg_meta["stt_provider"] = stt_res.provider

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

                realtime_hub.broadcast_sync(
                    "whatsapp_message",
                    {
                        "id": inbound_msg.id,
                        "conversation_id": conversation.id,
                        "retailer_id": retailer.id,
                        "phone": retailer.phone,
                        "direction": "inbound",
                        "msg_type": msg_type,
                        "body": body_text,
                        "state": conversation.state,
                        "wa_message_id": inbound.id,
                        "timestamp": inbound_msg.timestamp.isoformat(),
                    },
                )

                replies = bot_engine.handle_inbound(
                    db=db,
                    retailer=retailer,
                    conversation=conversation,
                    raw_body=body_text,
                    msg_type=msg_type,
                    msg_meta=msg_meta,
                    transport=transport,
                )
                outbound_replies.extend(replies)
                processed += 1

    db.commit()
    return {
        "status": "ok",
        "processed": processed,
        "duplicates_skipped": duplicates_skipped,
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
    """Convert simulator input into an official Meta Cloud API webhook payload and process it."""
    if settings.whatsapp_mode != "simulator":
        raise HTTPException(
            status_code=403,
            detail="Simulator endpoint is disabled when WHATSAPP_MODE=meta. Send messages via real WhatsApp.",
        )
    norm_phone = normalize_phone(req.phone)
    wamid = req.wa_message_id or f"wamid.in.{uuid.uuid4().hex[:20]}"

    if req.msg_type == "audio":
        inbound_msg = MetaInboundMessage(
            **{
                "from": norm_phone.lstrip("+"),
                "id": wamid,
                "timestamp": str(int(utcnow().timestamp())),
                "type": "audio",
                "audio": MetaAudioContent(
                    id=f"audio.{uuid.uuid4().hex[:12]}",
                    mime_type="audio/ogg",
                    transcript_hint=req.audio_transcript_hint or req.body,
                    audio_base64=req.audio_base64,
                ),
            }
        )
    else:
        inbound_msg = MetaInboundMessage(
            **{
                "from": norm_phone.lstrip("+"),
                "id": wamid,
                "timestamp": str(int(utcnow().timestamp())),
                "type": "text",
                "text": MetaTextContent(body=req.body),
            }
        )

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
                            messages=[inbound_msg],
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
        "webhook_verify_path": "/webhook/whatsapp",
        "webhook_receive_path": "/webhook/whatsapp",
        "simulator_send_path": "/api/simulator/whatsapp",
        "api_version": settings.whatsapp_api_version,
        "hmac_signature_enforced": bool(settings.whatsapp_app_secret),
        "meta_phone_number_configured": bool(settings.whatsapp_phone_number_id),
        "meta_access_token_configured": bool(settings.whatsapp_access_token),
        "stt_configured": bool(settings.openai_api_key or settings.gemini_api_key),
    }
