from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import Agent, Cluster, Conversation, Order, PaymentTransaction, Retailer
from app.main import create_app
from scripts.seed_data import seed_all


def _make_client(db_session: Session, max_chats: int = 4) -> TestClient:
    test_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="simulator",
        nlu_provider="offline",
        stt_provider="offline",
        max_active_chats_per_agent=max_chats,
    )
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_settings] = lambda: test_settings
    return TestClient(app)


def test_m6_cluster_handover_console_queue_and_reply_roundtrip(db_session: Session) -> None:
    """Verify handover routes to cluster agent, shows live prices, and delivers agent reply to WhatsApp."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).where(Retailer.district == "Barabanki").order_by(Retailer.id))
    assert retailer is not None

    with _make_client(db_session) as client:
        # Retailer checks DAP rate, then taps 3 (Agent se baat karein)
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "DAP ka rate"})
        r_esc = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "3"})
        assert "se jod rahe hain" in r_esc.json()["replies"][0]["body"]

        conv = db_session.scalar(select(Conversation).where(Conversation.retailer_id == retailer.id))
        assert conv is not None and conv.state == "HUMAN_HANDOVER"
        cluster = db_session.get(Cluster, conv.cluster_id)
        assert cluster is not None and conv.agent_id == cluster.agent_id

        # Agent opens console queue and sees live cluster prices + 24h trend next to the chat.
        queue = client.get("/api/console/queue", params={"agent_id": conv.agent_id}).json()
        assert len(queue) == 1
        item = queue[0]
        assert item["retailer"]["id"] == retailer.id
        assert item["cluster"]["id"] == cluster.id
        assert len(item["cluster"]["members"]) >= 1
        assert len(item["cluster"]["trend_24h"]) >= 1

        # Agent replies from web console -> delivered back to retailer's WhatsApp log.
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


def test_agent_load_balancing_overflow_routes_to_backup_agent(db_session: Session) -> None:
    """Verify Bonus #3: when cluster primary agent reaches max chats, overflow routes to backup agent."""
    seed_all(db_session)
    bbk_retailers = db_session.scalars(
        select(Retailer).where(Retailer.district == "Barabanki").order_by(Retailer.id).limit(3)
    ).all()
    assert len(bbk_retailers) == 3

    with _make_client(db_session, max_chats=2) as client:
        assigned_ids: list[int] = []
        balanced_flags: list[bool] = []
        for ret in bbk_retailers:
            client.post("/api/simulator/whatsapp", json={"phone": ret.phone, "body": "DAP ka rate"})
            client.post("/api/simulator/whatsapp", json={"phone": ret.phone, "body": "3"})
            conv = db_session.scalar(select(Conversation).where(Conversation.retailer_id == ret.id))
            assert conv is not None
            assigned_ids.append(conv.agent_id)
            balanced_flags.append(conv.is_load_balanced)

        # First two go to primary agent; 3rd overflows to a backup agent.
        assert assigned_ids[0] == assigned_ids[1]
        assert balanced_flags[0] is False and balanced_flags[1] is False
        assert assigned_ids[2] != assigned_ids[0]
        assert balanced_flags[2] is True


def test_upi_utr_verification_fraud_guard_and_dark_store_routing(db_session: Session) -> None:
    """Verify UPI QR -> UTR sharing -> duplicate UTR guard -> agent verify -> multi-stop route batching."""
    seed_all(db_session)
    bbk_retailers = db_session.scalars(
        select(Retailer).where(Retailer.district == "Barabanki").order_by(Retailer.id).limit(2)
    ).all()
    r1, r2 = bbk_retailers[0], bbk_retailers[1]

    with _make_client(db_session) as client:
        # Retailer 1 places 20-bag DAP order (1,000 kg) and submits UTR 435612980123.
        client.post("/api/simulator/whatsapp", json={"phone": r1.phone, "body": "20 bag dap bhejo"})
        client.post("/api/simulator/whatsapp", json={"phone": r1.phone, "body": "1"})
        utr_resp = client.post("/api/simulator/whatsapp", json={"phone": r1.phone, "body": "UTR 435612980123"})
        assert "verify karke dispatch confirm karenge" in utr_resp.json()["replies"][0]["body"]

        # Retailer 2 places 10-bag DAP order (500 kg) and attempts to reuse Retailer 1's UTR -> blocked!
        client.post("/api/simulator/whatsapp", json={"phone": r2.phone, "body": "10 bag dap bhejo"})
        client.post("/api/simulator/whatsapp", json={"phone": r2.phone, "body": "1"})
        dup_utr_resp = client.post("/api/simulator/whatsapp", json={"phone": r2.phone, "body": "435612980123"})
        dup_msg = dup_utr_resp.json()["replies"][0]["body"].lower()
        assert "already used" in dup_msg or "pehle se kisi aur order" in dup_msg

        # Retailer 2 submits their own valid UTR 998877665544.
        ok_utr_resp = client.post("/api/simulator/whatsapp", json={"phone": r2.phone, "body": "998877665544"})
        assert "998877665544" in ok_utr_resp.json()["replies"][0]["body"]

        # Agent verifies Retailer 1's UTR in Console -> order paid + WhatsApp confirmation + route updated.
        txn1 = db_session.scalar(select(PaymentTransaction).where(PaymentTransaction.utr_number == "435612980123"))
        assert txn1 is not None
        agent = db_session.scalar(select(Agent).order_by(Agent.id))
        assert agent is not None

        verify_resp = client.post(
            f"/api/console/payments/{txn1.id}/verify",
            json={"agent_id": agent.id, "approved": True, "notes": "Matched bank statement"},
        )
        assert verify_resp.status_code == 200
        assert verify_resp.json()["status"] == "verified"
        assert verify_resp.json()["route_code"].startswith("RT-BBK-")

        # Verify DeliveryRoute batches both Barabanki orders cleanly onto 1 Tata Ace route (1,500 kg).
        routes = client.get("/api/routes").json()
        assert len(routes) >= 1
        bbk_route = routes[0]
        assert bbk_route["total_weight_kg"] == 1500.0
        assert bbk_route["vehicle_type"] == "Tata Ace (1.5T)"
        assert len(bbk_route["stops"]) == 2
        assert [s["stop_sequence"] for s in bbk_route["stops"]] == [1, 2]

        # Advance route to in_transit -> orders update cleanly.
        disp_resp = client.post(f"/api/routes/{bbk_route['id']}/status", json={"status": "in_transit"})
        assert disp_resp.status_code == 200
        order1 = db_session.scalar(select(Order).where(Order.retailer_id == r1.id))
        assert order1 is not None and order1.status == "dispatched"
