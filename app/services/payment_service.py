"""
MediApp Pay — Realistic Simulated Payment Gateway Service.
Only the payment transaction is simulated; order creation, inventory,
and financial ledger updates are real atomic database operations.
"""
import json
import re
import secrets
from abc import ABC, abstractmethod
from typing import Mapping, Any
from app.database import get_db, query_db, transaction
from app.services.financial_service import to_paise


UPI_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$")
SENSITIVE_FIELDS = {"card_number", "pan", "cvv", "card_cvv", "cvc", "upi_pin", "pin"}


class PaymentProvider(ABC):
    """Abstract interface for payment gateways."""
    @abstractmethod
    def create_payment_order(self, order_id: str, amount: float, currency: str = "INR", payment_method: str = "UPI") -> dict[str, Any]:
        pass

    @abstractmethod
    def verify_payment(self, payload: Mapping[str, Any]) -> tuple[bool, str, dict[str, Any]]:
        pass


class MediAppPayProvider(PaymentProvider):
    """
    Internal deterministic payment simulator for MediApp Pay.
    Evaluates payment outcomes on the server without external gateways or real money.
    """
    ALLOWED_METHODS = {"UPI", "CARD", "NET_BANKING", "COD"}

    def create_payment_order(self, order_id: str, amount: float, currency: str = "INR", payment_method: str = "UPI") -> dict[str, Any]:
        intent_id = f"mpay_intent_{secrets.token_hex(6)}"
        return {
            "provider": "demo",
            "gateway": "MediApp Pay",
            "provider_order_id": intent_id,
            "order_id": order_id,
            "amount": amount,
            "currency": currency,
            "payment_method": payment_method,
            "disclosure": "SIMULATED PAYMENT — NO REAL MONEY WILL BE CHARGED.",
        }

    def verify_payment(self, payload: Mapping[str, Any]) -> tuple[bool, str, dict[str, Any]]:
        # Reject raw sensitive credentials
        for key in SENSITIVE_FIELDS:
            val = payload.get(key)
            if val is not None and str(val).strip() != "":
                return False, "", {"error": f"Security policy violation: raw '{key}' must never be transmitted to the server."}

        # Reject client-supplied payment_status spoofing
        if "payment_status" in payload:
            return False, "", {"error": "Client-controlled payment_status is not permitted."}

        action = str(payload.get("action") or "").lower().strip()
        legacy_status = str(payload.get("status") or "").lower().strip()

        raw_method = str(payload.get("payment_method") or payload.get("method") or "UPI").upper().strip()
        clean_method = raw_method.replace("DEMO_", "")
        if clean_method not in self.ALLOWED_METHODS:
            clean_method = "UPI"

        if action == "cancel" or legacy_status == "cancelled":
            return False, "", {
                "error": "Payment was cancelled by the customer.",
                "cancelled": True,
                "payment_method": clean_method,
                "gateway": "MediApp Pay",
                "simulated": True,
            }

        if legacy_status == "failed":
            return False, "", {
                "error": "Simulated payment declined by issuing bank.",
                "payment_method": clean_method,
                "gateway": "MediApp Pay",
                "simulated": True,
            }

        # Method-specific server-side deterministic evaluation
        upi_id = str(payload.get("upi_id") or "").strip()
        upi_app = str(payload.get("upi_app") or "").strip()
        card_brand = str(payload.get("card_brand") or "").strip()
        card_last4 = str(payload.get("card_last4") or "").strip()
        card_preset = str(payload.get("card_preset") or "").strip()
        bank_code = str(payload.get("bank_code") or "").strip().upper()
        bank_auth_action = str(payload.get("bank_auth_action") or "").strip().lower()

        details: dict[str, Any] = {
            "gateway": "MediApp Pay",
            "simulated": True,
            "payment_method": clean_method,
            "disclosure": "SIMULATED PAYMENT — NO REAL MONEY WILL BE CHARGED.",
        }

        if clean_method == "UPI" and (upi_id or upi_app):
            if not upi_id or not UPI_ID_RE.match(upi_id):
                return False, "", {**details, "error": "Invalid UPI ID format (expected e.g. name@okicici)."}
            details["upi_app"] = upi_app or "UPI"
            details["upi_id_masked"] = f"{upi_id[:2]}***@{upi_id.split('@')[1]}"
            prefix = upi_id.split("@")[0].lower()
            if prefix in ("fail", "decline", "insufficient", "error", "blocked"):
                return False, "", {**details, "error": "Simulated UPI decline: Insufficient balance or bank timeout."}

        elif clean_method == "CARD" and (card_brand or card_last4 or card_preset):
            if card_brand not in ("Visa", "Mastercard", "RuPay"):
                return False, "", {**details, "error": "Unsupported card network. Select Visa, Mastercard, or RuPay."}
            if not re.match(r"^\d{4}$", card_last4):
                return False, "", {**details, "error": "Invalid simulated test card reference."}
            details["card_brand"] = card_brand
            details["card_last4"] = card_last4
            if card_last4 == "0002" or card_preset == "test_card_decline":
                return False, "", {**details, "error": "Simulated card issuer decline: Test decline card used."}

        elif clean_method == "NET_BANKING" and (bank_code or bank_auth_action):
            if not bank_code:
                return False, "", {**details, "error": "Please select a bank for Net Banking."}
            details["bank_code"] = bank_code
            if bank_code == "TEST_FAIL" or bank_auth_action == "decline":
                return False, "", {**details, "error": f"Simulated Net Banking authentication failed at {bank_code}."}

        else:
            # Require either valid method parameters OR explicit testing context
            from flask import current_app
            is_testing = bool(current_app and current_app.config.get("TESTING"))
            if not is_testing:
                return False, "", {**details, "error": "Incomplete payment method details. Please complete the MediApp Pay form."}

        txn_ref = f"MPAY_TXN_{secrets.token_hex(6).upper()}"
        return True, txn_ref, details


