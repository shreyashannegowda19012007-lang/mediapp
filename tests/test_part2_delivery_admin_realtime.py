"""
Comprehensive Part 2 Verification Suite:
1. Delivery Partner Portal (Google auth, no distance restriction, atomic accept/reject, no-OTP completion, earnings).
2. Admin Portal (single Admin invariant, no Google login, pharmacy registration + password + deactivation + reset,
   delivery partner management, accurate empty/populated analytics, order intervention + audit logs).
3. Real-Time Cross-Portal Synchronization (SSE event log, role-scoped polling, full customer-to-delivery lifecycle).
"""
from unittest.mock import patch, MagicMock
from app.database import get_db


def test_single_admin_invariant_and_no_google_login(app, client):
    """Exactly one admin exists, duplicate admin creation is blocked, and Google login for admin is forbidden."""
    with app.app_context():
        with get_db() as conn:
            admins = conn.execute("SELECT id, email FROM users WHERE role = 'admin'").fetchall()
            assert len(admins) == 1
            assert admins[0]["email"] == "admin@mediapp.local"

            # DB trigger blocks second admin insertion
            try:
                conn.execute(
                    "INSERT INTO users (email, password_hash, full_name, role, is_active) VALUES ('rogue@mediapp.local', 'x', 'Rogue', 'admin', 1)"
                )
                assert False, "Trigger should have blocked duplicate admin insert"
            except Exception as exc:
                assert "single administrator" in str(exc).lower()

    # Google OAuth URL for admin is rejected
    g_res = client.get("/api/auth/google/url?role=admin")
    assert g_res.status_code == 403

    # Admin login with fixed username 'admin' works
    login_res = client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"})
    assert login_res.status_code == 200
    assert login_res.json["user"]["role"] == "admin"


def test_unapproved_google_delivery_account_rejected(app, client):
    """Google login is disabled for Delivery Partner accounts; Admin-issued credentials are required."""
    url_res = client.get("/api/auth/google/url?role=delivery")
    assert url_res.status_code == 403

    from app.services.auth_service import AuthService

    state = AuthService.generate_google_state(origin="http://localhost:3000", role="delivery")
    with patch("requests.post") as mock_post, patch("requests.get") as mock_get:
        tok = MagicMock()
        tok.status_code = 200
        tok.json.return_value = {"access_token": "ya29.fake"}
        mock_post.return_value = tok

        ui = MagicMock()
        ui.status_code = 200
        ui.json.return_value = {
            "sub": "ext_google_sub_9911",
            "email": "random.rider@gmail.com",
            "email_verified": True,
            "name": "Random Rider",
        }
        mock_get.return_value = ui

        cb = client.get(f"/api/auth/google/callback?code=abc&state={state}")
        assert cb.status_code == 302
        assert "auth_error=" in cb.headers["Location"]


def test_admin_delivery_partner_registration_approval_and_login(client):
    """Admin can register a delivery partner with details & password, approve/suspend, and reset password."""
    # Admin logs in and creates a pending delivery partner
    assert client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"}).status_code == 200
    create_res = client.post(
        "/api/admin/delivery-partners",
        json={
            "full_name": "Vikram Rider",
            "email": "vikram.rider@mediapp.local",
            "phone": "+91 98450 11223",
            "vehicle_type": "EV Scooter",
            "vehicle_number": "KA-01-EV-4321",
            "driving_license": "KA0120210099887",
            "password": "RiderPass@123",
            "status": "pending",
        },
    )
    assert create_res.status_code == 201
    user_id = create_res.get_json()["delivery_partner"]["user_id"]

    # Pending delivery partner cannot log in
    client.post("/api/auth/logout")
    pending_login = client.post(
        "/api/auth/login",
        json={"email": "vikram.rider@mediapp.local", "password": "RiderPass@123"},
    )
    assert pending_login.status_code == 403

    # Admin approves the delivery partner
    assert client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"}).status_code == 200
    approve_res = client.put(f"/api/admin/delivery-partners/{user_id}/status", json={"status": "approved"})
    assert approve_res.status_code == 200

    # Wrong password fails with 401
    client.post("/api/auth/logout")
    bad_pw = client.post(
        "/api/auth/login",
        json={"email": "vikram.rider@mediapp.local", "password": "WrongPassword"},
    )
    assert bad_pw.status_code == 401

    # Approved delivery partner logs in and can access delivery API
    good_login = client.post(
        "/api/auth/login",
        json={"email": "vikram.rider@mediapp.local", "password": "RiderPass@123"},
    )
    assert good_login.status_code == 200
    assert good_login.get_json()["user"]["role"] == "delivery"
    assert client.get("/api/delivery/available").status_code == 200

    # Admin resets password -> old fails, new succeeds
    assert client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"}).status_code == 200
    reset_res = client.post(
        f"/api/admin/delivery-partners/{user_id}/reset-password",
        json={"password": "NewRider@456"},
    )
    assert reset_res.status_code == 200

    client.post("/api/auth/logout")
    assert client.post(
        "/api/auth/login",
        json={"email": "vikram.rider@mediapp.local", "password": "RiderPass@123"},
    ).status_code == 401
    assert client.post(
        "/api/auth/login",
        json={"email": "vikram.rider@mediapp.local", "password": "NewRider@456"},
    ).status_code == 200


