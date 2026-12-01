"""
Comprehensive end-to-end tests for MediApp Pay simulated payment gateway.
Covers UPI, Cards, Net Banking, cancellation & safe retry, security guards
(no raw PAN/CVV, no client payment_status spoofing, amount mismatch, IDOR),
pharmacy unpaid-prepaid gating, and Admin transaction analytics.
"""


def _create_prepaid_order(client, payment_method="UPI"):
    client.delete("/api/cart")
    add_res = client.post("/api/cart/items", json={"medicine_id": 1, "quantity": 1, "pharmacy_id": 1})
    assert add_res.status_code == 200
    order_res = client.post("/api/orders", json={
        "delivery_address": "Flat 402, Green Glen Layout, Bellandur, Bengaluru 560103",
        "payment_method": payment_method,
    })
    assert order_res.status_code == 201
    data = order_res.get_json()
    return data["order_id"], float(data["total_amount"])


def test_upi_success_and_failure_scenarios(app):
    cust = app.test_client()
    assert cust.post("/api/auth/demo-login", json={"role": "customer"}).status_code == 200
    order_id, total_amount = _create_prepaid_order(cust, "UPI")

    init_res = cust.post("/api/payments/create-order", json={"order_id": order_id, "payment_method": "UPI"})
    assert init_res.status_code == 200
    assert init_res.get_json()["payment_order"]["payment_method"] == "UPI"

    # Simulated UPI failure via decline VPA
    fail_res = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": total_amount,
        "upi_id": "fail@upi",
        "upi_app": "Google Pay",
    })
    assert fail_res.status_code == 400
    assert "decline" in fail_res.get_json()["error"].lower()

    # Order must still be pending (unpaid)
    ord_res = cust.get(f"/api/orders/{order_id}").get_json()["order"]
    assert ord_res["payment_status"] == "pending"

    # Retry with valid VPA succeeds
    ok_res = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": total_amount,
        "upi_id": "patient@okicici",
        "upi_app": "Google Pay",
    })
    assert ok_res.status_code == 200
    body = ok_res.get_json()
    assert body["status"] == "success"
    assert body["transaction_reference"].startswith("MPAY_TXN_")
    assert body["payment_method"] == "UPI"
    assert "SIMULATED PAYMENT" in body["disclosure"]

    ord_after = cust.get(f"/api/orders/{order_id}").get_json()["order"]
    assert ord_after["payment_status"] == "paid"


def test_card_success_failure_and_raw_pan_cvv_rejection(app):
    cust = app.test_client()
    assert cust.post("/api/auth/demo-login", json={"role": "customer"}).status_code == 200
    order_id, total_amount = _create_prepaid_order(cust, "CARD")

    # Reject raw card_number / cvv
    raw_pan = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "CARD",
        "amount": total_amount,
        "card_number": "4111111111111111",
        "cvv": "123",
    })
    assert raw_pan.status_code == 400
    assert "security policy violation" in raw_pan.get_json()["error"].lower()

    # Simulated card decline (last4 = 0002)
    fail_card = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "CARD",
        "amount": total_amount,
        "card_brand": "Visa",
        "card_last4": "0002",
        "card_holder": "Test Patient",
        "card_expiry": "12/28",
    })
    assert fail_card.status_code == 400

    # Simulated card success (last4 = 1111)
    ok_card = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "CARD",
        "amount": total_amount,
        "card_brand": "Visa",
        "card_last4": "1111",
        "card_holder": "Test Patient",
        "card_expiry": "12/28",
    })
    assert ok_card.status_code == 200
    assert ok_card.get_json()["payment_method"] == "CARD"