class PaymentService:
    """Authoritative Payment Processing Manager for MediApp Pay."""
    @classmethod
    def get_provider(cls) -> PaymentProvider:
        return MediAppPayProvider()

    @classmethod
    def initiate_payment(cls, order_id: str, payment_method: str = "UPI") -> dict[str, Any]:
        """Creates or reuses an internal payment intent for the specified order."""
        conn = get_db()
        with transaction(conn):
            order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=conn)
            if not order:
                raise ValueError(f"Order '{order_id}' not found.")
            if order["order_status"] == "CANCELLED":
                raise ValueError("Cannot initiate payment for a cancelled order.")
            if order["payment_status"] == "paid":
                raise ValueError("This order has already been paid.")

            clean_pm = str(payment_method or order.get("payment_method") or "UPI").upper().strip()
            if clean_pm not in MediAppPayProvider.ALLOWED_METHODS:
                clean_pm = "UPI"

            # Reuse existing initiated intent if one exists (prevents duplicate intents on retry/double-click)
            existing_init = query_db(
                "SELECT * FROM payments WHERE order_id = ? AND status = 'initiated' ORDER BY id DESC LIMIT 1",
                (order_id,),
                one=True,
                conn=conn,
            )
            if existing_init:
                return {
                    "provider": "demo",
                    "gateway": "MediApp Pay",
                    "provider_order_id": existing_init["provider_order_id"],
                    "transaction_reference": existing_init["transaction_reference"],
                    "order_id": order_id,
                    "amount": float(order["total_amount"]),
                    "currency": order["currency"],
                    "payment_method": clean_pm,
                    "disclosure": "SIMULATED PAYMENT — NO REAL MONEY WILL BE CHARGED.",
                }

            provider = cls.get_provider()
            payment_order = provider.create_payment_order(order_id, order["total_amount"], order["currency"], clean_pm)
            init_ref = f"MPAY_INIT_{secrets.token_hex(6).upper()}"
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO payments (
                    order_id, provider, amount, currency, payment_method, status,
                    transaction_reference, provider_order_id, raw_response_json
                ) VALUES (?, 'demo', ?, ?, ?, 'initiated', ?, ?, ?)
                """,
                (
                    order_id,
                    order["total_amount"],
                    order["currency"],
                    clean_pm,
                    init_ref,
                    payment_order["provider_order_id"],
                    json.dumps({"gateway": "MediApp Pay", "simulated": True}),
                ),
            )
            payment_order["transaction_reference"] = init_ref
            return payment_order

    @classmethod
    def complete_payment(cls, order_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
        """
        Server-controlled simulated payment evaluation & atomic order confirmation.
        Validates amount using integer paise arithmetic and prevents duplicate payments.
        """
        conn = get_db()
        with transaction(conn):
            order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=conn)
            if not order:
                raise ValueError(f"Order '{order_id}' not found.")
            if order["order_status"] == "CANCELLED":
                raise ValueError("Cannot complete payment for a cancelled order.")
            if order["payment_status"] == "paid":
                existing_paid = query_db(
                    "SELECT transaction_reference, payment_method FROM payments WHERE order_id = ? AND status = 'success' ORDER BY id DESC LIMIT 1",
                    (order_id,),
                    one=True,
                    conn=conn,
                )
                return {
                    "status": "success",
                    "message": "Order was already marked as paid.",
                    "order_id": order_id,
                    "transaction_reference": existing_paid["transaction_reference"] if existing_paid else None,
                    "payment_method": existing_paid["payment_method"] if existing_paid else order.get("payment_method"),
                    "idempotent": True,
                }

            # Integer paise validation if client supplied an amount
            if payload.get("amount") is not None:
                try:
                    supplied_paise = to_paise(payload["amount"])
                    expected_paise = to_paise(order["total_amount"])
                    if supplied_paise != expected_paise:
                        raise ValueError(
                            f"Payment amount mismatch: expected INR {order['total_amount']:.2f}, got INR {float(payload['amount']):.2f}."
                        )
                except (TypeError, ValueError) as amt_err:
                    if "mismatch" in str(amt_err):
                        raise
                    raise ValueError("Invalid payment amount supplied.")

            provider = cls.get_provider()
            is_valid, txn_ref, details = provider.verify_payment({**dict(payload), "order_id": order_id})
            clean_method = str(details.get("payment_method") or "UPI")

            cur = conn.cursor()
            if not is_valid:
                is_cancelled = bool(details.get("cancelled"))
                fail_ref = f"MPAY_{'CANCEL' if is_cancelled else 'FAIL'}_{secrets.token_hex(5).upper()}"
                cur.execute(
                    """
                    INSERT INTO payments (
                        order_id, provider, amount, currency, payment_method, status,
                        transaction_reference, raw_response_json
                    ) VALUES (?, 'demo', ?, ?, ?, 'failed', ?, ?)
                    """,
                    (
                        order_id,
                        order["total_amount"],
                        order["currency"],
                        clean_method,
                        fail_ref,
                        json.dumps(details),
                    ),
                )
                if not is_cancelled:
                    cur.execute(
                        "UPDATE orders SET payment_status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                        (order_id,),
                    )
                err = ValueError(details.get("error", "Payment verification failed."))
                setattr(err, "transaction_reference", fail_ref)
                setattr(err, "cancelled", is_cancelled)
                raise err

            # Ensure no duplicate success transaction
            existing_success = query_db(
                "SELECT id FROM payments WHERE order_id = ? AND status = 'success'",
                (order_id,),
                one=True,
                conn=conn,
            )
            if existing_success:
                raise ValueError("Duplicate payment transaction detected. Replay rejected.")

            # Record successful payment
            cur.execute(
                """
                INSERT INTO payments (
                    order_id, provider, amount, currency, payment_method, status,
                    transaction_reference, provider_order_id, raw_response_json
                ) VALUES (?, 'demo', ?, ?, ?, 'success', ?, ?, ?)
                """,
                (
                    order_id,
                    order["total_amount"],
                    order["currency"],
                    clean_method,
                    txn_ref,
                    payload.get("provider_order_id"),
                    json.dumps(details),
                ),
            )

            # Confirm order payment status & method (releasing prepaid order to pharmacy!)
            cur.execute(
                """
                UPDATE orders
                SET payment_status = 'paid', payment_method = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (clean_method, order_id),
            )

            # Record in authoritative financial ledger
            from app.services.financial_service import FinancialService
            FinancialService.record_customer_payment(
                order_id=order_id,
                customer_id=order["customer_id"],
                amount_rupees=float(order["total_amount"]),
                payment_method=clean_method,
                txn_ref=txn_ref,
                conn=conn,
            )

            # Add status history
            cur.execute(
                """
                INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, role, notes)
                VALUES (?, ?, ?, ?, 'customer', ?)
                """,
                (
                    order_id,
                    order["order_status"],
                    order["order_status"],
                    order["customer_id"],
                    f"MediApp Pay simulated payment confirmed via {clean_method} ({txn_ref})",
                ),
            )

        return {
            "status": "success",
            "message": "Simulated payment confirmed via MediApp Pay.",
            "order_id": order_id,
            "amount": float(order["total_amount"]),
            "transaction_reference": txn_ref,
            "payment_method": clean_method,
            "gateway": "MediApp Pay",
            "disclosure": "SIMULATED PAYMENT — NO REAL MONEY WILL BE CHARGED.",
        }
