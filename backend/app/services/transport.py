from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import uuid
from dataclasses import dataclass
from typing import Any

import httpx
from fastapi import WebSocket
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import Conversation, Message, Retailer, utcnow

logger = logging.getLogger(__name__)


class RealtimeHub:
    """Thread-safe WebSocket broadcast manager for live UI synchronization."""

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self._connections.add(websocket)
        self._loop = asyncio.get_running_loop()

    def disconnect(self, websocket: WebSocket) -> None:
        self._connections.discard(websocket)

    async def broadcast_async(self, event_type: str, payload: dict[str, Any]) -> None:
        if not self._connections:
            return
        message = {"type": event_type, "payload": payload, "timestamp": utcnow().isoformat()}
        dead: list[WebSocket] = []
        for ws in list(self._connections):
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._connections.discard(ws)

    def broadcast_sync(self, event_type: str, payload: dict[str, Any]) -> None:
        """Broadcast safely from synchronous FastAPI routes or scheduler threads."""
        if not self._connections or self._loop is None or not self._loop.is_running():
            return
        asyncio.run_coroutine_threadsafe(self.broadcast_async(event_type, payload), self._loop)


realtime_hub = RealtimeHub()


def verify_meta_signature(raw_body: bytes, signature_header: str | None, app_secret: str) -> bool:
    """Verify Meta WhatsApp Cloud API X-Hub-Signature-256 header when app_secret is configured."""
    if not app_secret:
        return True
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    provided = signature_header.split("=", 1)[1].strip()
    return hmac.compare_digest(expected, provided)


def normalize_phone(phone: str) -> str:
    """Normalize phone numbers to +91XXXXXXXXXX or E.164 format without spaces."""
    digits = "".join(ch for ch in phone.strip() if ch.isdigit() or ch == "+")
    if not digits:
        return phone.strip()
    if digits.startswith("+"):
        return digits
    if len(digits) == 10:
        return f"+91{digits}"
    return f"+{digits}"


@dataclass(frozen=True)
class OutboundDeliveryResult:
    message_id: int | None
    wa_message_id: str
    channel: str
    delivered: bool
    message: Message | None = None


