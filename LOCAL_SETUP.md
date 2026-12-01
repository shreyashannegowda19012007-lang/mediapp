# MediApp — Windows Localhost Setup Guide

Run the full MediApp stack (Flask REST API + Next.js Frontend + SQLite Database) locally on Windows.

---

## 1. Prerequisites

- **Python 3.12+** (existing virtual environment at `.\.venv`)
- **Node.js 20+** and `npm`
- **Optional — Tesseract OCR (for Tier-3 fallback)**:
  - RapidOCR (ONNX) and the custom CRNN ONNX handwriting model run out of the box in `.venv`.
  - If you also want `tesseract --version` and `tesseract --list-langs` on Windows:
    1. Install via winget:
       ```powershell
       winget install UB-Mannheim.TesseractOCR
       ```
    2. Add `C:\Program Files\Tesseract-OCR` to your Windows `PATH` (or set `TESSERACT_CMD=C:\Program Files\Tesseract-OCR\tesseract.exe` in `.env`).
    3. Verify in a new terminal:
       ```powershell
       tesseract --version
       tesseract --list-langs
       ```

---

## 2. Environment Variables (`.env`)

Your backend environment file is at `d:\MediApp\.env` (gitignored, never committed).

Required / configurable keys:
- `APP_ENV=development`
- `APP_MODE=demo` (enables **DEMO PAYMENT MODE** and simulated partner payouts without real financial charges)
- `PORT=5000`
- `HOST=0.0.0.0`
- `SECRET_KEY=...`
- `DATABASE_PATH=mediapp.db`
- `GEMINI_API_KEY=<paste your real Google AI Studio Gemini API key here>`
- `GEMINI_MODEL=gemini-3.5-flash-lite`
- `DELIVERY_PAYOUT_PER_ORDER=30`
- `PLATFORM_COMMISSION_PCT=12.0`
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` (optional in demo mode)

---

## 3. Database Migrations

Apply safe incremental migrations (preserves all existing records):

```powershell
.\.venv\Scripts\python.exe -m app.migrations
```

---

## 4. Start the Backend (Flask API on Port 5000)

```powershell
.\.venv\Scripts\python.exe run.py
```

Health check: [http://127.0.0.1:5000/api/health](http://127.0.0.1:5000/api/health)

---

## 5. Start the Frontend (Next.js on Port 3000)

In a second terminal:

```powershell
cd frontend
npm run build
npx next start
```

(Or `npm run dev` for hot-reload development.)

---

## 6. Localhost URL

Open in your browser:

- **MediApp Web App**: [http://localhost:3000](http://localhost:3000)

---

## 7. Running Verification Tests

```powershell
$env:PYTHONPATH="."
.\.venv\Scripts\python.exe -m pytest tests/test_mediapp_pay_gateway.py tests/test_api_payments.py tests/test_gowda_full_workflows.py tests/test_auth_rbac.py tests/test_api_orders.py tests/test_cart_and_auth_persistence.py tests/test_ddi.py tests/test_pricing.py tests/test_state_machine.py -v
```

---

## 8. MediApp Pay — Simulated Payment Gateway

MediApp uses **MediApp Pay** as its built-in simulated payment gateway. Only the payment authorization step is simulated (**SIMULATED PAYMENT — NO REAL MONEY WILL BE CHARGED.**); all order creation, inventory updates, pharmacy fulfillment, delivery tracking, financial ledgers, and partner payouts run against the real SQLite database.

### Supported Payment Methods & Test Triggers

| Method | Success Test Flow | Failure / Decline Test Trigger |
| :--- | :--- | :--- |
| **UPI** | Select Google Pay, PhonePe, Paytm, or BHIM and enter a valid VPA (e.g. `patient@okicici`) | Enter `fail@upi`, `decline@ybl`, or `insufficient@okaxis` |
| **Card (Test Presets)** | Select a Visa / Mastercard / RuPay test preset (`1111`, `4444`, `8888`) | Select the **Test Decline Card (`0002`)** preset |
| **Net Banking** | Select an Indian bank (`HDFC`, `ICICI`, `SBI`, `AXIS`, `KOTAK`) and click **Authorize** | Select **Simulated Decline Bank (`TEST_FAIL`)** or click **Decline** |
| **Cash on Delivery (COD)** | Completes order placement immediately as `unpaid` (collected at doorstep) | N/A |

- **Security Guard**: Raw card numbers and CVVs are never collected, sent, or stored; the backend rejects any payload containing `card_number`, `cvv`, or client-spoofed `payment_status`.
- **Pharmacy Gate**: Prepaid orders (`UPI`, `CARD`, `NET_BANKING`) remain hidden from pharmacies until payment succeeds.
- **Receipts & Admin Ledger**: Customers can view payment history and print simulated receipts in **My Orders & Payments**; Admins can inspect all simulated transactions and method breakdowns in **Admin -> Financial & Payouts**.
