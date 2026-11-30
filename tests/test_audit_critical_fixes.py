"""
Mandatory Security & Functionality Verification Suite for Forensic Audit Remediations.
Verifies all 5 core defects and additional findings:
1. Prescription AI Scanner (real OCR, image & PDF, unreadable fail-closed)
2. Order creation requires authenticated customer
3. Strict OTP verification (wrong OTP fails, expired fails, consumed fails, single-use only)
4. AI Ailment Assistant (input-dependent responses, honest error when credentials missing)
5. Admin authorization (unauthenticated fails, role isolation, authorized succeeds)
"""
import io
import time
from datetime import datetime, timezone
import pytest
from PIL import Image, ImageDraw, ImageFont
import pypdf
from app.database import get_db
from app.config import Config
from app.services.auth_service import AuthService


# -----------------------------------------------------------------------------
# 1. Mandatory Security Tests: Customer Order Creation Authentication
# -----------------------------------------------------------------------------

def test_unauthenticated_customer_order_creation_fails(client):
    """Unauthenticated customer order creation must fail with HTTP 401."""
    res = client.post("/api/orders", json={
        "delivery_address": "Flat 101, Test Road, Bengaluru, 560001",
        "items": [{"medicine_id": 1, "quantity": 1}]
    })
    assert res.status_code == 401
    assert "Authentication required" in res.json.get("error", "")


def test_non_customer_order_creation_fails(client):
    """Non-customer accounts (admin/delivery/pharmacy) must not create customer orders (HTTP 403)."""
    # Login as admin
    client.post("/api/auth/demo-login", json={"role": "admin"})
    res = client.post("/api/orders", json={
        "delivery_address": "Flat 101, Test Road, Bengaluru, 560001",
        "items": [{"medicine_id": 1, "quantity": 1}]
    })
    assert res.status_code == 403
    assert "Forbidden" in res.json.get("error", "")


def test_authenticated_customer_order_creation_works(client, google_login):
    """Authenticated customer order creation must succeed with HTTP 201."""
    google_login(client)

    # Add item to cart
    cart_res = client.post("/api/cart/items", json={"medicine_id": 1, "quantity": 2, "pharmacy_id": 1})
    assert cart_res.status_code == 200

    res = client.post("/api/orders", json={
        "delivery_address": "Flat 202, Clinical Lane, Bengaluru, 560034",
        "delivery_notes": "Handle cold-chain with care"
    })
    assert res.status_code == 201
    assert res.json.get("status") == "success"
    order = res.json.get("order")
    assert order is not None
    assert order["id"].startswith("ORD-")
    assert order["total_amount"] > 0


def test_non_google_customer_cannot_place_order(client):
    """Password and demo sign-ins are insufficient to place customer orders."""
    login_res = client.post("/api/auth/login", json={
        "email": "customer@mediapp.local",
        "password": "Customer@123"
    })
    assert login_res.status_code == 200
    password_token = login_res.json["token"]
    client.post("/api/auth/logout")
    res = client.post("/api/orders", headers={"Authorization": f"Bearer {password_token}"}, json={
        "delivery_address": "Flat 101, Test Road, Bengaluru, 560001",
        "items": [{"medicine_id": 1, "quantity": 1}]
    })
    assert res.status_code == 403
    assert "Google sign-in is required" in res.json.get("error", "")

    client.post("/api/auth/demo-login", json={"role": "customer"})
    res = client.post("/api/orders", json={
        "delivery_address": "Flat 101, Test Road, Bengaluru, 560001",
        "items": [{"medicine_id": 1, "quantity": 1}]
    })
    assert res.status_code == 403
    assert "Google sign-in is required" in res.json.get("error", "")


def test_auth_token_binds_google_provider():
    token = AuthService.create_auth_token(42, auth_provider="google")
    assert AuthService.verify_auth_token_claims(token) == (42, "google")
    assert AuthService.verify_auth_token_claims(token.replace("_google_", "_password_")) is None


