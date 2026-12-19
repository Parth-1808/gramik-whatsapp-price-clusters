from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import Cluster, Conversation, Retailer
from app.main import create_app
from scripts.seed_data import seed_all


def _make_client(db_session: Session, sarvam_key: str = "") -> TestClient:
    test_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="simulator",
        sarvam_api_key=sarvam_key,
    )
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: test_settings
    return TestClient(app)


def test_m6_cluster_handover_console_queue_and_reply_roundtrip(db_session: Session) -> None:
    """Verify handover routes directly to cluster's agent, shows live prices, and delivers replies to WhatsApp."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).where(Retailer.district == "Barabanki").order_by(Retailer.id))
    assert retailer is not None

    with _make_client(db_session) as client:
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "DAP ka rate"})
        r_esc = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "3"})
        assert "se jod rahe hain" in r_esc.json()["replies"][0]["body"]

        conv = db_session.scalar(select(Conversation).where(Conversation.retailer_id == retailer.id))
        assert conv is not None and conv.state == "HUMAN_HANDOVER"
        cluster = db_session.get(Cluster, conv.cluster_id)
        assert cluster is not None and conv.agent_id == cluster.agent_id

        queue = client.get("/api/console/queue", params={"agent_id": conv.agent_id}).json()
        assert len(queue) == 1
        item = queue[0]
        assert item["retailer"]["id"] == retailer.id
        assert item["cluster"]["id"] == cluster.id
        assert len(item["cluster"]["members"]) >= 1
        assert len(item["cluster"]["trend_24h"]) >= 1

        reply_resp = client.post(
            f"/api/console/chats/{conv.id}/reply",
            json={
                "agent_id": conv.agent_id,
                "body": "Namaste Sharma ji, DAP ka aaj ka best rate Rs. 1,340 hai. Kitna chahiye?",
            },
        )
        assert reply_resp.status_code == 200

        wa_msgs = client.get(f"/api/retailers/{retailer.id}/messages").json()
        assert wa_msgs[-1]["direction"] == "outbound_agent"
        assert "best rate Rs. 1,340" in wa_msgs[-1]["body"]

        # Resolve returns chat cleanly to IDLE bot mode.
        resolve_resp = client.post(f"/api/console/chats/{conv.id}/resolve")
        assert resolve_resp.status_code == 200
        db_session.refresh(conv)
        assert conv.state == "IDLE"


def test_m6_bot_fallback_and_price_alert_reply_escalate(db_session: Session) -> None:
    """Verify 2 unknown messages escalate to human agent, and replying '2' to a price alert escalates."""
    seed_all(db_session)
    retailers = db_session.scalars(select(Retailer).order_by(Retailer.id).limit(2)).all()
    r1, r2 = retailers[0], retailers[1]

    with _make_client(db_session) as client:
        # Unknown #1 -> polite fallback prompt; Unknown #2 -> handover
        miss1 = client.post("/api/simulator/whatsapp", json={"phone": r1.phone, "body": "blabla xyz"})
        assert "samajh nahi aaya" in miss1.json()["replies"][0]["body"].lower() or "didn't catch" in miss1.json()["replies"][0]["body"].lower()

        miss2 = client.post("/api/simulator/whatsapp", json={"phone": r1.phone, "body": "random text"})
        assert "se jod rahe hain" in miss2.json()["replies"][0]["body"] or "connecting you" in miss2.json()["replies"][0]["body"].lower()

        # Price alert reply "2" -> handover
        conv2 = Conversation(retailer_id=r2.id, state="PRICE_ALERT_SENT", context_json={})
        db_session.add(conv2)
        db_session.commit()

        esc = client.post("/api/simulator/whatsapp", json={"phone": r2.phone, "body": "2"})
        assert "se jod rahe hain" in esc.json()["replies"][0]["body"] or "connecting you" in esc.json()["replies"][0]["body"].lower()


def test_bot_stays_automated_in_handover_and_uses_sarvam_ai(db_session: Session, monkeypatch) -> None:
    """Verify Sarvam AI handles '40 kg' pack clarification and bot answers rates even during HUMAN_HANDOVER."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).where(Retailer.district == "Barabanki").order_by(Retailer.id))
    assert retailer is not None

    class FakeResp:
        status_code = 200
        text = ""

        def json(self) -> dict:
            return {
                "choices": [
                    {
                        "message": {
                            "content": '{"intent":"GENERAL_REPLY","sku_id":1,"qty":null,"reply":"DAP 50kg bag mein aata hai. Kitne bag chahiye?"}'
                        }
                    }
                ]
            }

    class FakeClient:
        def __init__(self, **_kwargs) -> None:
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args) -> None:
            return None

        def post(self, url: str, **_kwargs):
            assert url == "https://api.sarvam.ai/v2/chat/completions"
            return FakeResp()

    monkeypatch.setattr("app.services.nlu.httpx.Client", FakeClient)

    with _make_client(db_session, sarvam_key="test_sarvam_key") as client:
        # Escalate to human first, then send rate query + "40 kg"
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "agent"})
        r_rate = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "DAP ka rate"})
        assert "IFFCO DAP 50kg" in r_rate.json()["replies"][0]["body"]

        r_wt = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "40 kg"})
        wt_reply = r_wt.json()["replies"][0]
        assert "50kg bag" in wt_reply["body"]
        assert wt_reply["metadata"]["source"] == "sarvam_ai"
