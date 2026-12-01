"""
MediApp Pay API Routes.
Handles payment intent initiation, server-controlled simulated processing,
cancellation, and customer-scoped payment transaction history.
"""
from flask import Blueprint, request, jsonify, session
from app.services.auth_service import login_required
from app.services.payment_service import PaymentService
from app.database import query_db

payment_bp = Blueprint("payments", __name__, url_prefix="/api/payments")


@payment_bp.route("/create-order", methods=["POST"])
@login_required
def create_payment_order():
    data = request.get_json() or {}
    order_id = data.get("order_id")
    payment_method = str(data.get("payment_method") or "UPI").upper().strip()
    if not order_id:
        return jsonify({"error": "order_id is required."}), 400

    user_id = session["user_id"]
    role = session["role"]
    order = query_db("SELECT customer_id FROM orders WHERE id = ?", (order_id,), one=True)
    if not order:
        return jsonify({"error": f"Order '{order_id}' not found."}), 404
    if role != "admin" and order["customer_id"] != user_id:
        return jsonify({"error": "Access denied. You do not own this order."}), 403

    try:
        payment_order = PaymentService.initiate_payment(order_id, payment_method=payment_method)
        return jsonify({"status": "success", "payment_order": payment_order})
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"Failed to initiate payment: {str(e)}"}), 500


@payment_bp.route("/verify", methods=["POST"])
@payment_bp.route("/process", methods=["POST"])
@login_required
def verify_payment():
    data = request.get_json() or {}
    order_id = data.get("order_id")
    if not order_id:
        return jsonify({"error": "order_id is required."}), 400

    user_id = session["user_id"]
    role = session["role"]
    order = query_db("SELECT customer_id FROM orders WHERE id = ?", (order_id,), one=True)
    if not order:
        return jsonify({"error": f"Order '{order_id}' not found."}), 404
    if role != "admin" and order["customer_id"] != user_id:
        return jsonify({"error": "Access denied. You do not own this order."}), 403

    try:
        result = PaymentService.complete_payment(order_id, data)
        return jsonify(result)
    except ValueError as e:
        return jsonify({
            "status": "cancelled" if getattr(e, "cancelled", False) else "failed",
            "error": str(e),
            "transaction_reference": getattr(e, "transaction_reference", None),
        }), 400
    except Exception as e:
        return jsonify({"error": f"Payment processing error: {str(e)}"}), 500


@payment_bp.route("/my-transactions", methods=["GET"])
@login_required
def list_my_transactions():
    """Returns payment history strictly scoped to the authenticated customer."""
    user_id = session["user_id"]
    rows = query_db(
        """
        SELECT p.id, p.order_id, p.amount, p.currency, p.payment_method, p.status,
               p.transaction_reference, p.raw_response_json, p.created_at,
               o.order_status, o.payment_status as order_payment_status
        FROM payments p
        JOIN orders o ON p.order_id = o.id
        WHERE o.customer_id = ?
        ORDER BY p.id DESC
        LIMIT 50
        """,
        (user_id,),
    )
    import json
    txns = []
    for r in rows:
        d = dict(r)
        raw = {}
        try:
            raw = json.loads(d.pop("raw_response_json", None) or "{}")
        except Exception:
            pass
        if raw.get("cancelled"):
            d["display_status"] = "CANCELLED"
        elif d["status"] == "success":
            d["display_status"] = "SUCCESS"
        elif d["status"] == "refunded":
            d["display_status"] = "REFUNDED"
        elif d["status"] == "initiated":
            d["display_status"] = "CREATED"
        else:
            d["display_status"] = "FAILED"
        d["failure_reason"] = raw.get("error")
        d["disclosure"] = "SIMULATED PAYMENT — NO REAL MONEY CHARGED"
        txns.append(d)
    return jsonify({"status": "success", "transactions": txns})
