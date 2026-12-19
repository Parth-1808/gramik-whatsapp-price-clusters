from __future__ import annotations

import hashlib
import hmac
import json
from collections.abc import Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import Conversation, Message, Product, Retailer
from app.main import create_app
from app.services.nlu import HinglishNLU
from app.services.stt import VoiceNoteTranscriber
from scripts.seed_data import seed_all


@pytest.fixture()
def api_client(db_session: Session) -> Generator[tuple[TestClient, Settings], None, None]:
    """Provide FastAPI TestClient wired to isolated SQLite test DB and test Settings."""
    test_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="simulator",
        whatsapp_verify_token="test_verify_token",
        whatsapp_app_secret="test_app_secret_123",
    )
    app = create_app(custom_settings=test_settings)

    def _override_db() -> Generator[Session, None, None]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    # Also patch webhook module's Depends(get_settings) via dependency_overrides.
    with TestClient(app) as client:
        yield client, test_settings

    app.dependency_overrides.clear()


def test_whatsapp_webhook_verification_challenge(api_client: tuple[TestClient, Settings]) -> None:
    """GET /webhook/whatsapp validates hub.verify_token and echoes hub.challenge."""
    client, _ = api_client

    ok_resp = client.get(
        "/webhook/whatsapp",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": "test_verify_token",
            "hub.challenge": "987654321",
        },
    )
    assert ok_resp.status_code == 200
    assert ok_resp.text == "987654321"

    bad_resp = client.get(
        "/webhook/whatsapp",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": "wrong_token",
            "hub.challenge": "987654321",
        },
    )
    assert bad_resp.status_code == 403


def test_whatsapp_webhook_hmac_and_idempotency(
    api_client: tuple[TestClient, Settings],
    db_session: Session,
) -> None:
    """POST /webhook/whatsapp verifies X-Hub-Signature-256 and deduplicates wa_message_id."""
    client, test_settings = api_client
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "waba-1",
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "messaging_product": "whatsapp",
                            "contacts": [{"profile": {"name": "Ramesh Sharma"}, "wa_id": "919795009999"}],
                            "messages": [
                                {
                                    "from": "919795009999",
                                    "id": "wamid.unique.001",
                                    "timestamp": "1766100000",
                                    "type": "text",
                                    "text": {"body": "Namaste"},
                                }
                            ],
                        },
                    }
                ],
            }
        ],
    }
    raw_bytes = json.dumps(payload).encode("utf-8")

    # Missing or invalid HMAC signature must be rejected when app_secret is set.
    bad_sig_resp = client.post(
        "/webhook/whatsapp",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "X-Hub-Signature-256": "sha256=deadbeef"},
    )
    assert bad_sig_resp.status_code == 401

    valid_sig = "sha256=" + hmac.new(
        test_settings.whatsapp_app_secret.encode("utf-8"),
        raw_bytes,
        hashlib.sha256,
    ).hexdigest()

    first_resp = client.post(
        "/webhook/whatsapp",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "X-Hub-Signature-256": valid_sig},
    )
    assert first_resp.status_code == 200
    body1 = first_resp.json()
    assert body1["processed"] == 1
    assert body1["duplicates_skipped"] == 0
    assert "Language chunein" in body1["replies"][0]["body"]

    # Duplicate Meta delivery with same wa_message_id must be skipped idempotently.
    second_resp = client.post(
        "/webhook/whatsapp",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "X-Hub-Signature-256": valid_sig},
    )
    assert second_resp.status_code == 200
    body2 = second_resp.json()
    assert body2["processed"] == 0
    assert body2["duplicates_skipped"] == 1


def test_simulator_and_rest_apis_end_to_end(
    api_client: tuple[TestClient, Settings],
    db_session: Session,
) -> None:
    """Verify catalog, price runs, retailers, and simulator WhatsApp endpoints work together."""
    seed_all(db_session)
    client, _ = api_client

    assert client.get("/api/whatsapp/config").status_code == 200
    locs = client.get("/api/catalog/locations").json()
    assert len(locs) == 4

    prices = client.get("/api/catalog/prices/current", params={"district": "Barabanki"}).json()
    assert len(prices) == 28

    run_resp = client.post("/api/runs/trigger", json={"shock_district": "Lucknow", "shock_pct": 3.5})
    assert run_resp.status_code == 200
    assert run_resp.json()["rows_in"] == 112

    runs_list = client.get("/api/runs").json()
    assert len(runs_list) == 25

    retailers = client.get("/api/retailers", params={"search": "Sharma"}).json()
    assert len(retailers) >= 1
    retailer_id = retailers[0]["id"]
    phone = retailers[0]["phone"]

    sim_resp = client.post(
        "/api/simulator/whatsapp",
        json={"phone": phone, "body": "DAP ka rate", "msg_type": "text"},
    )
    assert sim_resp.status_code == 200
    assert sim_resp.json()["processed"] == 1

    msgs = client.get(f"/api/retailers/{retailer_id}/messages").json()
    assert len(msgs) >= 2
    assert msgs[-2]["direction"] == "inbound"
    assert msgs[-1]["direction"] == "outbound_bot"


