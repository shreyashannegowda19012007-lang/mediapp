"""
Authoritative Financial Ledger, Earnings & Simulated Payout Service for MediApp.
All monetary calculations use integer minor-unit (paise) arithmetic and Decimal ROUND_HALF_UP
inside atomic SQLite transactions. Marked clearly as DEMO / SIMULATED FINANCIALS.
"""
import secrets
from decimal import Decimal, ROUND_HALF_UP
from typing import Any
from app.config import Config
from app.database import get_db, query_db, transaction


def to_paise(amount_rupees: float | int | str | Decimal) -> int:
    d = amount_rupees if isinstance(amount_rupees, Decimal) else Decimal(str(amount_rupees or 0))
    return int((d * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def from_paise(paise: int | float | None) -> float:
    if not paise:
        return 0.0
    return float((Decimal(int(paise)) / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


class FinancialService:
    @classmethod
    def get_settings(cls, conn=None) -> dict[str, float]:
        rows = query_db("SELECT key, value FROM financial_settings", conn=conn)
        kv = {r["key"]: r["value"] for r in rows} if rows else {}
        try:
            comm = float(kv.get("commission_rate_pct", Config.PLATFORM_COMMISSION_PCT or 12.0))
        except (TypeError, ValueError):
            comm = 12.0
        try:
            deliv = float(kv.get("delivery_payout_per_order", Config.DELIVERY_PAYOUT_PER_ORDER or 30.0))
        except (TypeError, ValueError):
            deliv = 30.0
        return {
            "commission_rate_pct": round(comm, 2),
            "delivery_payout_per_order": round(deliv, 2),
        }

    @classmethod
    def update_settings(cls, commission_rate_pct: float | None, delivery_payout_per_order: float | None) -> dict[str, float]:
        conn = get_db()
        with transaction(conn):
            cur = conn.cursor()
            if commission_rate_pct is not None:
                c = float(commission_rate_pct)
                if not (0.0 <= c <= 50.0):
                    raise ValueError("Commission rate must be between 0% and 50%.")
                cur.execute(
                    "INSERT INTO financial_settings (key, value, updated_at) VALUES ('commission_rate_pct', ?, CURRENT_TIMESTAMP) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP",
                    (str(round(c, 2)),)
                )
            if delivery_payout_per_order is not None:
                d = float(delivery_payout_per_order)
                if d < 0.0 or d > 5000.0:
                    raise ValueError("Delivery payout per order must be between 0 and 5000 INR.")
                cur.execute(
                    "INSERT INTO financial_settings (key, value, updated_at) VALUES ('delivery_payout_per_order', ?, CURRENT_TIMESTAMP) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP",
                    (str(round(d, 2)),)
                )
        return cls.get_settings()

    @classmethod
    def record_customer_payment(
        cls,
        order_id: str,
        customer_id: int,
        amount_rupees: float,
        payment_method: str,
        txn_ref: str,
        conn=None,
    ):
        managed_conn = conn or get_db()
        existing = query_db(
            "SELECT id FROM financial_ledger_entries WHERE order_id = ? AND entry_type = 'CUSTOMER_PAYMENT'",
            (order_id,),
            one=True,
            conn=managed_conn,
        )
        if existing:
            return
        amt_paise = to_paise(amount_rupees)
        cur = managed_conn.cursor()
        cur.execute(
            """
            INSERT INTO financial_ledger_entries (
                entry_type, order_id, entity_type, entity_id, amount_paise, description
            ) VALUES ('CUSTOMER_PAYMENT', ?, 'customer', ?, ?, ?)
            """,
            (
                order_id,
                customer_id,
                amt_paise,
                f"Simulated customer payment ({payment_method}) ref {txn_ref} for order {order_id}",
            ),
        )

    @classmethod
    def record_order_completion_earnings(cls, order_id: str, conn=None) -> dict[str, Any]:
        """
        Idempotently records Pharmacy net earnings and Delivery partner payout earnings
        when an order reaches DELIVERED. Guarantees no duplicate earnings per order.
        """
        managed_conn = conn or get_db()
        order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=managed_conn)
        if not order:
            raise ValueError(f"Order '{order_id}' not found.")
        if order["order_status"] != "DELIVERED":
            return {"recorded": False, "reason": "Order is not DELIVERED."}

        settings = cls.get_settings(conn=managed_conn)
        cur = managed_conn.cursor()

        # 1. Pharmacy Earnings (idempotent via UNIQUE(order_id))
        existing_pe = query_db("SELECT id FROM pharmacy_earnings WHERE order_id = ?", (order_id,), one=True, conn=managed_conn)
        if not existing_pe:
            gross_paise = to_paise(order["subtotal"])
            comm_bps = int(round(settings["commission_rate_pct"] * 100))
            comm_paise = (gross_paise * comm_bps + 5000) // 10000
            net_paise = max(0, gross_paise - comm_paise)
            cur.execute(
                """
                INSERT INTO pharmacy_earnings (
                    order_id, pharmacy_id, gross_sales_paise, commission_rate_bps,
                    platform_commission_paise, net_earnings_paise, status
                ) VALUES (?, ?, ?, ?, ?, ?, 'pending')
                """,
                (order_id, order["pharmacy_id"], gross_paise, comm_bps, comm_paise, net_paise),
            )
            cur.execute(
                """
                INSERT INTO financial_ledger_entries (
                    entry_type, order_id, entity_type, entity_id, amount_paise, description
                ) VALUES ('PHARMACY_EARNING', ?, 'pharmacy', ?, ?, ?)
                """,
                (
                    order_id,
                    order["pharmacy_id"],
                    net_paise,
                    f"Pharmacy net earnings for {order_id} (Gross INR {from_paise(gross_paise):.2f}, Commission {settings['commission_rate_pct']}%)",
                ),
            )

        # 2. Delivery Earnings (idempotent via UNIQUE(order_id))
        if order.get("delivery_person_id"):
            existing_de = query_db("SELECT id FROM delivery_earnings WHERE order_id = ?", (order_id,), one=True, conn=managed_conn)
            if not existing_de:
                deliv_paise = to_paise(settings["delivery_payout_per_order"])
                cur.execute(
                    """
                    INSERT INTO delivery_earnings (
                        order_id, delivery_person_id, amount, payout_status, payout_amount_paise, status
                    ) VALUES (?, ?, ?, 'pending', ?, 'pending')
                    """,
                    (order_id, order["delivery_person_id"], from_paise(deliv_paise), deliv_paise),
                )
                cur.execute(
                    """
                    INSERT INTO financial_ledger_entries (
                        entry_type, order_id, entity_type, entity_id, amount_paise, description
                    ) VALUES ('DELIVERY_EARNING', ?, 'delivery', ?, ?, ?)
                    """,
                    (
                        order_id,
                        order["delivery_person_id"],
                        deliv_paise,
                        f"Delivery partner payout earned for completed order {order_id}",
                    ),
                )

        return {"recorded": True, "order_id": order_id}

    @classmethod
    def reverse_order_earnings_and_refund(cls, order_id: str, reason: str, conn=None):
        """Creates reversal ledger entries if an already-credited/paid order is cancelled or refunded."""
        managed_conn = conn or get_db()
        cur = managed_conn.cursor()
        order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=managed_conn)
        if not order:
            return

        if order["payment_status"] == "paid":
            existing_ref = query_db(
                "SELECT id FROM financial_ledger_entries WHERE order_id = ? AND entry_type = 'PAYMENT_REFUND'",
                (order_id,),
                one=True,
                conn=managed_conn,
            )
            if not existing_ref:
                amt_paise = to_paise(order["total_amount"])
                cur.execute("UPDATE orders SET payment_status = 'refunded' WHERE id = ?", (order_id,))
                cur.execute("UPDATE payments SET status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'success'", (order_id,))
                cur.execute(
                    """
                    INSERT INTO financial_ledger_entries (
                        entry_type, order_id, entity_type, entity_id, amount_paise, description
                    ) VALUES ('PAYMENT_REFUND', ?, 'customer', ?, ?, ?)
                    """,
                    (order_id, order["customer_id"], -amt_paise, f"Simulated refund for {order_id}: {reason}"),
                )

        pe = query_db("SELECT * FROM pharmacy_earnings WHERE order_id = ? AND status != 'reversed'", (order_id,), one=True, conn=managed_conn)
        if pe:
            cur.execute("UPDATE pharmacy_earnings SET status = 'reversed', updated_at = CURRENT_TIMESTAMP WHERE id = ?", (pe["id"],))
            cur.execute(
                """
                INSERT INTO financial_ledger_entries (
                    entry_type, order_id, entity_type, entity_id, amount_paise, description
                ) VALUES ('PHARMACY_REVERSAL', ?, 'pharmacy', ?, ?, ?)
                """,
                (order_id, pe["pharmacy_id"], -pe["net_earnings_paise"], f"Reversal of pharmacy earnings for {order_id}: {reason}"),
            )

        de = query_db("SELECT * FROM delivery_earnings WHERE order_id = ? AND status != 'reversed'", (order_id,), one=True, conn=managed_conn)
        if de:
            cur.execute("UPDATE delivery_earnings SET status = 'reversed', updated_at = CURRENT_TIMESTAMP WHERE id = ?", (de["id"],))
            cur.execute(
                """
                INSERT INTO financial_ledger_entries (
                    entry_type, order_id, entity_type, entity_id, amount_paise, description
                ) VALUES ('DELIVERY_REVERSAL', ?, 'delivery', ?, ?, ?)
                """,
                (order_id, de["delivery_person_id"], -de["payout_amount_paise"], f"Reversal of delivery earnings for {order_id}: {reason}"),
            )

    @classmethod
    def simulate_payout(
        cls,
        recipient_type: str,
        recipient_id: int,
        admin_user_id: int,
        action: str = "pay",
        notes: str | None = None,
    ) -> dict[str, Any]:
        """
        Admin-controlled simulated payout lifecycle:
          - action='approve': pending -> approved
          - action='pay': pending/approved -> paid (records PAYOUT_DISBURSEMENT ledger entry)
          - action='fail': pending/approved -> failed
        Prevents paying the same earnings twice.
        """
        if recipient_type not in ("pharmacy", "delivery"):
            raise ValueError("recipient_type must be 'pharmacy' or 'delivery'.")
        if action not in ("approve", "pay", "fail"):
            raise ValueError("action must be 'approve', 'pay', or 'fail'.")

        table = "pharmacy_earnings" if recipient_type == "pharmacy" else "delivery_earnings"
        id_col = "pharmacy_id" if recipient_type == "pharmacy" else "delivery_person_id"
        amt_col = "net_earnings_paise" if recipient_type == "pharmacy" else "payout_amount_paise"

        conn = get_db()
        with transaction(conn):
            eligible_statuses = ("pending",) if action == "approve" else ("pending", "approved")
            placeholders = ",".join(["?"] * len(eligible_statuses))
            rows = query_db(
                f"SELECT id, {amt_col} as amt FROM {table} WHERE {id_col} = ? AND status IN ({placeholders})",
                [recipient_id, *eligible_statuses],
                conn=conn,
            )
            if not rows:
                raise ValueError(f"No eligible {recipient_type} earnings available to {action} for ID {recipient_id}.")

            total_paise = sum(int(r["amt"]) for r in rows)
            if total_paise <= 0:
                raise ValueError("Payout amount must be greater than zero.")

            new_status = "approved" if action == "approve" else ("paid" if action == "pay" else "failed")
            payout_ref = f"PAYOUT_{recipient_type.upper()}_{recipient_id}_{secrets.token_hex(4).upper()}"
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO payout_transactions (
                    payout_reference, recipient_type, recipient_id, amount_paise,
                    status, approved_by, paid_by, notes, paid_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'paid' THEN CURRENT_TIMESTAMP ELSE NULL END)
                """,
                (
                    payout_ref,
                    recipient_type,
                    recipient_id,
                    total_paise,
                    new_status,
                    admin_user_id,
                    admin_user_id if new_status == "paid" else None,
                    notes or f"Admin simulated payout ({action.upper()} - DEMO)",
                    new_status,
                ),
            )
            payout_id = cur.lastrowid

            row_ids = [r["id"] for r in rows]
            id_ph = ",".join(["?"] * len(row_ids))
            cur.execute(
                f"UPDATE {table} SET status = ?, payout_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id IN ({id_ph})",
                [new_status, payout_id, *row_ids],
            )

            if new_status == "paid":
                cur.execute(
                    """
                    INSERT INTO financial_ledger_entries (
                        entry_type, payout_id, entity_type, entity_id, amount_paise, description
                    ) VALUES ('PAYOUT_DISBURSEMENT', ?, ?, ?, ?, ?)
                    """,
                    (
                        payout_id,
                        recipient_type,
                        recipient_id,
                        total_paise,
                        f"Simulated payout disbursement {payout_ref} (DEMO - no real transfer)",
                    ),
                )

        return {
            "payout_id": payout_id,
            "payout_reference": payout_ref,
            "recipient_type": recipient_type,
            "recipient_id": recipient_id,
            "amount": from_paise(total_paise),
            "status": new_status,
            "orders_settled": len(rows),
            "demo_mode": True,
        }

    @classmethod
    def get_pharmacy_financials(cls, pharmacy_id: int) -> dict[str, Any]:
        counts = query_db(
            """
            SELECT COUNT(*) as total_orders,
                   SUM(CASE WHEN order_status = 'DELIVERED' THEN 1 ELSE 0 END) as completed_orders,
                   SUM(CASE WHEN order_status NOT IN ('DELIVERED', 'CANCELLED', 'DELIVERY_FAILED') THEN 1 ELSE 0 END) as current_orders
            FROM orders WHERE pharmacy_id = ?
            """,
            (pharmacy_id,),
            one=True,
        )
        agg = query_db(
            """
            SELECT COALESCE(SUM(CASE WHEN status != 'reversed' THEN gross_sales_paise ELSE 0 END), 0) as gross_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' THEN platform_commission_paise ELSE 0 END), 0) as comm_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' THEN net_earnings_paise ELSE 0 END), 0) as net_paise,
                   COALESCE(SUM(CASE WHEN status = 'pending' THEN net_earnings_paise ELSE 0 END), 0) as pending_paise,
                   COALESCE(SUM(CASE WHEN status = 'approved' THEN net_earnings_paise ELSE 0 END), 0) as approved_paise,
                   COALESCE(SUM(CASE WHEN status = 'paid' THEN net_earnings_paise ELSE 0 END), 0) as paid_paise
            FROM pharmacy_earnings WHERE pharmacy_id = ?
            """,
            (pharmacy_id,),
            one=True,
        )
        history = query_db(
            """
            SELECT id, payout_reference, amount_paise, status, notes, created_at, paid_at
            FROM payout_transactions
            WHERE recipient_type = 'pharmacy' AND recipient_id = ?
            ORDER BY id DESC LIMIT 20
            """,
            (pharmacy_id,),
        )
        return {
            "demo_mode": True,
            "label": "DEMO / SIMULATED FINANCIALS",
            "total_orders": int(counts["total_orders"] or 0) if counts else 0,
            "completed_orders": int(counts["completed_orders"] or 0) if counts else 0,
            "current_orders": int(counts["current_orders"] or 0) if counts else 0,
            "gross_sales": from_paise(agg["gross_paise"] if agg else 0),
            "platform_commission": from_paise(agg["comm_paise"] if agg else 0),
            "net_earnings": from_paise(agg["net_paise"] if agg else 0),
            "pending_payout": from_paise(agg["pending_paise"] if agg else 0),
            "approved_payout": from_paise(agg["approved_paise"] if agg else 0),
            "paid_payout": from_paise(agg["paid_paise"] if agg else 0),
            "payout_history": [
                {
                    "id": h["id"],
                    "payout_reference": h["payout_reference"],
                    "amount": from_paise(h["amount_paise"]),
                    "status": h["status"],
                    "notes": h["notes"],
                    "created_at": h["created_at"],
                    "paid_at": h["paid_at"],
                }
                for h in history
            ],
        }

    @classmethod
    def get_delivery_financials(cls, delivery_person_id: int) -> dict[str, Any]:
        counts = query_db(
            """
            SELECT SUM(CASE WHEN status IN ('assigned', 'picked_up', 'in_transit') THEN 1 ELSE 0 END) as accepted_deliveries,
                   SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) as completed_deliveries,
                   SUM(CASE WHEN status IN ('failed', 'cancelled') THEN 1 ELSE 0 END) as rejected_deliveries
            FROM delivery_assignments WHERE delivery_person_id = ?
            """,
            (delivery_person_id,),
            one=True,
        )
        agg = query_db(
            """
            SELECT COALESCE(SUM(CASE WHEN status != 'reversed' THEN payout_amount_paise ELSE 0 END), 0) as total_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' AND date(created_at) = date('now') THEN payout_amount_paise ELSE 0 END), 0) as today_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' AND created_at >= datetime('now', '-7 days') THEN payout_amount_paise ELSE 0 END), 0) as week_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' AND created_at >= datetime('now', '-30 days') THEN payout_amount_paise ELSE 0 END), 0) as month_paise,
                   COALESCE(SUM(CASE WHEN status = 'pending' THEN payout_amount_paise ELSE 0 END), 0) as pending_paise,
                   COALESCE(SUM(CASE WHEN status = 'approved' THEN payout_amount_paise ELSE 0 END), 0) as approved_paise,
                   COALESCE(SUM(CASE WHEN status = 'paid' THEN payout_amount_paise ELSE 0 END), 0) as paid_paise
            FROM delivery_earnings WHERE delivery_person_id = ?
            """,
            (delivery_person_id,),
            one=True,
        )
        history = query_db(
            """
            SELECT id, payout_reference, amount_paise, status, notes, created_at, paid_at
            FROM payout_transactions
            WHERE recipient_type = 'delivery' AND recipient_id = ?
            ORDER BY id DESC LIMIT 20
            """,
            (delivery_person_id,),
        )
        return {
            "demo_mode": True,
            "label": "DEMO / SIMULATED FINANCIALS",
            "accepted_deliveries": int(counts["accepted_deliveries"] or 0) if counts else 0,
            "completed_deliveries": int(counts["completed_deliveries"] or 0) if counts else 0,
            "rejected_deliveries": int(counts["rejected_deliveries"] or 0) if counts else 0,
            "total_earnings": from_paise(agg["total_paise"] if agg else 0),
            "earnings_today": from_paise(agg["today_paise"] if agg else 0),
            "earnings_week": from_paise(agg["week_paise"] if agg else 0),
            "earnings_month": from_paise(agg["month_paise"] if agg else 0),
            "pending_payout": from_paise(agg["pending_paise"] if agg else 0),
            "approved_payout": from_paise(agg["approved_paise"] if agg else 0),
            "paid_payout": from_paise(agg["paid_paise"] if agg else 0),
            "payout_history": [
                {
                    "id": h["id"],
                    "payout_reference": h["payout_reference"],
                    "amount": from_paise(h["amount_paise"]),
                    "status": h["status"],
                    "notes": h["notes"],
                    "created_at": h["created_at"],
                    "paid_at": h["paid_at"],
                }
                for h in history
            ],
        }

    @classmethod
    def get_admin_financials(cls) -> dict[str, Any]:
        settings = cls.get_settings()
        pay_agg = query_db(
            """
            SELECT COUNT(*) as total_attempts,
                   COALESCE(SUM(CASE WHEN status = 'success' THEN amount ELSE 0 END), 0) as successful_payments_amount,
                   COUNT(CASE WHEN status = 'success' THEN 1 END) as successful_payments_count,
                   COUNT(CASE WHEN status = 'failed' AND COALESCE(raw_response_json, '') NOT LIKE '%"cancelled": true%' THEN 1 END) as failed_payments_count,
                   COUNT(CASE WHEN status = 'failed' AND COALESCE(raw_response_json, '') LIKE '%"cancelled": true%' THEN 1 END) as cancelled_payments_count,
                   COALESCE(SUM(CASE WHEN status = 'refunded' THEN amount ELSE 0 END), 0) as refunds_amount,
                   COUNT(CASE WHEN status = 'refunded' THEN 1 END) as refunds_count
            FROM payments
            """,
            one=True,
        )
        method_rows = query_db(
            """
            SELECT COALESCE(payment_method, 'UPI') as method,
                   COUNT(*) as count,
                   COALESCE(SUM(CASE WHEN status = 'success' THEN amount ELSE 0 END), 0) as success_amount
            FROM payments
            GROUP BY COALESCE(payment_method, 'UPI')
            """
        )
        recent_txns = query_db(
            """
            SELECT p.id, p.order_id, p.amount, p.currency, p.payment_method, p.status,
                   p.transaction_reference, p.raw_response_json, p.created_at,
                   u.full_name as customer_name, u.email as customer_email, o.order_status
            FROM payments p
            JOIN orders o ON p.order_id = o.id
            JOIN users u ON o.customer_id = u.id
            ORDER BY p.id DESC LIMIT 30
            """
        )
        pe_agg = query_db(
            """
            SELECT COALESCE(SUM(CASE WHEN status != 'reversed' THEN gross_sales_paise ELSE 0 END), 0) as gross_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' THEN platform_commission_paise ELSE 0 END), 0) as comm_paise,
                   COALESCE(SUM(CASE WHEN status != 'reversed' THEN net_earnings_paise ELSE 0 END), 0) as net_paise,
                   COALESCE(SUM(CASE WHEN status IN ('pending', 'approved') THEN net_earnings_paise ELSE 0 END), 0) as pending_paise,
                   COALESCE(SUM(CASE WHEN status = 'paid' THEN net_earnings_paise ELSE 0 END), 0) as paid_paise
            FROM pharmacy_earnings
            """,
            one=True,
        )
        de_agg = query_db(
            """
            SELECT COALESCE(SUM(CASE WHEN status != 'reversed' THEN payout_amount_paise ELSE 0 END), 0) as total_paise,
                   COALESCE(SUM(CASE WHEN status IN ('pending', 'approved') THEN payout_amount_paise ELSE 0 END), 0) as pending_paise,
                   COALESCE(SUM(CASE WHEN status = 'paid' THEN payout_amount_paise ELSE 0 END), 0) as paid_paise
            FROM delivery_earnings
            """,
            one=True,
        )
        pharmacy_partners = query_db(
            """
            SELECT p.id as recipient_id, p.name, p.city, p.status,
                   COUNT(DISTINCT o.id) as total_orders,
                   COALESCE(SUM(CASE WHEN pe.status != 'reversed' THEN pe.gross_sales_paise ELSE 0 END), 0) as gross_paise,
                   COALESCE(SUM(CASE WHEN pe.status != 'reversed' THEN pe.net_earnings_paise ELSE 0 END), 0) as net_paise,
                   COALESCE(SUM(CASE WHEN pe.status IN ('pending', 'approved') THEN pe.net_earnings_paise ELSE 0 END), 0) as pending_paise,
                   COALESCE(SUM(CASE WHEN pe.status = 'paid' THEN pe.net_earnings_paise ELSE 0 END), 0) as paid_paise
            FROM pharmacies p
            LEFT JOIN orders o ON p.id = o.pharmacy_id
            LEFT JOIN pharmacy_earnings pe ON o.id = pe.order_id
            GROUP BY p.id
            ORDER BY net_paise DESC, p.id ASC
            """
        )
        delivery_partners = query_db(
            """
            SELECT u.id as recipient_id, u.full_name as name, u.email,
                   COUNT(DISTINCT CASE WHEN da.status = 'delivered' THEN da.id END) as completed_deliveries,
                   COALESCE(SUM(CASE WHEN de.status != 'reversed' THEN de.payout_amount_paise ELSE 0 END), 0) as total_paise,
                   COALESCE(SUM(CASE WHEN de.status IN ('pending', 'approved') THEN de.payout_amount_paise ELSE 0 END), 0) as pending_paise,
                   COALESCE(SUM(CASE WHEN de.status = 'paid' THEN de.payout_amount_paise ELSE 0 END), 0) as paid_paise
            FROM users u
            LEFT JOIN delivery_assignments da ON u.id = da.delivery_person_id
            LEFT JOIN delivery_earnings de ON u.id = de.delivery_person_id
            WHERE u.role = 'delivery'
            GROUP BY u.id
            ORDER BY total_paise DESC, u.id ASC
            """
        )
        ledger = query_db(
            """
            SELECT id, entry_type, order_id, payout_id, entity_type, entity_id, amount_paise, description, created_at
            FROM financial_ledger_entries
            ORDER BY id DESC LIMIT 30
            """
        )
        pending_payouts_total = from_paise((pe_agg["pending_paise"] if pe_agg else 0) + (de_agg["pending_paise"] if de_agg else 0))
        completed_payouts_total = from_paise((pe_agg["paid_paise"] if pe_agg else 0) + (de_agg["paid_paise"] if de_agg else 0))
        return {
            "demo_mode": True,
            "label": "DEMO / SIMULATED FINANCIALS",
            "settings": settings,
            "summary": {
                "total_payment_attempts": int(pay_agg["total_attempts"] or 0) if pay_agg else 0,
                "customer_payments_received": round(float(pay_agg["successful_payments_amount"] or 0), 2) if pay_agg else 0.0,
                "successful_payments_count": int(pay_agg["successful_payments_count"] or 0) if pay_agg else 0,
                "failed_payments_count": int(pay_agg["failed_payments_count"] or 0) if pay_agg else 0,
                "cancelled_payments_count": int(pay_agg["cancelled_payments_count"] or 0) if pay_agg else 0,
                "refunds_amount": round(float(pay_agg["refunds_amount"] or 0), 2) if pay_agg else 0.0,
                "refunds_count": int(pay_agg["refunds_count"] or 0) if pay_agg else 0,
                "gross_medicine_sales": from_paise(pe_agg["gross_paise"] if pe_agg else 0),
                "platform_commission_revenue": from_paise(pe_agg["comm_paise"] if pe_agg else 0),
                "pharmacy_net_earnings": from_paise(pe_agg["net_paise"] if pe_agg else 0),
                "delivery_partner_earnings": from_paise(de_agg["total_paise"] if de_agg else 0),
                "pending_payouts": pending_payouts_total,
                "completed_payouts": completed_payouts_total,
            },
            "payment_method_breakdown": [
                {
                    "method": m["method"],
                    "count": int(m["count"] or 0),
                    "success_amount": round(float(m["success_amount"] or 0), 2),
                }
                for m in method_rows
            ],
            "transactions": [
                {
                    "id": t["id"],
                    "order_id": t["order_id"],
                    "customer_name": t["customer_name"],
                    "customer_email": t["customer_email"],
                    "order_status": t["order_status"],
                    "payment_method": t["payment_method"] or "UPI",
                    "amount": round(float(t["amount"] or 0), 2),
                    "status": "cancelled" if (t["status"] == "failed" and '"cancelled": true' in (t["raw_response_json"] or "")) else t["status"],
                    "transaction_reference": t["transaction_reference"],
                    "created_at": t["created_at"],
                }
                for t in recent_txns
            ],
            "pharmacy_analytics": [
                {
                    "recipient_type": "pharmacy",
                    "recipient_id": p["recipient_id"],
                    "name": p["name"],
                    "city": p["city"],
                    "total_orders": int(p["total_orders"] or 0),
                    "gross_sales": from_paise(p["gross_paise"]),
                    "net_earnings": from_paise(p["net_paise"]),
                    "pending_payout": from_paise(p["pending_paise"]),
                    "paid_payout": from_paise(p["paid_paise"]),
                }
                for p in pharmacy_partners
            ],
            "delivery_analytics": [
                {
                    "recipient_type": "delivery",
                    "recipient_id": d["recipient_id"],
                    "name": d["name"],
                    "email": d["email"],
                    "completed_deliveries": int(d["completed_deliveries"] or 0),
                    "total_earnings": from_paise(d["total_paise"]),
                    "pending_payout": from_paise(d["pending_paise"]),
                    "paid_payout": from_paise(d["paid_paise"]),
                }
                for d in delivery_partners
            ],
            "ledger_entries": [
                {
                    "id": l["id"],
                    "entry_type": l["entry_type"],
                    "order_id": l["order_id"],
                    "payout_id": l["payout_id"],
                    "entity_type": l["entity_type"],
                    "entity_id": l["entity_id"],
                    "amount": from_paise(l["amount_paise"]),
                    "description": l["description"],
                    "created_at": l["created_at"],
                }
                for l in ledger
            ],
        }
