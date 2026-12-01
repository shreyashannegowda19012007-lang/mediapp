"""
Delivery Portal API Routes for MediApp.
Manages delivery personnel profile, available delivery pool (no distance restrictions),
atomic assignment claims & rejections, no-OTP delivery completion, and authoritative earnings.
"""
import json
from datetime import datetime, timezone
from flask import Blueprint, request, jsonify, session
from app.services.auth_service import login_required, roles_required
from app.services.order_service import OrderService
from app.services.realtime_service import RealtimeService
from app.database import query_db, get_db, transaction

delivery_bp = Blueprint("delivery", __name__, url_prefix="/api/delivery")


def get_delivery_payout_rate(conn=None) -> float:
    row = query_db("SELECT value FROM platform_settings WHERE key = 'delivery_payout_rate'", one=True, conn=conn)
    try:
        return round(float(row["value"]), 2) if row else 75.0
    except Exception:
        return 75.0


def check_delivery_authorization():
    if session.get("role") == "admin":
        return
    user_id = session.get("user_id")
    dp = query_db("SELECT status FROM delivery_profiles WHERE user_id = ?", (user_id,), one=True)
    if not dp:
        raise PermissionError("No delivery partner profile found for this user account.")
    if dp["status"] != "approved":
        raise PermissionError(
            f"Delivery partner account status is '{dp['status']}'. Must be 'approved' to claim and perform deliveries."
        )


def _format_delivery_address(raw_addr: str | None) -> str:
    if not raw_addr:
        return "Delivery address provided upon pickup"
    try:
        parsed = json.loads(raw_addr)
        if isinstance(parsed, dict):
            parts = [
                parsed.get("line1") or parsed.get("address_line1") or "",
                parsed.get("line2") or parsed.get("address_line2") or "",
                parsed.get("city") or "",
                parsed.get("pincode") or "",
            ]
            cleaned = ", ".join(p.strip() for p in parts if p and str(p).strip())
            return cleaned or str(raw_addr).strip('"')
        return str(parsed)
    except Exception:
        return str(raw_addr).strip('"')


def _get_order_items_summary(order_id: str) -> list[dict]:
    rows = query_db(
        """
        SELECT medicine_id, medicine_name_snapshot as medicine_name,
               strength_snapshot as strength, dosage_form_snapshot as dosage_form, quantity
        FROM order_items
        WHERE order_id = ?
        """,
        (order_id,),
    )
    return [dict(r) for r in rows]


def _get_available_orders_for_user(user_id: int) -> list[dict]:
    """Returns ALL READY_FOR_PICKUP unassigned orders (no distance/GPS filtering)."""
    payout_rate = get_delivery_payout_rate()
    orders = query_db(
        """
        SELECT o.id, o.order_status, o.total_amount, o.delivery_fee, o.delivery_notes,
               o.created_at, o.updated_at,
               p.name as pharmacy_name, p.address as pharmacy_address, p.phone as pharmacy_phone,
               o.delivery_address_json,
               (SELECT COUNT(*) FROM order_items WHERE order_id = o.id) as item_count
        FROM orders o
        JOIN pharmacies p ON o.pharmacy_id = p.id
        WHERE o.order_status = 'READY_FOR_PICKUP'
          AND o.delivery_person_id IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM delivery_rejections dr
              WHERE dr.order_id = o.id AND dr.delivery_person_id = ?
          )
        ORDER BY o.updated_at ASC, o.created_at ASC
        """,
        (user_id,),
    )
    result = []
    for o in orders:
        d = dict(o)
        d["delivery_address"] = _format_delivery_address(d.pop("delivery_address_json", None))
        d["delivery_payout"] = payout_rate
        d["items"] = _get_order_items_summary(d["id"])
        result.append(d)
    return result