def test_meta_cloud_api_png_qr_upload_audio_download_and_simulator_gate(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify real Meta mode gates simulator endpoint, uploads PNG QR media, and downloads audio notes."""
    seed_all(db_session)
    meta_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="meta",
        whatsapp_verify_token="meta_verify",
        whatsapp_app_secret="",
        whatsapp_phone_number_id="100200300",
        whatsapp_access_token="EAATestToken",
        openai_api_key="sk-test-whisper",
        stt_provider="auto",
        nlu_provider="offline",
    )

    recorded_calls: list[tuple[str, str, dict | None]] = []
    msg_seq = {"n": 0}

    class FakeResp:
        def __init__(self, status_code: int, json_data: dict | None = None, content: bytes = b"") -> None:
            self.status_code = status_code
            self._json = json_data or {}
            self.content = content
            self.text = json.dumps(self._json)

        def json(self) -> dict:
            return self._json

    class FakeHttpxClient:
        def __init__(self, **_kwargs) -> None:
            pass

        def __enter__(self) -> "FakeHttpxClient":
            return self

        def __exit__(self, *_args) -> None:
            return None

        def get(self, url: str, **_kwargs) -> FakeResp:
            recorded_calls.append(("GET", url, None))
            if "graph.facebook.com" in url:
                return FakeResp(200, {"url": "https://cdn.meta.test/audio.ogg", "mime_type": "audio/ogg"})
            return FakeResp(200, content=b"OggS_fake_audio_bytes")

        def post(self, url: str, **kwargs) -> FakeResp:
            payload = kwargs.get("json")
            recorded_calls.append(("POST", url, payload))
            if url.endswith("/media"):
                return FakeResp(200, {"id": "media_qr_png_999"})
            if "audio/transcriptions" in url:
                return FakeResp(200, {"text": "20 bag dap bhejo"})
            msg_seq["n"] += 1
            return FakeResp(200, {"messages": [{"id": f"wamid.meta.real.{msg_seq['n']}"}]})

    monkeypatch.setattr("app.services.transport.httpx.Client", FakeHttpxClient)
    monkeypatch.setattr("app.services.stt.httpx.Client", FakeHttpxClient)

    app = create_app(custom_settings=meta_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: meta_settings

    with TestClient(app) as client:
        cfg = client.get("/api/whatsapp/config").json()
        assert cfg["mode"] == "meta"
        assert cfg["live_ready"] is False  # app_secret empty in this test
        assert cfg["simulator_enabled"] is False

        # Simulator endpoint is blocked when WHATSAPP_MODE=meta.
        sim_blocked = client.post(
            "/api/simulator/whatsapp",
            json={"phone": "+919795000000", "body": "DAP ka rate"},
        )
        assert sim_blocked.status_code == 403

        # 1. Real Meta voice-note webhook arrives with media ID -> downloaded & transcribed via Whisper.
        audio_webhook = {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "id": "waba-live",
                    "changes": [
                        {
                            "field": "messages",
                            "value": {
                                "contacts": [{"profile": {"name": "Ramesh Sharma"}, "wa_id": "919795000000"}],
                                "messages": [
                                    {
                                        "from": "919795000000",
                                        "id": "wamid.live.audio.1",
                                        "timestamp": "1766100100",
                                        "type": "audio",
                                        "audio": {"id": "meta_audio_555", "mime_type": "audio/ogg"},
                                    }
                                ],
                            },
                        }
                    ],
                }
            ],
        }
        r_audio = client.post("/webhook/whatsapp", json=audio_webhook)
        assert r_audio.status_code == 200
        assert "IFFCO DAP 50kg x 20" in r_audio.json()["replies"][0]["body"]

        # 2. Retailer confirms ("1") -> triggers Meta /media PNG QR upload + /messages type=image!
        confirm_webhook = {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "id": "waba-live",
                    "changes": [
                        {
                            "field": "messages",
                            "value": {
                                "contacts": [{"profile": {"name": "Ramesh Sharma"}, "wa_id": "919795000000"}],
                                "messages": [
                                    {
                                        "from": "919795000000",
                                        "id": "wamid.live.confirm.2",
                                        "timestamp": "1766100150",
                                        "type": "text",
                                        "text": {"body": "1"},
                                    }
                                ],
                            },
                        }
                    ],
                }
            ],
        }
        r_confirm = client.post("/webhook/whatsapp", json=confirm_webhook)
        assert r_confirm.status_code == 200
        assert any(u.endswith("/media") for m, u, _ in recorded_calls if m == "POST")
        assert any(
            p and p.get("type") == "image" and p.get("image", {}).get("id") == "media_qr_png_999"
            for m, _, p in recorded_calls
            if m == "POST"
        )


def test_vercel_cron_endpoint_security_and_idempotency(db_session: Session) -> None:
    """Verify POST /api/runs/cron enforces CRON_SECRET and runs idempotently within the slot."""
    seed_all(db_session)
    cron_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        cron_secret="super_secret_cron_token_1234",
    )
    app = create_app(custom_settings=cron_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: cron_settings

    with TestClient(app) as client:
        unauth = client.post("/api/runs/cron")
        assert unauth.status_code == 401

        ok1 = client.post(
            "/api/runs/cron",
            headers={"Authorization": "Bearer super_secret_cron_token_1234"},
        )
        assert ok1.status_code == 200
        assert ok1.json()["duplicate_skipped"] is False

        ok2 = client.post(
            "/api/runs/cron",
            headers={"Authorization": "Bearer super_secret_cron_token_1234"},
        )
        assert ok2.status_code == 200
        assert ok2.json()["duplicate_skipped"] is True


def test_alert_order_handover_status_and_sarvam_fallback(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify PRICE_ALERT_SENT allows explicit SKU orders, HUMAN_HANDOVER responds cleanly, and Sarvam AI NLU/STT work."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).order_by(Retailer.id))
    assert retailer is not None
    conv = Conversation(retailer_id=retailer.id, state="PRICE_ALERT_SENT", context_json={})
    db_session.add(conv)
    db_session.commit()

    test_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        sarvam_api_key="test_sarvam_key",
        sarvam_chat_model="deepseekv4.1-flash-1214",
        sarvam_stt_model="saaras:v4",
    )

    class _FakeResp:
        def __init__(self, payload: dict) -> None:
            self._payload = payload
            self.status_code = 200

        def json(self) -> dict:
            return self._payload

    captured_calls: list[tuple[str, dict]] = []

    class _FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

        def post(self, url: str, headers=None, json=None, files=None, data=None):
            captured_calls.append((url, dict(headers or {})))
            if url.endswith("/v2/chat/completions"):
                return _FakeResp(
                    {
                        "choices": [
                            {"message": {"content": '<think>ok</think>```json\n{"intent": "RATE_QUERY", "sku_id": 1, "qty": null}\n```'}}
                        ]
                    }
                )
            if url.endswith("/speech-to-text"):
                assert data and data.get("model") == "saaras:v4"
                assert data.get("mode") == "codemix"
                return _FakeResp({"transcript": "IFFCO DAP 50kg ka 15 bag order karo"})
            raise AssertionError(f"Unexpected URL {url}")

    monkeypatch.setattr("app.services.nlu.httpx.Client", _FakeClient)
    monkeypatch.setattr("app.services.stt.httpx.Client", _FakeClient)

    # 1. Ambiguous phrase triggers Sarvam DeepSeek V4.1 Flash fallback cleanly.
    products = db_session.scalars(select(Product).order_by(Product.id)).all()
    nlu_res = HinglishNLU(settings=test_settings).parse("kheti ke liye wahi purana saman batao", products)
    assert nlu_res.intent == "RATE_QUERY"
    assert nlu_res.sku_id == 1
    assert nlu_res.source == "llm_fallback"
    assert any(u == "https://api.sarvam.ai/v2/chat/completions" for u, _ in captured_calls)

    # 2. Voice bytes route through Sarvam Saaras v4 STT.
    stt_res = VoiceNoteTranscriber(settings=test_settings).transcribe(audio_bytes=b"OggS-fake", mime_type="audio/ogg")
    assert stt_res.success is True
    assert stt_res.provider == "sarvam_saaras"
    assert "IFFCO DAP 50kg" in stt_res.text

    # 3. Direct explicit order while in PRICE_ALERT_SENT executes order flow cleanly (instead of premature escalation).
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: test_settings
    with TestClient(app) as client:
        r_order = client.post(
            "/api/simulator/whatsapp",
            json={"phone": retailer.phone, "body": "20 bag DAP order karein"},
        )
        assert r_order.status_code == 200
        assert "Cart:" in r_order.json()["replies"][0]["body"]

        # Confirm -> AWAITING_UTR -> tapping "1" yields payment prompt instead of generic error.
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "1"})
        r_hint = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "1"})
        assert "12-digit UTR" in r_hint.json()["replies"][0]["body"]

        # Explicit "agent" -> HUMAN_HANDOVER -> repeated "2" reminds agent name instead of silence.
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "agent"})
        r_repeat = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "2"})
        assert len(r_repeat.json()["replies"]) == 1
        assert "queue mein hain" in r_repeat.json()["replies"][0]["body"]