class WhatsAppTransport:
    """Unified outbound transport supporting built-in Simulator and real Meta Cloud API."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def send_text(
        self,
        db: Session,
        conversation: Conversation,
        retailer: Retailer,
        body: str,
        direction: str = "outbound_bot",
        msg_type: str = "text",
        agent_id: int | None = None,
        metadata: dict[str, Any] | None = None,
        auto_flush: bool = True,
        broadcast: bool = True,
    ) -> OutboundDeliveryResult:
        """Persist outbound message, send via Meta API if configured, and broadcast via WebSocket."""
        meta_payload = dict(metadata or {})
        wa_message_id = f"wamid.sim.{uuid.uuid4().hex[:20]}"
        delivered = True
        channel = self.settings.whatsapp_mode

        if (
            self.settings.whatsapp_mode == "meta"
            and self.settings.whatsapp_phone_number_id
            and self.settings.whatsapp_access_token
        ):
            if msg_type == "qr_payment" and meta_payload.get("upi_uri"):
                wa_message_id, delivered, meta_err = self._send_meta_qr_image(
                    to_phone=retailer.phone,
                    caption=body,
                    upi_uri=str(meta_payload["upi_uri"]),
                )
            else:
                wa_message_id, delivered, meta_err = self._send_meta_cloud_message(
                    to_phone=retailer.phone,
                    body=body,
                )
            if meta_err:
                meta_payload["meta_error"] = meta_err

        msg = Message(
            conversation_id=conversation.id,
            retailer_id=retailer.id,
            agent_id=agent_id,
            state=conversation.state,
            direction=direction,
            msg_type=msg_type,
            body=body,
            wa_message_id=wa_message_id,
            metadata_json=meta_payload,
            timestamp=utcnow(),
        )
        db.add(msg)
        if auto_flush:
            db.flush()

        if broadcast and auto_flush:
            self.broadcast_message(conversation=conversation, retailer=retailer, msg=msg)

        return OutboundDeliveryResult(
            message_id=msg.id,
            wa_message_id=wa_message_id,
            channel=channel,
            delivered=delivered,
            message=msg,
        )

    @staticmethod
    def broadcast_message(conversation: Conversation, retailer: Retailer, msg: Message) -> None:
        """Broadcast a flushed message event over WebSockets."""
        realtime_hub.broadcast_sync(
            "whatsapp_message",
            {
                "id": msg.id,
                "conversation_id": conversation.id,
                "retailer_id": retailer.id,
                "phone": retailer.phone,
                "direction": msg.direction,
                "msg_type": msg.msg_type,
                "body": msg.body,
                "state": conversation.state,
                "wa_message_id": msg.wa_message_id,
                "timestamp": msg.timestamp.isoformat(),
            },
        )

    def _send_meta_cloud_message(self, to_phone: str, body: str) -> tuple[str, bool, str | None]:
        """Dispatch a text message via Meta WhatsApp Cloud API Graph endpoint."""
        url = (
            f"https://graph.facebook.com/{self.settings.whatsapp_api_version}/"
            f"{self.settings.whatsapp_phone_number_id}/messages"
        )
        headers = {
            "Authorization": f"Bearer {self.settings.whatsapp_access_token}",
            "Content-Type": "application/json",
        }
        payload = {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": to_phone.lstrip("+"),
            "type": "text",
            "text": {"preview_url": False, "body": body},
        }
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(url, headers=headers, json=payload)
            if resp.status_code < 300:
                data = resp.json()
                messages = data.get("messages") or []
                wamid = messages[0].get("id") if messages else f"wamid.meta.{uuid.uuid4().hex[:16]}"
                return wamid, True, None
            logger.warning("Meta WhatsApp API returned %s: %s", resp.status_code, resp.text)
            return f"wamid.meta_err.{uuid.uuid4().hex[:14]}", False, f"HTTP {resp.status_code}: {resp.text[:200]}"
        except Exception as exc:
            logger.exception("Meta WhatsApp API request failed")
            return f"wamid.meta_err.{uuid.uuid4().hex[:14]}", False, str(exc)[:200]

    def _send_meta_qr_image(
        self,
        to_phone: str,
        caption: str,
        upi_uri: str,
    ) -> tuple[str, bool, str | None]:
        """Upload PNG UPI QR to Meta Media API and dispatch as a real WhatsApp image message."""
        from app.services.payment import generate_upi_qr_png_bytes

        base_url = (
            f"https://graph.facebook.com/{self.settings.whatsapp_api_version}/"
            f"{self.settings.whatsapp_phone_number_id}"
        )
        auth_headers = {"Authorization": f"Bearer {self.settings.whatsapp_access_token}"}

        try:
            png_bytes = generate_upi_qr_png_bytes(upi_uri)
            with httpx.Client(timeout=15.0) as client:
                media_resp = client.post(
                    f"{base_url}/media",
                    headers=auth_headers,
                    data={"messaging_product": "whatsapp", "type": "image/png"},
                    files={"file": ("gramik_upi_qr.png", png_bytes, "image/png")},
                )
                if media_resp.status_code >= 300:
                    logger.warning("Meta Media upload failed %s: %s", media_resp.status_code, media_resp.text)
                    return self._send_meta_cloud_message(to_phone, f"{caption}\nUPI Link: {upi_uri}")

                media_id = media_resp.json().get("id")
                if not media_id:
                    return self._send_meta_cloud_message(to_phone, f"{caption}\nUPI Link: {upi_uri}")

                msg_resp = client.post(
                    f"{base_url}/messages",
                    headers={**auth_headers, "Content-Type": "application/json"},
                    json={
                        "messaging_product": "whatsapp",
                        "recipient_type": "individual",
                        "to": to_phone.lstrip("+"),
                        "type": "image",
                        "image": {"id": media_id, "caption": caption[:1024]},
                    },
                )
                if msg_resp.status_code < 300:
                    messages = msg_resp.json().get("messages") or []
                    wamid = messages[0].get("id") if messages else f"wamid.meta.{uuid.uuid4().hex[:16]}"
                    return wamid, True, None
                logger.warning("Meta Image message failed %s: %s", msg_resp.status_code, msg_resp.text)
                return self._send_meta_cloud_message(to_phone, f"{caption}\nUPI Link: {upi_uri}")
        except Exception as exc:
            logger.exception("Meta QR image upload failed, falling back to text")
            return self._send_meta_cloud_message(to_phone, f"{caption}\nUPI Link: {upi_uri} ({str(exc)[:60]})")

    def download_meta_media(self, media_id: str) -> tuple[bytes, str] | None:
        """Download inbound WhatsApp media (e.g. .ogg voice note) from Meta Graph API."""
        if not self.settings.whatsapp_access_token or not media_id:
            return None
        auth_headers = {"Authorization": f"Bearer {self.settings.whatsapp_access_token}"}
        meta_url = f"https://graph.facebook.com/{self.settings.whatsapp_api_version}/{media_id}"
        try:
            with httpx.Client(timeout=15.0) as client:
                info_resp = client.get(meta_url, headers=auth_headers)
                if info_resp.status_code >= 300:
                    logger.warning("Meta media lookup failed %s: %s", info_resp.status_code, info_resp.text)
                    return None
                info = info_resp.json()
                download_url = info.get("url")
                mime_type = str(info.get("mime_type") or "audio/ogg")
                if not download_url:
                    return None
                bin_resp = client.get(download_url, headers=auth_headers)
                if bin_resp.status_code < 300:
                    return bin_resp.content, mime_type
        except Exception:
            logger.exception("Failed downloading Meta media %s", media_id)
        return None


def get_or_create_retailer_conversation(
    db: Session,
    phone: str,
    profile_name: str = "",
) -> tuple[Retailer, Conversation]:
    """Find or create a Retailer and its Conversation state record."""
    norm_phone = normalize_phone(phone)
    retailer = db.scalar(select(Retailer).where(Retailer.phone == norm_phone))
    if retailer is None:
        retailer = Retailer(
            phone=norm_phone,
            owner_name=profile_name.strip(),
            shop_name="",
            pin_code="",
            district="",
            language="hi",
            preferred_skus=[],
            onboarded=False,
        )
        db.add(retailer)
        db.flush()

    conversation = db.scalar(select(Conversation).where(Conversation.retailer_id == retailer.id))
    if conversation is None:
        initial_state = "IDLE" if retailer.onboarded else "NEW"
        conversation = Conversation(
            retailer_id=retailer.id,
            state=initial_state,
            context_json={},
            updated_at=utcnow(),
        )
        db.add(conversation)
        db.flush()

    return retailer, conversation
