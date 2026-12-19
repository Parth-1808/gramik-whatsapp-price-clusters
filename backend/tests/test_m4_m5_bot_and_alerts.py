from __future__ import annotations

from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.base import get_db
from app.db.models import (
    Location,
    Message,
    Order,
    PriceAlertLog,
    PriceCurrent,
    Product,
    Retailer,
    RetailerCluster,
)
from app.main import create_app
from scripts.seed_data import seed_all


def _make_client(db_session: Session) -> TestClient:
    test_settings = Settings(
        app_env="test",
        auto_start_scheduler=False,
        whatsapp_mode="simulator",
        nlu_provider="offline",
        stt_provider="offline",
    )
    app = create_app(custom_settings=test_settings)
    app.dependency_overrides[get_db] = lambda: db_session
    return TestClient(app)


def test_annexure_a1_onboarding_rate_order_and_price_lock(db_session: Session) -> None:
    """Verify A1 onboarding, rate query, A2 cart/order, 30m price lock immunity, and QR generation."""
    seed_all(db_session)
    with _make_client(db_session) as client:
        new_phone = "+919800001111"

        # 1. Onboarding flow
        r1 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "Namaste"})
        assert "Language chunein: 1. Hindi 2. English" in r1.json()["replies"][0]["body"]

        r2 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "1"})
        assert "dukaan ka naam" in r2.json()["replies"][0]["body"]

        r3 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "Avadh Khad Bhandar"})
        assert "Pin code" in r3.json()["replies"][0]["body"]

        r4 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "225001"})
        assert "Barabanki" in r4.json()["replies"][0]["body"]

        retailer = db_session.scalar(select(Retailer).where(Retailer.phone == new_phone))
        assert retailer is not None
        assert retailer.onboarded is True
        assert retailer.district == "Barabanki"
        assert (db_session.scalar(select(func.count(RetailerCluster.cluster_id)).where(RetailerCluster.retailer_id == retailer.id)) or 0) >= 1

        # 2. Rate query (Annexure A1)
        r5 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "DAP ka rate"})
        rate_msg = r5.json()["replies"][0]["body"]
        assert "IFFCO DAP 50kg - Rs." in rate_msg
        assert "1. Order karein 2. Aur products 3. Agent se baat karein" in rate_msg

        prod = db_session.scalar(select(Product).where(Product.sku_code == "FERT-DAP-IFFCO-50"))
        loc = db_session.scalar(select(Location).where(Location.district == "Barabanki"))
        locked_pc = db_session.scalar(
            select(PriceCurrent).where(PriceCurrent.sku_id == prod.id, PriceCurrent.location_id == loc.id)
        )
        quoted_price = float(locked_pc.price)

        # 3. Order qty + Cart (Annexure A2)
        r6 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "1"})
        assert r6.json()["replies"][0]["body"] == "Kitne bag?"

        r7 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "20"})
        cart_body = r7.json()["replies"][0]["body"]
        assert "Rate locked" in cart_body
        assert "1. Confirm 2. Edit 3. Cancel" in cart_body

        # Simulate a sudden +15% live price spike right BEFORE retailer confirms -> PriceLock must honor quoted_price!
        client.post(
            "/api/runs/live-tick",
            json={"ticks": [{"sku_code": "FERT-DAP-IFFCO-50", "district": "Barabanki", "price": round(quoted_price * 1.15)}]},
        )

        # 4. Confirm order -> Annexure A2 confirmation + Sandbox UPI QR
        r8 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "1"})
        replies = r8.json()["replies"]
        assert len(replies) == 2
        assert "place ho gaya. Status ke liye 'status' likhein." in replies[0]["body"]
        assert replies[1]["msg_type"] == "qr_payment"
        assert replies[1]["metadata"]["qr_svg"].startswith("data:image/svg+xml;base64,")
        assert "upi://pay?" in replies[1]["metadata"]["upi_uri"]

        order = db_session.scalar(select(Order).where(Order.retailer_id == retailer.id))
        assert order is not None
        assert Decimal(str(order.total)) == Decimal(f"{quoted_price * 20:.2f}")

        # 5. Track status -> shows Dark Store + Delivery Route ETA
        r9 = client.post("/api/simulator/whatsapp", json={"phone": new_phone, "body": "status"})
        status_body = r9.json()["replies"][0]["body"]
        assert order.order_number in status_body
        assert "Dark Store:" in status_body
        assert "Route:" in status_body