def _get_active_orders_for_user(user_id: int) -> list[dict]:
    payout_rate = get_delivery_payout_rate()
    orders = query_db(
        """
        SELECT o.id, o.order_status, o.total_amount, o.delivery_fee, o.delivery_notes,
               o.delivery_address_json, o.created_at, o.updated_at,
               u.full_name as customer_name, u.phone as customer_phone,
               p.name as pharmacy_name, p.address as pharmacy_address, p.phone as pharmacy_phone,
               da.pickup_time, da.status as assignment_status
        FROM orders o
        JOIN users u ON o.customer_id = u.id
        JOIN pharmacies p ON o.pharmacy_id = p.id
        JOIN delivery_assignments da ON o.id = da.order_id
        WHERE o.delivery_person_id = ?
          AND o.order_status IN ('DELIVERY_ASSIGNED', 'PICKED_UP', 'IN_TRANSIT')
        ORDER BY o.updated_at DESC
        """,
        (user_id,),
    )
    result = []
    for o in orders:
        d = dict(o)
        d["delivery_address"] = _format_delivery_address(d.pop("delivery_address_json", None))
        d["delivery_payout"] = payout_rate
        d["items"] = _get_order_items_summary(d["id"])
        result.append(d)
    return result


def _get_completed_deliveries_for_user(user_id: int) -> list[dict]:
    rows = query_db(
        """
        SELECT o.id, o.order_status, o.total_amount, o.delivery_fee, o.created_at, o.updated_at,
               o.delivery_address_json, p.name as pharmacy_name, p.address as pharmacy_address,
               da.pickup_time, da.delivery_time, da.proof_of_delivery,
               COALESCE(de.amount, 0.0) as payout_amount,
               COALESCE(de.payout_status, 'pending') as payout_status
        FROM orders o
        JOIN pharmacies p ON o.pharmacy_id = p.id
        JOIN delivery_assignments da ON o.id = da.order_id
        LEFT JOIN delivery_earnings de ON o.id = de.order_id
        WHERE o.delivery_person_id = ? AND o.order_status = 'DELIVERED'
        ORDER BY da.delivery_time DESC, o.updated_at DESC
        LIMIT 50
        """,
        (user_id,),
    )
    result = []
    for r in rows:
        d = dict(r)
        d["delivery_address"] = _format_delivery_address(d.pop("delivery_address_json", None))
        result.append(d)
    return result


def _get_rejected_orders_for_user(user_id: int) -> list[dict]:
    rows = query_db(
        """
        SELECT dr.order_id as id, dr.reason, dr.created_at as rejected_at,
               o.order_status, p.name as pharmacy_name, p.address as pharmacy_address,
               o.delivery_address_json
        FROM delivery_rejections dr
        JOIN orders o ON dr.order_id = o.id
        JOIN pharmacies p ON o.pharmacy_id = p.id
        WHERE dr.delivery_person_id = ?
        ORDER BY dr.created_at DESC
        LIMIT 50
        """,
        (user_id,),
    )
    result = []
    for r in rows:
        d = dict(r)
        d["delivery_address"] = _format_delivery_address(d.pop("delivery_address_json", None))
        result.append(d)
    return result


def _compute_earnings_summary(user_id: int) -> dict:
    payout_rate = get_delivery_payout_rate()
    agg = query_db(
        """
        SELECT
            COALESCE(SUM(amount), 0.0) as total_earnings,
            COUNT(*) as total_deliveries,
            COALESCE(SUM(CASE WHEN date(earned_at) = date('now') THEN amount ELSE 0 END), 0.0) as today,
            COALESCE(SUM(CASE WHEN earned_at >= datetime('now', '-7 days') THEN amount ELSE 0 END), 0.0) as week,
            COALESCE(SUM(CASE WHEN strftime('%Y-%m', earned_at) = strftime('%Y-%m', 'now') THEN amount ELSE 0 END), 0.0) as month,
            COALESCE(SUM(CASE WHEN payout_status = 'pending' THEN amount ELSE 0 END), 0.0) as pending_payout,
            COALESCE(SUM(CASE WHEN payout_status = 'paid' THEN amount ELSE 0 END), 0.0) as paid_payout
        FROM delivery_earnings
        WHERE delivery_person_id = ?
        """,
        (user_id,),
        one=True,
    )
    history = query_db(
        """
        SELECT de.order_id, de.amount, de.payout_status, de.earned_at, de.paid_at,
               p.name as pharmacy_name
        FROM delivery_earnings de
        JOIN orders o ON de.order_id = o.id
        JOIN pharmacies p ON o.pharmacy_id = p.id
        WHERE de.delivery_person_id = ?
        ORDER BY de.earned_at DESC
        LIMIT 50
        """,
        (user_id,),
    )
    return {
        "payout_rate": payout_rate,
        "today": round(float(agg["today"]), 2) if agg else 0.0,
        "week": round(float(agg["week"]), 2) if agg else 0.0,
        "month": round(float(agg["month"]), 2) if agg else 0.0,
        "total_earnings": round(float(agg["total_earnings"]), 2) if agg else 0.0,
        "total_deliveries": int(agg["total_deliveries"]) if agg else 0,
        "pending_payout": round(float(agg["pending_payout"]), 2) if agg else 0.0,
        "paid_payout": round(float(agg["paid_payout"]), 2) if agg else 0.0,
        "history": [dict(h) for h in history],
    }