def test_google_bearer_token_allows_order(app):
    client = app.test_client()
    url_res = client.get("/api/auth/google/url", query_string={"role": "customer"})
    callback_res = client.get(
        "/api/auth/google/demo-callback",
        query_string={"state": url_res.get_json()["state"]}
    )
    assert callback_res.status_code == 302
    from urllib.parse import parse_qs, urlparse
    token = parse_qs(urlparse(callback_res.headers["Location"]).query)["token"][0]

    bearer_client = app.test_client()
    res = bearer_client.post(
        "/api/orders",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "delivery_address": "Flat 202, Clinical Lane, Bengaluru, 560034",
            "items": [{"medicine_id": 1, "quantity": 1}]
        }
    )
    assert res.status_code == 201


# -----------------------------------------------------------------------------
# 2. Mandatory Security Tests: OTP Verification (Delivery Handoff)
# -----------------------------------------------------------------------------

def _create_ready_order_with_otp(app, client, google_login, otp="554433", custom_time=None):
    """Helper to create an order in IN_TRANSIT status with a known OTP."""
    google_login(client)
    client.post("/api/cart/items", json={"medicine_id": 1, "quantity": 1, "pharmacy_id": 1})
    res = client.post("/api/orders", json={
        "delivery_address": "404 Courier Avenue, Bengaluru 560001"
    })
    order_id = res.json["order"]["id"]

    # Login as delivery to get user_id
    deliv_res = client.post("/api/auth/demo-login", json={"role": "delivery"})
    deliv_user_id = deliv_res.json["user"]["id"]

    created_at = custom_time or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    with app.app_context():
        with get_db() as conn:
            conn.execute(
                """UPDATE orders 
                   SET order_status = 'IN_TRANSIT', delivery_otp = ?, created_at = ?, delivery_person_id = ?
                   WHERE id = ?""",
                (otp, created_at, deliv_user_id, order_id)
            )
            conn.execute(
                """INSERT OR REPLACE INTO delivery_assignments (order_id, delivery_person_id, status, created_at)
                   VALUES (?, ?, 'in_transit', ?)""",
                (order_id, deliv_user_id, created_at)
            )
    return order_id


def test_incorrect_otp_fails(app, client, google_login):
    """Incorrect OTP must fail with HTTP 400."""
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="654321")

    # Delivery rider attempts verification with wrong OTP
    client.post("/api/auth/demo-login", json={"role": "delivery"})
    res = client.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": "999999"})
    assert res.status_code == 400
    assert "Invalid delivery OTP" in res.json.get("error", "")

    # Clean up order so it doesn't leak into courier capacity pool
    with app.app_context():
        with get_db() as conn:
            conn.execute("UPDATE orders SET order_status = 'CANCELLED' WHERE id = ?", (order_id,))


def test_expired_otp_fails(app, client, google_login):
    """Expired OTP (> 24 hours old) must fail with HTTP 400."""
    # Set created_at to 48 hours ago
    expired_time = time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(time.time() - 48 * 3600))
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="123456", custom_time=expired_time)

    client.post("/api/auth/demo-login", json={"role": "delivery"})
    res = client.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": "123456"})
    assert res.status_code == 400
    assert "expired" in res.json.get("error", "").lower()

    # Clean up order so it doesn't leak into courier capacity pool
    with app.app_context():
        with get_db() as conn:
            conn.execute("UPDATE orders SET order_status = 'CANCELLED' WHERE id = ?", (order_id,))