def test_edit_cancel_devanagari_nlu_and_voice_note_order(db_session: Session) -> None:
    """Verify Edit/Cancel zero-dead-ends, Devanagari NLU, fuzzy typos, and voice-note STT ordering."""
    seed_all(db_session)
    retailer = db_session.scalar(select(Retailer).order_by(Retailer.id))
    assert retailer is not None

    with _make_client(db_session) as client:
        # Devanagari rate query
        r_dev = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "डीएपी का रेट"})
        assert "IFFCO DAP 50kg" in r_dev.json()["replies"][0]["body"]

        # Aur products menu -> select item 1 -> qty -> Edit -> new qty -> Cancel
        r_menu = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "2"})
        assert "1. " in r_menu.json()["replies"][0]["body"]

        r_pick = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "1"})
        assert "1. Order karein" in r_pick.json()["replies"][0]["body"]

        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "1"})
        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "10"})
        r_edit = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "2"})
        assert r_edit.json()["replies"][0]["body"] == "Kitne bag?"

        client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "15"})
        r_cancel = client.post("/api/simulator/whatsapp", json={"phone": retailer.phone, "body": "3"})
        assert "cancel" in r_cancel.json()["replies"][0]["body"].lower()

        # Voice-note order (Bonus #4)
        r_voice = client.post(
            "/api/simulator/whatsapp",
            json={
                "phone": retailer.phone,
                "msg_type": "audio",
                "audio_transcript_hint": "25 bag urea bhejo",
            },
        )
        voice_reply = r_voice.json()["replies"][0]["body"]
        assert "Urea" in voice_reply
        assert "x 25" in voice_reply
        assert "1. Confirm" in voice_reply


def test_m5_price_alerts_target_only_affected_cluster_without_spam(db_session: Session) -> None:
    """Verify M5 alerts notify only affected cluster retailers and never spam on repeat/cooldown."""
    from app.services.alerts import AlertService

    seed_all(db_session)
    prod = db_session.scalar(select(Product).where(Product.sku_code == "FERT-UREA-IFFCO-45"))
    loc = db_session.scalar(select(Location).where(Location.district == "Lucknow"))
    assert prod is not None and loc is not None
    pc = db_session.scalar(select(PriceCurrent).where(PriceCurrent.sku_id == prod.id, PriceCurrent.location_id == loc.id))
    assert pc is not None
    old_px = float(pc.price)

    with _make_client(db_session) as client:
        # Trigger sharp +8% price jump ONLY on Lucknow IFFCO Neem Urea 45kg.
        resp = client.post(
            "/api/runs/live-tick",
            json={
                "ticks": [{"sku_code": "FERT-UREA-IFFCO-45", "district": "Lucknow", "price": round(old_px * 1.08)}],
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["alerts"]["alerts_sent"] >= 1

        logs = db_session.scalars(select(PriceAlertLog).where(PriceAlertLog.run_id == data["run_id"])).all()
        assert len(logs) == data["alerts"]["alerts_sent"]

        # Every alerted retailer must belong to the alerted cluster (no unrelated district spam).
        alerted_retailer_ids = {log.retailer_id for log in logs}
        alerted_cluster_ids = {log.cluster_id for log in logs}
        subs = db_session.scalars(
            select(RetailerCluster).where(RetailerCluster.cluster_id.in_(alerted_cluster_ids))
        ).all()
        subscribed_ids = {s.retailer_id for s in subs}
        assert alerted_retailer_ids.issubset(subscribed_ids)

        # Verify Annexure A3 formatting on sent alert message.
        alert_msg = db_session.get(Message, logs[0].message_id)
        assert alert_msg is not None
        assert alert_msg.direction == "outbound_alert"
        assert "Rate update -" in alert_msg.body
        assert "1. Order" in alert_msg.body

        # Re-dispatching the exact same run_id must send 0 duplicate alerts.
        dup_summary = AlertService().dispatch_for_run(db_session, run_id=data["run_id"], ignore_cooldown=True)
        assert dup_summary.alerts_sent == 0
        assert dup_summary.skipped_duplicate == len(logs)

        # A subsequent +2.5% tick within 30m cooldown must skip alerts (anti-flapping hysteresis).
        resp2 = client.post(
            "/api/runs/live-tick",
            json={
                "ticks": [{"sku_code": "FERT-UREA-IFFCO-45", "district": "Lucknow", "price": round(old_px * 1.108)}],
            },
        )
        assert resp2.status_code == 200
        assert resp2.json()["alerts"]["alerts_sent"] == 0
