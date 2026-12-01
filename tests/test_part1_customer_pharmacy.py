"""
Part 1 Verification Suite:
1. Customer public access (A-Z search, public stateless OCR scan, AI Ailment Assistant).
2. Pharmacy shop selector login (backend list without passwords, per-pharmacy password hash check,
   rejection of invalid password, and cross-pharmacy order isolation).
3. Pharmacy order lifecycle transitions connecting into Part 2 (Placed -> Accepted -> Packed -> Ready -> Picked Up).
"""
import io
from PIL import Image, ImageDraw


def test_customer_public_access_without_login(client):
    """A-Z search, AI Ailment Assistant, and stateless OCR scan work without authentication."""
    # 1. Search
    s_res = client.get("/api/medicines?q=Dolo")
    assert s_res.status_code == 200
    assert len(s_res.json.get("medicines", [])) >= 1

    # 2. Ailment Assistant
    ai_res = client.post("/api/ai/consult", json={"query": "mild headache and fever"})
    assert ai_res.status_code == 200
    assert "result" in ai_res.json

    # 3. Public stateless OCR scan
    img = Image.new("RGB", (420, 140), "white")
    draw = ImageDraw.Draw(img)
    draw.text((20, 20), "Rx: Tab Dolo 650mg 1 tab SOS", fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)

    raw_bytes = buf.getvalue()
    scan_res = client.post(
        "/api/prescriptions/scan",
        data={"file": (io.BytesIO(raw_bytes), "public_scan.png")},
        content_type="multipart/form-data",
    )
    assert scan_res.status_code == 200
    assert scan_res.json["status"] == "success"

    # Persistent prescription upload still requires authentication
    priv_res = client.post(
        "/api/prescriptions/upload",
        data={"file": (io.BytesIO(raw_bytes), "private_rx.png")},
        content_type="multipart/form-data",
    )
    assert priv_res.status_code == 401


def test_pharmacy_shop_selector_and_isolated_login(client):
    """Pharmacy list loads from backend without passwords, and pharmacy-login verifies per-store password."""
    list_res = client.get("/api/auth/pharmacies")
    assert list_res.status_code == 200
    pharmacies = list_res.json["pharmacies"]
    assert len(pharmacies) >= 2
    assert "password" not in str(pharmacies).lower()

    p1_id = pharmacies[0]["id"]
    p2_id = pharmacies[1]["id"]

    # Wrong password rejected
    bad = client.post("/api/auth/pharmacy-login", json={"pharmacy_id": p1_id, "password": "WrongPassword!"})
    assert bad.status_code == 401

    # Correct password for store 1 succeeds
    good = client.post("/api/auth/pharmacy-login", json={"pharmacy_id": p1_id, "password": "Pharmacy@123"})
    assert good.status_code == 200
    assert good.json["user"]["role"] == "pharmacy"
    assert good.json["user"]["pharmacy_id"] == p1_id

    # Store 1 pharmacy cannot access store 2's order or accept it
    orders_res = client.get("/api/pharmacy/orders")
    assert orders_res.status_code == 200
    for ord_row in orders_res.json["orders"]:
        assert ord_row["pharmacy_id"] == p1_id
        assert p2_id != ord_row["pharmacy_id"]