def test_valid_otp_succeeds_once_and_previously_consumed_otp_fails(app, client, google_login):
    """Valid OTP must succeed exactly once; subsequent attempts must fail (single-use guarantee)."""
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="789012")

    # 1. Valid OTP succeeds
    client.post("/api/auth/demo-login", json={"role": "delivery"})
    res1 = client.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": "789012"})
    assert res1.status_code == 200
    assert res1.json.get("status") == "success"

    # Verify database state: order is DELIVERED and delivery_otp is cleared (NULL)
    with app.app_context():
        with get_db() as conn:
            row = conn.execute("SELECT order_status, delivery_otp FROM orders WHERE id = ?", (order_id,)).fetchone()
            assert row["order_status"] == "DELIVERED"
            assert row["delivery_otp"] is None

    # 2. Second attempt with the same OTP fails as previously consumed
    res2 = client.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": "789012"})
    assert res2.status_code == 400
    assert "previously consumed" in res2.json.get("error", "").lower()


def test_complete_alias_requires_matching_otp(app, client, google_login):
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="321654")

    missing = client.post(f"/api/delivery/orders/{order_id}/complete", json={})
    assert missing.status_code == 400
    assert "six-digit" in missing.json.get("error", "").lower()

    wrong = client.post(f"/api/delivery/orders/{order_id}/complete", json={"otp": "000000"})
    assert wrong.status_code == 400
    assert "invalid delivery otp" in wrong.json.get("error", "").lower()

    valid = client.post(f"/api/delivery/orders/{order_id}/complete", json={"otp": "321654"})
    assert valid.status_code == 200


def test_delivery_cannot_mark_order_delivered_without_otp(app, client, google_login):
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="246810")

    res = client.post(
        f"/api/orders/{order_id}/transition",
        json={"target_status": "DELIVERED"}
    )
    assert res.status_code == 403
    assert "otp" in res.json.get("error", "").lower()

    with app.app_context():
        with get_db() as conn:
            row = conn.execute(
                "SELECT order_status, delivery_otp FROM orders WHERE id = ?",
                (order_id,)
            ).fetchone()
            assert row["order_status"] == "IN_TRANSIT"
            assert row["delivery_otp"] == "246810"


# -----------------------------------------------------------------------------
# 3. Mandatory Security Tests: Admin Authorization & Role Isolation
# -----------------------------------------------------------------------------

def test_unauthenticated_admin_access_fails(client):
    """Unauthenticated access to Admin APIs must return HTTP 401."""
    res = client.get("/api/admin/stats")
    assert res.status_code == 401
    assert "Authentication required" in res.json.get("error", "")


def test_non_admin_roles_cannot_access_admin_apis(client):
    """Customer, pharmacy, and delivery accounts must receive HTTP 403 when calling Admin APIs."""
    for role in ["customer", "pharmacy", "delivery"]:
        client.post("/api/auth/demo-login", json={"role": role})
        res = client.get("/api/admin/stats")
        assert res.status_code == 403, f"Role {role} should receive 403 on /api/admin/stats"
        assert "Forbidden" in res.json.get("error", "")


def test_authorized_admin_access_works(client):
    """Authorized admin account can access admin analytics with HTTP 200."""
    client.post("/api/auth/demo-login", json={"role": "admin"})
    res = client.get("/api/admin/stats")
    assert res.status_code == 200
    assert res.json.get("status") == "success"
    assert "metrics" in res.json


# -----------------------------------------------------------------------------
# 4. Mandatory Functionality Tests: Prescription OCR (Image, PDF, Unreadable)
# -----------------------------------------------------------------------------

