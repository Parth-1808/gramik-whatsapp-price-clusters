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
from app.db.models import Conversation, Retailer
from app.main import create_app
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
        sarvam_api_key="",
    )
    app = create_app(custom_settings=test_settings)

    def _override_db() -> Generator[Session, None, None]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    with TestClient(app) as client:
        yield client, test_settings

    app.dependency_overrides.clear()


def test_whatsapp_webhook_verification_challenge(api_client: tuple[TestClient, Settings]) -> None:
    """GET /webhook/whatsapp validates hub.verify_token and echoes hub.challenge."""
    client, _ = api_client
    ok_resp = client.get(
        "/webhook/whatsapp",
        params={"hub.mode": "subscribe", "hub.verify_token": "test_verify_token", "hub.challenge": "987654321"},
    )
    assert ok_resp.status_code == 200
    assert ok_resp.text == "987654321"

    bad_resp = client.get(
        "/webhook/whatsapp",
        params={"hub.mode": "subscribe", "hub.verify_token": "wrong_token", "hub.challenge": "987654321"},
    )
    assert bad_resp.status_code == 403


def test_whatsapp_webhook_hmac_and_idempotency(api_client: tuple[TestClient, Settings]) -> None:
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

    bad_sig = client.post(
        "/webhook/whatsapp",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "X-Hub-Signature-256": "sha256=deadbeef"},
    )
    assert bad_sig.status_code == 401

    valid_sig = "sha256=" + hmac.new(
        test_settings.whatsapp_app_secret.encode("utf-8"),
        raw_bytes,
        hashlib.sha256,
    ).hexdigest()

    first = client.post(
        "/webhook/whatsapp",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "X-Hub-Signature-256": valid_sig},
    )
    assert first.status_code == 200
    assert first.json()["processed"] == 1
    assert first.json()["duplicates_skipped"] == 0
    assert "Language chunein" in first.json()["replies"][0]["body"]

    dup = client.post(
        "/webhook/whatsapp",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "X-Hub-Signature-256": valid_sig},
    )
    assert dup.status_code == 200
    assert dup.json()["processed"] == 0
    assert dup.json()["duplicates_skipped"] == 1


def test_simulator_and_rest_apis_end_to_end(api_client: tuple[TestClient, Settings], db_session: Session) -> None:
    """Verify catalog, price runs, retailers, and simulator WhatsApp endpoints work together."""
    seed_all(db_session)
    client, _ = api_client

    assert client.get("/api/whatsapp/config").status_code == 200
    assert len(client.get("/api/catalog/locations").json()) == 4
    assert len(client.get("/api/catalog/prices/current", params={"district": "Barabanki"}).json()) == 28

    run_resp = client.post("/api/runs/trigger", json={"shock_district": "Lucknow", "shock_pct": 3.5})
    assert run_resp.status_code == 200
    assert run_resp.json()["rows_in"] == 112
    assert len(client.get("/api/runs").json()) == 25

    retailers = client.get("/api/retailers", params={"search": "Sharma"}).json()
    assert len(retailers) >= 1
    sim_resp = client.post(
        "/api/simulator/whatsapp",
        json={"phone": retailers[0]["phone"], "body": "DAP ka rate"},
    )
    assert sim_resp.status_code == 200
    assert sim_resp.json()["processed"] == 1

    msgs = client.get(f"/api/retailers/{retailers[0]['id']}/messages").json()
    assert len(msgs) >= 2
    assert msgs[-2]["direction"] == "inbound"
    assert msgs[-1]["direction"] == "outbound_bot"


def test_meta_mode_gates_simulator_and_sends_text_reply(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify WHATSAPP_MODE=meta disables simulator endpoint and sends replies via Meta Graph API."""
    seed_all(db_session)
    meta_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="meta",
        whatsapp_verify_token="meta_verify",
        whatsapp_app_secret="",
        whatsapp_phone_number_id="100200300",
        whatsapp_access_token="EAATestToken",
    )

    sent_payloads: list[dict] = []

    class FakeResp:
        status_code = 200
        text = "{}"

        def json(self) -> dict:
            return {"messages": [{"id": "wamid.meta.real.1"}]}

    class FakeHttpxClient:
        def __init__(self, **_kwargs) -> None:
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args) -> None:
            return None

        def post(self, _url: str, **kwargs):
            sent_payloads.append(kwargs.get("json") or {})
            return FakeResp()

    monkeypatch.setattr("app.services.transport.httpx.Client", FakeHttpxClient)

    app = create_app(custom_settings=meta_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: meta_settings

    with TestClient(app) as client:
        assert client.get("/api/whatsapp/config").json()["simulator_enabled"] is False
        assert client.post("/api/simulator/whatsapp", json={"phone": "+919795000000", "body": "DAP"}).status_code == 403

        webhook_body = {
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
                                        "id": "wamid.live.text.1",
                                        "timestamp": "1766100100",
                                        "type": "text",
                                        "text": {"body": "DAP ka rate"},
                                    }
                                ],
                            },
                        }
                    ],
                }
            ],
        }
        r = client.post("/webhook/whatsapp", json=webhook_body)
        assert r.status_code == 200
        assert len(sent_payloads) == 1
        assert sent_payloads[0]["type"] == "text"
        assert "IFFCO DAP 50kg" in sent_payloads[0]["text"]["body"]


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
        assert client.post("/api/runs/cron").status_code == 401

        ok1 = client.post("/api/runs/cron", headers={"Authorization": "Bearer super_secret_cron_token_1234"})
        assert ok1.status_code == 200
        assert ok1.json()["duplicate_skipped"] is False

        ok2 = client.post("/api/runs/cron", headers={"Authorization": "Bearer super_secret_cron_token_1234"})
        assert ok2.status_code == 200
        assert ok2.json()["duplicate_skipped"] is True


def test_alert_explicit_order_and_handover_reminder(db_session: Session) -> None:
    """Verify explicit orders bypass alert escalation and repeated '2' in handover reminds agent name."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).order_by(Retailer.id))
    assert retailer is not None
    db_session.add(Conversation(retailer_id=retailer.id, state="PRICE_ALERT_SENT", context_json={}))
    db_session.commit()

    test_settings = Settings(app_env="test", auto_start_scheduler=False, sarvam_api_key="")
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: test_settings

    with TestClient(app) as client:
        r_order = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "20 bag DAP order karein"})
        assert r_order.status_code == 200
        assert "Cart:" in r_order.json()["replies"][0]["body"]

        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "agent"})
        r_repeat = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "2"})
        assert len(r_repeat.json()["replies"]) == 1
        assert "queue mein hain" in r_repeat.json()["replies"][0]["body"]