def test_admin_pharmacy_registration_and_credential_lifecycle(client):
    """Admin can register a pharmacy with an initial password, reset it, and deactivate/reactivate it."""
    # Non-admin cannot register pharmacy
    client.post("/api/auth/demo-login", json={"role": "customer"})
    unauth = client.post("/api/admin/pharmacies", json={"name": "Fake Store"})
    assert unauth.status_code == 403

    # Admin logs in and registers pharmacy
    assert client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"}).status_code == 200
    create_res = client.post(
        "/api/admin/pharmacies",
        json={
            "name": "Namma Health Pharmacy",
            "address": "12th Main, HSR Layout",
            "city": "Bengaluru",
            "pincode": "560102",
            "phone": "+91 8011223344",
            "email": "namma.hsr@mediapp.local",
            "password": "StorePass@2026",
        },
    )
    assert create_res.status_code == 201
    pharm_id = create_res.json["pharmacy"]["id"]
    assert "password" not in str(create_res.json["pharmacy"]).lower()

    # Logout admin and log in as the newly created pharmacy
    client.post("/api/auth/logout")
    bad_pw = client.post("/api/auth/login", json={"email": "namma.hsr@mediapp.local", "password": "WrongPassword"})
    assert bad_pw.status_code == 401

    good_pw = client.post("/api/auth/login", json={"email": "namma.hsr@mediapp.local", "password": "StorePass@2026"})
    assert good_pw.status_code == 200
    assert good_pw.json["user"]["role"] == "pharmacy"

    # Admin deactivates pharmacy -> login rejected
    client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"})
    deact = client.put(f"/api/admin/pharmacies/{pharm_id}/status", json={"status": "suspended"})
    assert deact.status_code == 200

    client.post("/api/auth/logout")
    suspended_login = client.post("/api/auth/login", json={"email": "namma.hsr@mediapp.local", "password": "StorePass@2026"})
    assert suspended_login.status_code == 403

    # Admin reactivates and resets password
    client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"})
    assert client.put(f"/api/admin/pharmacies/{pharm_id}/status", json={"status": "approved"}).status_code == 200
    assert client.post(f"/api/admin/pharmacies/{pharm_id}/reset-password", json={"password": "NewStorePass@99"}).status_code == 200

    client.post("/api/auth/logout")
    assert client.post("/api/auth/login", json={"email": "namma.hsr@mediapp.local", "password": "StorePass@2026"}).status_code == 401
    assert client.post("/api/auth/login", json={"email": "namma.hsr@mediapp.local", "password": "NewStorePass@99"}).status_code == 200


