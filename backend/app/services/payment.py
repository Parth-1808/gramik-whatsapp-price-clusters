from __future__ import annotations

import base64
import io
import re
from urllib.parse import quote

import qrcode
import qrcode.image.svg
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Order, PaymentTransaction, Retailer, utcnow

SANDBOX_UPI_VPA = "gramik.sandbox@okicici"
SANDBOX_PAYEE_NAME = "Gramik Agri Trading (Sandbox)"


def generate_upi_qr_data_uri(upi_uri: str) -> str:
    """Generate a scannable SVG QR code encoded as a safe data URI."""
    qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=8, border=2)
    qr.add_data(upi_uri)
    qr.make(fit=True)
    img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
    buf = io.BytesIO()
    img.save(buf)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{b64}"


def generate_upi_qr_png_bytes(upi_uri: str) -> bytes:
    """Generate a crisp PNG UPI QR image for Meta WhatsApp Cloud API media upload."""
    qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=10, border=3)
    qr.add_data(upi_uri)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def build_upi_uri(order_number: str, amount: float) -> str:
    """Build standard NPCI UPI deep link URI for a specific order total."""
    return (
        f"upi://pay?pa={SANDBOX_UPI_VPA}"
        f"&pn={quote(SANDBOX_PAYEE_NAME)}"
        f"&am={amount:.2f}"
        f"&tn={quote(order_number)}"
        f"&cu=INR"
    )


class PaymentService:
    """Sandbox UPI QR generation, UTR submission, and duplicate-UTR fraud checks."""

    def create_or_get_payment_for_order(
        self,
        db: Session,
        order: Order,
        retailer: Retailer,
    ) -> PaymentTransaction:
        """Create (or return existing) Sandbox UPI QR transaction for an order."""
        existing = db.scalar(
            select(PaymentTransaction)
            .where(PaymentTransaction.order_id == order.id)
            .order_by(PaymentTransaction.id.desc())
        )
        if existing is not None:
            return existing

        amount = float(order.total)
        upi_uri = build_upi_uri(order.order_number, amount)
        qr_data_uri = generate_upi_qr_data_uri(upi_uri)
        txn = PaymentTransaction(
            order_id=order.id,
            retailer_id=retailer.id,
            amount=order.total,
            upi_vpa=SANDBOX_UPI_VPA,
            upi_uri=upi_uri,
            qr_svg=qr_data_uri,
            status="awaiting_payment",
            created_at=utcnow(),
            updated_at=utcnow(),
        )
        db.add(txn)
        db.flush()
        return txn

    def submit_utr(
        self,
        db: Session,
        retailer_id: int,
        utr_number: str,
        order_id: int | None = None,
    ) -> tuple[PaymentTransaction | None, Order | None, str | None]:
        """Attach a 12-digit UTR to the retailer's latest unpaid order with duplicate guard."""
        clean_utr = utr_number.strip()
        if not re.fullmatch(r"\d{12}", clean_utr):
            return None, None, "invalid_format"

        dup = db.scalar(select(PaymentTransaction).where(PaymentTransaction.utr_number == clean_utr))
        if dup is not None:
            if dup.order_id == order_id:
                order = db.get(Order, dup.order_id)
                return dup, order, "already_submitted"
            return None, None, "duplicate_utr"

        stmt = select(Order).where(Order.retailer_id == retailer_id)
        if order_id is not None:
            stmt = stmt.where(Order.id == order_id)
        else:
            stmt = stmt.where(Order.payment_status.in_(["awaiting_payment", "unpaid", "rejected"])).order_by(Order.id.desc())

        order = db.scalar(stmt)
        if order is None:
            return None, None, "no_pending_order"

        txn = db.scalar(
            select(PaymentTransaction)
            .where(PaymentTransaction.order_id == order.id)
            .order_by(PaymentTransaction.id.desc())
        )
        if txn is None:
            retailer = db.get(Retailer, retailer_id)
            assert retailer is not None
            txn = self.create_or_get_payment_for_order(db, order, retailer)

        txn.utr_number = clean_utr
        txn.status = "utr_submitted"
        txn.updated_at = utcnow()
        order.payment_status = "utr_submitted"
        db.flush()
        return txn, order, None

    def mark_cod(self, db: Session, retailer_id: int, order_id: int | None = None) -> Order | None:
        """Mark latest pending order as Cash on Delivery / Credit."""
        stmt = select(Order).where(Order.retailer_id == retailer_id)
        if order_id is not None:
            stmt = stmt.where(Order.id == order_id)
        else:
            stmt = stmt.where(Order.payment_status.in_(["awaiting_payment", "unpaid"])).order_by(Order.id.desc())
        order = db.scalar(stmt)
        if order is None:
            return None

        order.payment_status = "cod"
        txn = db.scalar(select(PaymentTransaction).where(PaymentTransaction.order_id == order.id))
        if txn is not None:
            txn.status = "cod"
            txn.updated_at = utcnow()
        db.flush()
        return order
