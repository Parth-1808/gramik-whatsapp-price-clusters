from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class MetaTextContent(BaseModel):
    body: str


class MetaInteractiveReply(BaseModel):
    id: str
    title: str


class MetaInteractiveContent(BaseModel):
    type: str
    button_reply: MetaInteractiveReply | None = None
    list_reply: MetaInteractiveReply | None = None


class MetaAudioContent(BaseModel):
    id: str | None = None
    mime_type: str | None = None
    transcript_hint: str | None = None
    audio_base64: str | None = None


class MetaButtonContent(BaseModel):
    payload: str
    text: str


class MetaInboundMessage(BaseModel):
    from_phone: str = Field(alias="from")
    id: str
    timestamp: str
    type: str = "text"
    text: MetaTextContent | None = None
    interactive: MetaInteractiveContent | None = None
    button: MetaButtonContent | None = None
    audio: MetaAudioContent | None = None

    model_config = {"populate_by_name": True}

    def extract_body_and_type(self) -> tuple[str, str, dict[str, Any]]:
        """Normalize incoming Meta message formats into (text_body, msg_type, metadata)."""
        meta: dict[str, Any] = {}
        if self.type == "text" and self.text:
            return self.text.body.strip(), "text", meta
        if self.type == "interactive" and self.interactive:
            reply = self.interactive.button_reply or self.interactive.list_reply
            if reply:
                meta["interactive_id"] = reply.id
                return (reply.id or reply.title).strip(), "interactive", meta
        if self.type == "button" and self.button:
            meta["button_payload"] = self.button.payload
            return (self.button.text or self.button.payload).strip(), "interactive", meta
        if self.type == "audio" and self.audio:
            meta["audio_id"] = self.audio.id
            meta["mime_type"] = self.audio.mime_type
            if self.audio.audio_base64:
                meta["audio_base64"] = self.audio.audio_base64
            hint = (self.audio.transcript_hint or "").strip()
            if hint:
                meta["transcript_hint"] = hint
            return hint, "audio", meta
        return "", self.type, meta


class MetaContactProfile(BaseModel):
    name: str = ""


class MetaContact(BaseModel):
    profile: MetaContactProfile = Field(default_factory=MetaContactProfile)
    wa_id: str


class MetaValue(BaseModel):
    messaging_product: str = "whatsapp"
    metadata: dict[str, Any] = Field(default_factory=dict)
    contacts: list[MetaContact] = Field(default_factory=list)
    messages: list[MetaInboundMessage] = Field(default_factory=list)


class MetaChange(BaseModel):
    field: str = "messages"
    value: MetaValue


class MetaEntry(BaseModel):
    id: str = "gramik-waba"
    changes: list[MetaChange] = Field(default_factory=list)


class MetaWebhookPayload(BaseModel):
    """Official Meta WhatsApp Cloud API webhook notification schema."""

    object: str = "whatsapp_business_account"
    entry: list[MetaEntry] = Field(default_factory=list)


class SimulatorInboundRequest(BaseModel):
    """Simulator request wrapped into an official Meta Cloud API webhook payload."""

    phone: str
    body: str = ""
    msg_type: str = "text"
    profile_name: str = ""
    audio_transcript_hint: str | None = None
    audio_base64: str | None = None
    wa_message_id: str | None = None