@delivery_bp.route("/profile", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_delivery_profile():
    user_id = session["user_id"]
    profile = query_db(
        """
        SELECT u.id, u.full_name, u.email, u.phone, dp.*
        FROM users u
        LEFT JOIN delivery_profiles dp ON u.id = dp.user_id
        WHERE u.id = ?
        """,
        (user_id,),
        one=True,
    )
    return jsonify({"status": "success", "profile": dict(profile) if profile else None})


@delivery_bp.route("/dashboard", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_delivery_dashboard():
    """Returns full Delivery Partner dashboard state backed by authoritative DB records."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    available = _get_available_orders_for_user(user_id)
    active = _get_active_orders_for_user(user_id)
    completed = _get_completed_deliveries_for_user(user_id)
    rejected = _get_rejected_orders_for_user(user_id)
    earnings = _compute_earnings_summary(user_id)

    return jsonify({
        "status": "success",
        "available_orders": available,
        "active_orders": active,
        "completed_deliveries": completed,
        "rejected_orders": rejected,
        "earnings": earnings,
    })


@delivery_bp.route("/earnings", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_delivery_earnings():
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403
    user_id = session["user_id"]
    if session.get("role") == "admin" and request.args.get("delivery_person_id", type=int):
        user_id = request.args.get("delivery_person_id", type=int)
    from app.services.financial_service import FinancialService
    return jsonify({
        "status": "success",
        "delivery_person_id": user_id,
        "earnings": _compute_earnings_summary(user_id),
        "financials": FinancialService.get_delivery_financials(user_id),
    })


@delivery_bp.route("/location", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def update_delivery_location():
    """Broadcasts rider GPS coordinates and updates live location in database."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    data = request.get_json() or {}
    lat = data.get("latitude")
    lon = data.get("longitude")

    if lat is None or lon is None:
        return jsonify({"error": "Both latitude and longitude are required."}), 400

    try:
        lat_f = float(lat)
        lon_f = float(lon)
        if not (-90 <= lat_f <= 90 and -180 <= lon_f <= 180):
            return jsonify({"error": "Coordinates out of bounds."}), 400
    except (ValueError, TypeError):
        return jsonify({"error": "Coordinates must be valid numeric values."}), 400

    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE delivery_profiles SET current_latitude = ?, current_longitude = ? WHERE user_id = ?",
        (lat_f, lon_f, user_id),
    )
    conn.commit()
    return jsonify({
        "status": "success",
        "message": "Delivery location updated.",
        "location": {"latitude": lat_f, "longitude": lon_f},
    })


@delivery_bp.route("/available", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_available_deliveries():
    """Returns all orders ready for pickup (no geographical distance restrictions)."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    order_list = _get_available_orders_for_user(session["user_id"])
    return jsonify({
        "status": "success",
        "orders": order_list,
        "available_orders": order_list,
    })


@delivery_bp.route("/active", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_active_delivery():
    """Returns the deliveries currently assigned to and being fulfilled by this user."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    active = _get_active_orders_for_user(session["user_id"])
    return jsonify({
        "status": "success",
        "active_order": active[0] if active else None,
        "active_orders": active,
    })


@delivery_bp.route("/orders/<string:order_id>/claim", methods=["POST"])
@delivery_bp.route("/orders/<string:order_id>/accept", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def claim_delivery(order_id: str):
    """Atomically accepts/claims an order from the available pool."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    conn = get_db()
    with transaction(conn):
        cur = conn.cursor()
        order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=conn)
        if not order:
            return jsonify({"error": f"Order '{order_id}' not found."}), 404

        active_count_row = query_db(
            """
            SELECT COUNT(*) as c FROM orders
            WHERE delivery_person_id = ? AND order_status IN ('DELIVERY_ASSIGNED', 'PICKED_UP', 'IN_TRANSIT')
            """,
            (user_id,),
            one=True,
            conn=conn,
        )
        if active_count_row and active_count_row["c"] >= 5:
            return jsonify({
                "error": "You have reached the maximum active delivery capacity (5 orders). Complete existing deliveries before claiming more."
            }), 409

        if order["delivery_person_id"] is not None:
            return jsonify({"error": "This delivery has already been claimed by another rider."}), 409
        if order["order_status"] != "READY_FOR_PICKUP":
            return jsonify({"error": f"Order cannot be claimed in status '{order['order_status']}'."}), 400

        cur.execute(
            """
            UPDATE orders
            SET delivery_person_id = ?, order_status = 'DELIVERY_ASSIGNED', updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND delivery_person_id IS NULL AND order_status = 'READY_FOR_PICKUP'
            """,
            (user_id, order_id),
        )
        if cur.rowcount == 0:
            return jsonify({"error": "This delivery has already been claimed by another rider."}), 409

        cur.execute(
            """
            INSERT INTO delivery_assignments (order_id, delivery_person_id, status)
            VALUES (?, ?, 'assigned')
            ON CONFLICT(order_id) DO UPDATE SET
                delivery_person_id = excluded.delivery_person_id,
                status = 'assigned'
            """,
            (order_id, user_id),
        )
        cur.execute(
            """
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, role, notes)
            VALUES (?, 'READY_FOR_PICKUP', 'DELIVERY_ASSIGNED', ?, 'delivery', 'Accepted by delivery partner — Out for Delivery')
            """,
            (order_id, user_id),
        )

        RealtimeService.emit_event(
            "order.assigned",
            order_id=order_id,
            pharmacy_id=order["pharmacy_id"],
            customer_id=order["customer_id"],
            delivery_person_id=user_id,
            payload={"order_id": order_id, "order_status": "DELIVERY_ASSIGNED", "customer_label": "Out for Delivery"},
            conn=conn,
        )
        RealtimeService.emit_event(
            "order.out_for_delivery",
            order_id=order_id,
            pharmacy_id=order["pharmacy_id"],
            customer_id=order["customer_id"],
            delivery_person_id=user_id,
            payload={"order_id": order_id, "order_status": "DELIVERY_ASSIGNED", "message": "Your order is Out for Delivery"},
            conn=conn,
        )

    updated_order = OrderService.get_order_details(order_id)
    if updated_order:
        updated_order["customer_status_label"] = "Out for Delivery"
    return jsonify({"status": "success", "message": "Delivery accepted and assigned.", "order": updated_order})


@delivery_bp.route("/orders/<string:order_id>/reject", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def reject_delivery(order_id: str):
    """Records delivery partner rejection; releases assignment back to pool if already assigned."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    data = request.get_json() or {}
    reason = (data.get("reason") or "Declined by delivery partner").strip()

    conn = get_db()
    with transaction(conn):
        cur = conn.cursor()
        order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=conn)
        if not order:
            return jsonify({"error": f"Order '{order_id}' not found."}), 404

        if order["order_status"] in ("DELIVERED", "CANCELLED"):
            return jsonify({"error": f"Cannot reject order in terminal status '{order['order_status']}'."}), 400

        if order["delivery_person_id"] is not None and order["delivery_person_id"] != user_id:
            return jsonify({"error": "This order is assigned to another delivery partner."}), 403

        cur.execute(
            """
            INSERT INTO delivery_rejections (order_id, delivery_person_id, reason)
            VALUES (?, ?, ?)
            ON CONFLICT(order_id, delivery_person_id) DO UPDATE SET reason = excluded.reason
            """,
            (order_id, user_id, reason),
        )

        if order["delivery_person_id"] == user_id and order["order_status"] == "DELIVERY_ASSIGNED":
            cur.execute(
                """
                UPDATE orders
                SET delivery_person_id = NULL, order_status = 'READY_FOR_PICKUP', updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND delivery_person_id = ?
                """,
                (order_id, user_id),
            )
            cur.execute(
                "UPDATE delivery_assignments SET status = 'cancelled', failure_reason = ? WHERE order_id = ?",
                (reason, order_id),
            )
            cur.execute(
                """
                INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, role, notes)
                VALUES (?, 'DELIVERY_ASSIGNED', 'READY_FOR_PICKUP', ?, 'delivery', ?)
                """,
                (order_id, user_id, f"Rejected by delivery partner: {reason}"),
            )
            RealtimeService.emit_event(
                "order.ready_for_pickup",
                order_id=order_id,
                pharmacy_id=order["pharmacy_id"],
                customer_id=order["customer_id"],
                payload={"order_id": order_id, "order_status": "READY_FOR_PICKUP", "reassigned": True},
                conn=conn,
            )

        RealtimeService.emit_event(
            "order.rejected",
            order_id=order_id,
            pharmacy_id=order["pharmacy_id"],
            customer_id=order["customer_id"],
            delivery_person_id=user_id,
            payload={"order_id": order_id, "reason": reason, "by_role": "delivery"},
            conn=conn,
        )

    return jsonify({"status": "success", "message": "Order rejected."})


@delivery_bp.route("/orders/<string:order_id>/pickup", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def pickup_order(order_id: str):
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    try:
        conn = get_db()
        with transaction(conn):
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE delivery_assignments
                SET status = 'picked_up', pickup_time = CURRENT_TIMESTAMP
                WHERE order_id = ? AND delivery_person_id = ?
                """,
                (order_id, user_id),
            )
            OrderService.transition_order_status(
                order_id=order_id,
                target_status="PICKED_UP",
                user_id=user_id,
                user_role="delivery",
                notes="Package collected from pharmacy",
                conn=conn,
            )
        return jsonify({"status": "success", "message": "Order marked as picked up."})
    except PermissionError as pe:
        return jsonify({"error": str(pe)}), 403
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@delivery_bp.route("/orders/<string:order_id>/in-transit", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def mark_in_transit(order_id: str):
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    try:
        conn = get_db()
        with transaction(conn):
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE delivery_assignments
                SET status = 'in_transit'
                WHERE order_id = ? AND delivery_person_id = ?
                """,
                (order_id, user_id),
            )
            OrderService.transition_order_status(
                order_id=order_id,
                target_status="IN_TRANSIT",
                user_id=user_id,
                user_role="delivery",
                notes="Rider is en route to delivery address",
                conn=conn,
            )
        return jsonify({"status": "success", "message": "Order marked in transit."})
    except PermissionError as pe:
        return jsonify({"error": str(pe)}), 403
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@delivery_bp.route("/orders/<string:order_id>/complete", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def complete_delivery(order_id: str):
    """
    Marks an assigned order as DELIVERED without mandatory OTP.
    Records delivery earnings idempotently (no duplicate payouts on retry).
    """
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    user_role = session.get("role", "delivery")
    data = request.get_json(silent=True) or {}
    proof = (data.get("proof") or data.get("notes") or "Delivered to customer").strip()

    try:
        conn = get_db()
        with transaction(conn):
            cur = conn.cursor()
            order = query_db("SELECT * FROM orders WHERE id = ?", (order_id,), one=True, conn=conn)
            if not order:
                return jsonify({"error": f"Order {order_id} not found."}), 404

            if user_role != "admin" and order["delivery_person_id"] != user_id:
                return jsonify({"error": "Access denied. This delivery is not assigned to you."}), 403

            current_status = order["order_status"]
            if current_status == "DELIVERED":
                return jsonify({"error": "Order has already been marked as delivered."}), 409

            if current_status not in ("DELIVERY_ASSIGNED", "PICKED_UP", "IN_TRANSIT"):
                return jsonify({"error": f"Order cannot be completed from status '{current_status}'."}), 400

            delivery_uid = order["delivery_person_id"] or user_id
            payout_amount = get_delivery_payout_rate(conn)

            cur.execute(
                """
                UPDATE delivery_assignments
                SET status = 'delivered', delivery_time = CURRENT_TIMESTAMP, proof_of_delivery = ?
                WHERE order_id = ?
                """,
                (proof, order_id),
            )
            cur.execute(
                "UPDATE orders SET delivery_otp = NULL WHERE id = ? AND order_status = ?",
                (order_id, current_status),
            )
            if cur.rowcount != 1:
                return jsonify({"error": "Order status changed concurrently; delivery completion aborted."}), 409

            OrderService.transition_order_status(
                order_id=order_id,
                target_status="DELIVERED",
                user_id=user_id,
                user_role=user_role,
                notes=f"Delivery completed: {proof}",
                conn=conn,
            )

            # Record payout exactly once per order and keep both amount (INR) and payout_amount_paise in sync
            cur.execute(
                """
                INSERT INTO delivery_earnings (order_id, delivery_person_id, amount, payout_status, payout_amount_paise, status)
                VALUES (?, ?, ?, 'pending', ?, 'pending')
                ON CONFLICT(order_id) DO UPDATE SET
                    amount = excluded.amount,
                    payout_amount_paise = CASE
                        WHEN delivery_earnings.payout_amount_paise > 0 THEN delivery_earnings.payout_amount_paise
                        ELSE excluded.payout_amount_paise
                    END
                """,
                (order_id, delivery_uid, payout_amount, int(round(payout_amount * 100))),
            )
            RealtimeService.emit_event(
                "delivery.earnings_updated",
                order_id=order_id,
                pharmacy_id=order["pharmacy_id"],
                customer_id=order["customer_id"],
                delivery_person_id=delivery_uid,
                payload={"order_id": order_id, "amount": payout_amount},
                conn=conn,
            )

        return jsonify({
            "status": "success",
            "message": "Order marked as successfully delivered.",
            "payout_amount": payout_amount,
        })
    except PermissionError as pe:
        return jsonify({"error": str(pe)}), 403
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@delivery_bp.route("/orders/<string:order_id>/fail", methods=["POST"])
@login_required
@roles_required("delivery", "admin")
def fail_delivery(order_id: str):
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403

    user_id = session["user_id"]
    data = request.get_json() or {}
    reason = data.get("reason", "Customer unavailable / Address unreachable")

    try:
        conn = get_db()
        with transaction(conn):
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE delivery_assignments
                SET status = 'failed', failure_reason = ?
                WHERE order_id = ? AND delivery_person_id = ?
                """,
                (reason, order_id, user_id),
            )
            OrderService.transition_order_status(
                order_id=order_id,
                target_status="DELIVERY_FAILED",
                user_id=user_id,
                user_role="delivery",
                notes=f"Delivery failed attempt: {reason}",
                conn=conn,
            )
        return jsonify({"status": "success", "message": "Order status updated to delivery failed."})
    except PermissionError as pe:
        return jsonify({"error": str(pe)}), 403
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@delivery_bp.route("/history", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_delivery_history():
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403
    return jsonify({"status": "success", "history": _get_completed_deliveries_for_user(session["user_id"])})


@delivery_bp.route("/financials", methods=["GET"])
@login_required
@roles_required("delivery", "admin")
def get_delivery_financials():
    """Returns financial ledger breakdown for the authenticated delivery partner."""
    try:
        check_delivery_authorization()
    except PermissionError as e:
        return jsonify({"error": str(e)}), 403
    user_id = session["user_id"]
    if session.get("role") == "admin" and request.args.get("delivery_person_id", type=int):
        user_id = request.args.get("delivery_person_id", type=int)
    from app.services.financial_service import FinancialService
    return jsonify({
        "status": "success",
        "delivery_person_id": user_id,
        "financials": FinancialService.get_delivery_financials(user_id),
    })