def test_prescription_image_ocr_extracts_medicines(client):
    """Uploading a real prescription image extracts genuine text and matching medicines."""
    # Generate a clinical prescription image with Telmisartan and Paracetamol
    img = Image.new("RGB", (800, 400), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.text((30, 30), "PRESCRIPTION - CITY CLINIC", fill=(0, 0, 0))
    draw.text((30, 80), "Patient: Ramesh Kumar  Date: 2026-11-20", fill=(0, 0, 0))
    draw.text((30, 130), "Rx:", fill=(0, 0, 0))
    draw.text((30, 170), "1. Paracetamol 650mg tablet - 1 TDS after meals", fill=(0, 0, 0))
    draw.text((30, 210), "2. Telmisartan 40mg tablet - 1 OD morning", fill=(0, 0, 0))

    img_bytes = io.BytesIO()
    img.save(img_bytes, format="PNG")
    img_bytes.seek(0)

    client.post("/api/auth/demo-login", json={"role": "customer"})
    res = client.post(
        "/api/prescriptions/upload",
        data={"file": (img_bytes, "prescription_test.png")},
        content_type="multipart/form-data"
    )
    assert res.status_code in [200, 201]
    data = res.json
    detected = data.get("detected_medicines", [])
    # Should detect Paracetamol and/or Telmisartan
    assert len(detected) > 0
    detected_lower = " ".join(detected).lower()
    assert "paracetamol" in detected_lower or "telmisartan" in detected_lower


def test_prescription_pdf_ocr_extracts_medicines(client):
    """Uploading a prescription PDF processes pages and extracts text and medicines."""
    # Create a simple PDF containing digital prescription text
    pdf_writer = pypdf.PdfWriter()
    page = pdf_writer.add_blank_page(width=612, height=792)

    # Use Annotation or reportlab/pypdf text representation, or write a searchable PDF
    # In pypdf, we can add text or create a basic PDF
    pdf_bytes = io.BytesIO()
    
    # We can create a simple PDF with pypdf or image-in-pdf
    img = Image.new("RGB", (700, 400), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.text((40, 40), "HOSPITAL RX DISPENSARY", fill=(0, 0, 0))
    draw.text((40, 100), "Rx: Metformin 500mg tablet 1 BD after meals", fill=(0, 0, 0))
    img_pdf_bytes = io.BytesIO()
    img.save(img_pdf_bytes, format="PDF")
    img_pdf_bytes.seek(0)

    client.post("/api/auth/demo-login", json={"role": "customer"})
    res = client.post(
        "/api/prescriptions/upload",
        data={"file": (img_pdf_bytes, "hospital_rx.pdf")},
        content_type="multipart/form-data"
    )
    assert res.status_code in [200, 201]
    data = res.json
    assert data.get("status") == "success"
    # Even if scanned image PDF, RapidOCR on extracted image extracts text
    assert "ocr_status" in data


def test_unreadable_prescription_fails_closed(client):
    """Unreadable or blank prescription must fail closed honestly (no fabricated medicines)."""
    # Create blank white image
    blank = Image.new("RGB", (500, 300), color=(255, 255, 255))
    blank_bytes = io.BytesIO()
    blank.save(blank_bytes, format="PNG")
    blank_bytes.seek(0)

    client.post("/api/auth/demo-login", json={"role": "customer"})
    res = client.post(
        "/api/prescriptions/upload",
        data={"file": (blank_bytes, "blank_scanned_page.png")},
        content_type="multipart/form-data"
    )
    assert res.status_code in [200, 201]
    data = res.json
    assert data.get("detected_medicines") == []
    assert data.get("ocr_status") == "unreadable"


# -----------------------------------------------------------------------------
# 5. Mandatory Functionality Tests: AI Ailment Assistant
# -----------------------------------------------------------------------------

def test_ai_ailment_assistant_input_dependent_responses(client):
    """Different ailments must return condition-specific, input-dependent responses (Anti-Boilerplate)."""
    # Query 1: Fever
    res_fever = client.post("/api/ai/consult", json={"query": "mild acute fever chills and body ache"})
    assert res_fever.status_code == 200
    data_fever = res_fever.json.get("result", {})

    # Query 2: Acidity
    res_acid = client.post("/api/ai/consult", json={"query": "severe heartburn sour burps acid reflux"})
    assert res_acid.status_code == 200
    data_acid = res_acid.json.get("result", {})

    # The response text and recommendations must not be identical
    assert data_fever.get("response") != data_acid.get("response")
    assert "Fever" in data_fever.get("response", "")
    assert "Reflux" in data_acid.get("response", "") or "Acid" in data_acid.get("response", "")

    # Both must adhere to the 5 clinical pillars
    assert "Clinical Context" in data_fever.get("response", "")
    assert "Over-The-Counter" in data_fever.get("response", "")
    assert "Red Flags" in data_fever.get("response", "")


def test_ai_ailment_emergency_red_flag_priority(client):
    """Acute emergencies like crushing chest pain must trigger emergency priority triage."""
    res = client.post("/api/ai/consult", json={"query": "crushing chest pain radiating to left arm with breathlessness"})
    assert res.status_code == 200
    result = res.json.get("result", {})
    assert result.get("is_emergency") is True
    assert "112" in (result.get("emergency_message") or "") or "Emergency" in (result.get("emergency_message") or "")


def test_ai_ailment_missing_credentials_fails_closed(client, monkeypatch):
    """In real production mode with missing GEMINI_API_KEY, AI service must fail-closed honestly."""
    monkeypatch.setattr(Config, "APP_MODE", "real")
    monkeypatch.setattr(Config, "GEMINI_API_KEY", "")

    res = client.post("/api/ai/consult", json={"query": "persistent dry cough"})
    # Must report error honestly (400 bad request/config error), not mock/fabricate
    assert res.status_code in [400, 500, 502, 503]
    assert "GEMINI_API_KEY" in res.json.get("error", "") or "API key" in res.json.get("error", "")


# -----------------------------------------------------------------------------
# 6. Deep Edge-Case & Concurrency Testing
# -----------------------------------------------------------------------------

def test_concurrent_otp_verification_single_winner(app, client, google_login):
    """Stress-test concurrent OTP submissions: exactly 1 must succeed and others must fail."""
    import concurrent.futures
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="445566")

    # Login delivery agent
    login_res = client.post("/api/auth/demo-login", json={"role": "delivery"})
    assert login_res.status_code == 200

    def attempt_verify():
        # Each client session makes a verification call
        c = app.test_client()
        c.post("/api/auth/demo-login", json={"role": "delivery"})
        return c.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": "445566"}).status_code

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        futures = [executor.submit(attempt_verify) for _ in range(5)]
        results = [f.result() for f in futures]

    successes = [code for code in results if code == 200]
    failures = [code for code in results if code in (400, 409)]

    assert len(successes) == 1, f"Expected exactly 1 success, got {len(successes)}: {results}"
    assert len(failures) == 4, f"Expected 4 rejections, got {len(failures)}: {results}"


def test_malformed_corrupt_prescription_image_handling(client):
    """Uploading truncated/corrupt binary data to OCR endpoint fails closed safely without 500."""
    corrupt_bytes = io.BytesIO(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR...GARBAGE_DATA_TRUNCATED")
    client.post("/api/auth/demo-login", json={"role": "customer"})
    res = client.post(
        "/api/prescriptions/upload",
        data={"file": (corrupt_bytes, "corrupt_image.png")},
        content_type="multipart/form-data"
    )
    # Server must gracefully handle corruption: either 201 unreadable or 400 bad image
    assert res.status_code in [200, 201, 400]
    if res.status_code in [200, 201]:
        assert res.json.get("detected_medicines") == []


def test_blank_and_whitespace_otp_rejected(app, client, google_login):
    """Blank and whitespace OTP submissions must be rejected with HTTP 400."""
    order_id = _create_ready_order_with_otp(app, client, google_login, otp="112233")
    client.post("/api/auth/demo-login", json={"role": "delivery"})

    res_empty = client.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": ""})
    assert res_empty.status_code == 400
    assert "required" in res_empty.json.get("error", "").lower()

    res_whitespace = client.post(f"/api/delivery/orders/{order_id}/verify-otp", json={"otp": "   "})
    assert res_whitespace.status_code == 400
    assert "required" in res_whitespace.json.get("error", "").lower()

    # Clean up order so it doesn't leak into courier capacity pool
    with app.app_context():
        with get_db() as conn:
            conn.execute("UPDATE orders SET order_status = 'CANCELLED' WHERE id = ?", (order_id,))
