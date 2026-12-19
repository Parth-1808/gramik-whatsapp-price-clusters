from __future__ import annotations

import base64
from dataclasses import dataclass

import httpx

from app.config import Settings, get_settings


@dataclass(frozen=True)
class TranscriptionResult:
    """Speech-to-text result for WhatsApp voice notes (Bonus #4)."""

    text: str
    provider: str
    success: bool


class VoiceNoteTranscriber:
    """Transcribe retailer WhatsApp audio notes via Whisper/Gemini or simulator transcript hints."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def transcribe(
        self,
        transcript_hint: str | None = None,
        audio_base64: str | None = None,
        mime_type: str = "audio/ogg",
    ) -> TranscriptionResult:
        """Transcribe audio payload into Hindi/Hinglish text for the bot NLU."""
        if transcript_hint and transcript_hint.strip():
            return TranscriptionResult(
                text=transcript_hint.strip(),
                provider="voice_note_transcript",
                success=True,
            )

        if audio_base64 and self.settings.stt_provider != "offline":
            if self.settings.openai_api_key:
                text = self._transcribe_whisper(audio_base64, mime_type)
                if text:
                    return TranscriptionResult(text=text, provider="openai_whisper", success=True)
            if self.settings.gemini_api_key:
                text = self._transcribe_gemini(audio_base64, mime_type)
                if text:
                    return TranscriptionResult(text=text, provider="gemini_audio", success=True)

        return TranscriptionResult(text="", provider="unavailable", success=False)

    def _transcribe_whisper(self, audio_base64: str, mime_type: str) -> str:
        """Call OpenAI Whisper API on raw base64 audio bytes."""
        try:
            raw = base64.b64decode(audio_base64.split(",")[-1])
            ext = "webm" if "webm" in mime_type else "ogg"
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    "https://api.openai.com/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {self.settings.openai_api_key}"},
                    files={"file": (f"voice.{ext}", raw, mime_type)},
                    data={"model": "whisper-1", "language": "hi"},
                )
            if resp.status_code < 300:
                return str(resp.json().get("text", "")).strip()
        except Exception:
            pass
        return ""

    def _transcribe_gemini(self, audio_base64: str, mime_type: str) -> str:
        """Call Gemini Multimodal audio transcription."""
        try:
            b64_data = audio_base64.split(",")[-1]
            url = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"gemini-2.0-flash:generateContent?key={self.settings.gemini_api_key}"
            )
            payload = {
                "contents": [
                    {
                        "parts": [
                            {"text": "Transcribe this Indian agri-input retailer voice note into plain Hindi/Hinglish text only."},
                            {"inline_data": {"mime_type": mime_type, "data": b64_data}},
                        ]
                    }
                ]
            }
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(url, json=payload)
            if resp.status_code < 300:
                return str(resp.json()["candidates"][0]["content"]["parts"][0]["text"]).strip()
        except Exception:
            pass
        return ""