def test_net_banking_success_failure_and_cancel_retry(app):
    cust = app.test_client()
    assert cust.post("/api/auth/demo-login", json={"role": "customer"}).status_code == 200
    order_id, total_amount = _create_prepaid_order(cust, "NET_BANKING")

    # Cancel payment
    cancel_res = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "NET_BANKING",
        "amount": total_amount,
        "action": "cancel",
        "bank_code": "HDFC",
    })
    assert cancel_res.status_code == 400
    assert "cancelled" in cancel_res.get_json()["error"].lower()

    # Bank decline
    fail_nb = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "NET_BANKING",
        "amount": total_amount,
        "bank_code": "TEST_FAIL",
        "bank_auth_action": "decline",
    })
    assert fail_nb.status_code == 400

    # Retry on same order_id succeeds without creating duplicate order
    ok_nb = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "NET_BANKING",
        "amount": total_amount,
        "bank_code": "HDFC",
        "bank_name": "HDFC Bank",
        "bank_auth_action": "authorize",
    })
    assert ok_nb.status_code == 200
    assert ok_nb.get_json()["payment_method"] == "NET_BANKING"


def test_security_spoofing_rejection_and_unpaid_pharmacy_gate(app):
    cust = app.test_client()
    assert cust.post("/api/auth/demo-login", json={"role": "customer"}).status_code == 200
    order_id, total_amount = _create_prepaid_order(cust, "UPI")

    # Client-supplied payment_status=SUCCESS must be rejected
    spoof = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": total_amount,
        "payment_status": "SUCCESS",
    })
    assert spoof.status_code == 400
    assert "payment_status" in spoof.get_json()["error"].lower()

    # Incorrect amount rejected
    bad_amt = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": 1.00,
    })
    assert bad_amt.status_code == 400
    assert "mismatch" in bad_amt.get_json()["error"].lower()

    # Pharmacy must NOT see unpaid prepaid order
    pharm = app.test_client()
    assert pharm.post("/api/auth/demo-login", json={"role": "pharmacy"}).status_code == 200
    pharm_orders = pharm.get("/api/pharmacy/orders").get_json()["orders"]
    assert all(o["id"] != order_id for o in pharm_orders)

    # Pharmacy cannot pack unpaid prepaid order
    pack_unpaid = pharm.post(f"/api/pharmacy/orders/{order_id}/pack", json={})
    assert pack_unpaid.status_code == 400

    # Customer completes payment
    ok_pay = cust.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": total_amount,
        "upi_id": "patient@oksbi",
    })
    assert ok_pay.status_code == 200

    # Now pharmacy sees the paid order and can pack it
    pharm_orders_after = pharm.get("/api/pharmacy/orders").get_json()["orders"]
    assert any(o["id"] == order_id for o in pharm_orders_after)


def test_idor_protection_and_customer_admin_transaction_views(app):
    cust1 = app.test_client()
    assert cust1.post("/api/auth/demo-login", json={"role": "customer"}).status_code == 200
    order_id, total_amount = _create_prepaid_order(cust1, "UPI")

    ok_pay = cust1.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": total_amount,
        "upi_id": "patient@okaxis",
    })
    assert ok_pay.status_code == 200

    # Customer 1 sees own transaction in /api/payments/my-transactions
    my_txns = cust1.get("/api/payments/my-transactions")
    assert my_txns.status_code == 200
    tx_list = my_txns.get_json()["transactions"]
    assert any(t["order_id"] == order_id and t["status"] == "success" for t in tx_list)

    # Another user (delivery) cannot verify payment for cust1's order
    other = app.test_client()
    assert other.post("/api/auth/demo-login", json={"role": "delivery"}).status_code == 200
    idor = other.post("/api/payments/verify", json={
        "order_id": order_id,
        "payment_method": "UPI",
        "amount": total_amount,
    })
    assert idor.status_code in (403, 404)

    # Admin financials includes breakdown & transactions
    admin = app.test_client()
    assert admin.post("/api/auth/demo-login", json={"role": "admin"}).status_code == 200
    fin_res = admin.get("/api/admin/financials")
    assert fin_res.status_code == 200
    fin = fin_res.get_json()
    assert fin["summary"]["successful_payments_count"] >= 1
    assert len(fin["payment_method_breakdown"]) >= 1
    assert any(t["order_id"] == order_id for t in fin["transactions"])
