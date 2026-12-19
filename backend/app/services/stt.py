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
        audio_bytes: bytes | None = None,
        mime_type: str = "audio/ogg",
    ) -> TranscriptionResult:
        """Transcribe audio payload into Hindi/Hinglish text for the bot NLU."""
        if transcript_hint and transcript_hint.strip():
            return TranscriptionResult(
                text=transcript_hint.strip(),
                provider="voice_note_transcript",
                success=True,
            )

        raw_bytes = audio_bytes
        if raw_bytes is None and audio_base64:
            try:
                raw_bytes = base64.b64decode(audio_base64.split(",")[-1])
            except Exception:
                raw_bytes = None

        if raw_bytes and self.settings.stt_provider != "offline":
            pref = (self.settings.stt_provider or "auto").lower()
            if self.settings.sarvam_api_key and pref in {"auto", "sarvam"}:
                text = self._transcribe_sarvam(raw_bytes, mime_type)
                if text:
                    return TranscriptionResult(text=text, provider="sarvam_saaras", success=True)
            if self.settings.openai_api_key and pref in {"auto", "openai"}:
                text = self._transcribe_whisper(raw_bytes, mime_type)
                if text:
                    return TranscriptionResult(text=text, provider="openai_whisper", success=True)
            if self.settings.gemini_api_key and pref in {"auto", "gemini"}:
                text = self._transcribe_gemini(raw_bytes, mime_type)
                if text:
                    return TranscriptionResult(text=text, provider="gemini_audio", success=True)

        return TranscriptionResult(text="", provider="unavailable", success=False)

    def _transcribe_sarvam(self, raw: bytes, mime_type: str) -> str:
        """Call Sarvam AI Saaras STT API optimized for Hindi/Hinglish code-mixed voice notes."""
        try:
            ext = "webm" if "webm" in mime_type else "ogg"
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    "https://api.sarvam.ai/speech-to-text",
                    headers={"api-subscription-key": self.settings.sarvam_api_key},
                    files={"file": (f"voice.{ext}", raw, mime_type.split(";")[0])},
                    data={
                        "model": self.settings.sarvam_stt_model or "saaras:v4",
                        "mode": "codemix",
                    },
                )
            if resp.status_code < 300:
                return str(resp.json().get("transcript", "")).strip()
        except Exception:
            pass
        return ""

    def _transcribe_whisper(self, raw: bytes, mime_type: str) -> str:
        """Call OpenAI Whisper API on raw audio bytes."""
        try:
            ext = "webm" if "webm" in mime_type else "ogg"
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    "https://api.openai.com/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {self.settings.openai_api_key}"},
                    files={"file": (f"voice.{ext}", raw, mime_type.split(";")[0])},
                    data={"model": "whisper-1", "language": "hi"},
                )
            if resp.status_code < 300:
                return str(resp.json().get("text", "")).strip()
        except Exception:
            pass
        return ""

    def _transcribe_gemini(self, raw: bytes, mime_type: str) -> str:
        """Call Gemini Multimodal audio transcription."""
        try:
            b64_data = base64.b64encode(raw).decode("ascii")
            url = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"gemini-2.0-flash:generateContent?key={self.settings.gemini_api_key}"
            )
            payload = {
                "contents": [
                    {
                        "parts": [
                            {"text": "Transcribe this Indian agri-input retailer voice note into plain Hindi/Hinglish text only."},
                            {"inline_data": {"mime_type": mime_type.split(";")[0], "data": b64_data}},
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