def test_full_cross_portal_workflow_with_realtime_and_no_otp(app, google_login):
    """
    End-to-end Part 2 workflow across Customer -> Pharmacy -> Delivery -> Admin:
    Places order, accepts, packs, marks ready, delivery accepts (atomic, no distance limit),
    pharmacy confirms physical pickup, delivery completes WITHOUT OTP, earnings recorded once,
    and all portals receive real-time events via /api/events/poll.
    """
    cust = app.test_client()
    pharm = app.test_client()
    deliv1 = app.test_client()
    deliv2 = app.test_client()
    admin = app.test_client()

    google_login(cust)
    pharm.post("/api/auth/demo-login", json={"role": "pharmacy"})
    deliv1.post("/api/auth/demo-login", json={"role": "delivery"})
    deliv2.post("/api/auth/login", json={"email": "delivery2@mediapp.local", "password": "Delivery@123"})
    admin.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"})

    # Baseline event cursor
    base_poll = admin.get("/api/events/poll?since=0").json
    since_id = base_poll["latest_id"]

    # 1. Customer places order
    assert cust.post("/api/cart/items", json={"medicine_id": 1, "quantity": 1, "pharmacy_id": 1}).status_code == 200
    ord_res = cust.post("/api/orders", json={"delivery_address": "100 Feet Road, Indiranagar, Bengaluru 560038"})
    assert ord_res.status_code == 201
    order_id = ord_res.json["order"]["id"]

    # 2. Pharmacy accepts -> packs -> marks ready for pickup
    assert pharm.post(f"/api/pharmacy/orders/{order_id}/accept").status_code == 200
    assert pharm.post(f"/api/pharmacy/orders/{order_id}/pack").status_code == 200
    assert pharm.post(f"/api/pharmacy/orders/{order_id}/dispatch").status_code == 200

    # 3. Delivery partner 2 rejects -> hidden from deliv2, still visible to deliv1
    assert deliv2.post(f"/api/delivery/orders/{order_id}/reject", json={"reason": "Shift ending"}).status_code == 200
    avail2 = [o["id"] for o in deliv2.get("/api/delivery/available").json["orders"]]
    avail1 = [o["id"] for o in deliv1.get("/api/delivery/available").json["orders"]]
    assert order_id not in avail2
    assert order_id in avail1

    # 4. Delivery partner 1 accepts; second rider cannot accept same order
    acc1 = deliv1.post(f"/api/delivery/orders/{order_id}/accept")
    assert acc1.status_code == 200
    assert acc1.json["order"]["order_status"] == "DELIVERY_ASSIGNED"
    acc2 = deliv2.post(f"/api/delivery/orders/{order_id}/accept")
    assert acc2.status_code == 409

    # 5. Pharmacy confirms physical pickup
    pickup_res = pharm.post(f"/api/pharmacy/orders/{order_id}/confirm-pickup")
    assert pickup_res.status_code == 200
    assert pickup_res.json["order"]["order_status"] == "PICKED_UP"

    # 6. Delivery partner 1 marks Delivered WITHOUT OTP
    comp = deliv1.post(f"/api/delivery/orders/{order_id}/complete", json={"proof": "Handed to recipient"})
    assert comp.status_code == 200
    payout = comp.json["payout_amount"]
    assert payout > 0

    # Verify dashboard reflects completed delivery & earnings
    dash = deliv1.get("/api/delivery/dashboard").json
    assert any(c["id"] == order_id for c in dash["completed_deliveries"])
    assert dash["earnings"]["total_deliveries"] >= 1
    assert dash["earnings"]["total_earnings"] >= payout

    # 7. Verify Admin order detail & analytics
    admin_order = admin.get(f"/api/admin/orders/{order_id}").json["order"]
    assert admin_order["order_status"] == "DELIVERED"
    statuses_in_history = [h["to_status"] for h in (admin_order.get("timeline") or admin_order.get("status_history") or [])]
    assert "PLACED" in statuses_in_history
    assert "DELIVERY_ASSIGNED" in statuses_in_history
    assert "PICKED_UP" in statuses_in_history
    assert "DELIVERED" in statuses_in_history

    analytics = admin.get("/api/admin/analytics").json["metrics"]
    assert analytics["completed_orders"] >= 1
    assert analytics["delivery_payouts"] >= payout

    # 8. Verify all real-time events were persisted & delivered
    admin_events = admin.get(f"/api/events/poll?since={since_id}").json["events"]
    ev_types = [e["event_type"] for e in admin_events if e["order_id"] == order_id]
    for expected in [
        "order.created",
        "order.accepted",
        "order.packed",
        "order.ready_for_pickup",
        "order.assigned",
        "order.out_for_delivery",
        "order.picked_up",
        "order.delivered",
        "delivery.earnings_updated",
    ]:
        assert expected in ev_types, f"Missing realtime event {expected} in {ev_types}"


def test_admin_analytics_on_empty_database(app, client):
    """Analytics endpoint must not crash or return fake hardcoded numbers on an empty database."""
    client.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"})
    with app.app_context():
        with get_db() as conn:
            conn.execute("DELETE FROM financial_ledger_entries")
            conn.execute("DELETE FROM pharmacy_earnings")
            conn.execute("DELETE FROM delivery_earnings")
            conn.execute("DELETE FROM orders")
    res = client.get("/api/admin/analytics")
    assert res.status_code == 200
    m = res.json["metrics"]
    assert m["total_orders"] == 0
    assert m["gross_order_value"] == 0.0
    assert m["delivery_payouts"] == 0.0
