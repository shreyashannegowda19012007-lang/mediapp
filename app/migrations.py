"""
Schema Migration Tracker for MediApp.
Tracks schema versions and applies incremental database modifications safely.
"""
from app.database import get_connection, init_db

CURRENT_SCHEMA_VERSION = 3

MIGRATIONS = {
    1: "Initial schema creation with core tables, foreign keys, and indexes",
    2: "Add delivery_earnings, delivery_rejections, platform_settings, realtime_events, single-admin invariant, and financial payout ledger",
    3: "Add payment_method tracking on orders and payments for MediApp Pay gateway",
}


def _apply_v2(cur):
    cur.execute("""
        CREATE TABLE IF NOT EXISTS financial_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)
    cur.execute(
        "INSERT OR IGNORE INTO financial_settings (key, value) VALUES ('commission_rate_pct', '12.0')"
    )
    cur.execute(
        "INSERT OR IGNORE INTO financial_settings (key, value) VALUES ('delivery_payout_per_order', '30.0')"
    )
    cur.execute("""
        CREATE TABLE IF NOT EXISTS payout_transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            payout_reference TEXT UNIQUE NOT NULL,
            recipient_type TEXT NOT NULL CHECK(recipient_type IN ('pharmacy', 'delivery')),
            recipient_id INTEGER NOT NULL,
            amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'paid', 'failed', 'reversed')),
            approved_by INTEGER REFERENCES users(id),
            paid_by INTEGER REFERENCES users(id),
            notes TEXT,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            paid_at TIMESTAMP
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS pharmacy_earnings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id TEXT UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            pharmacy_id INTEGER NOT NULL REFERENCES pharmacies(id),
            gross_sales_paise INTEGER NOT NULL CHECK(gross_sales_paise >= 0),
            commission_rate_bps INTEGER NOT NULL CHECK(commission_rate_bps >= 0),
            platform_commission_paise INTEGER NOT NULL CHECK(platform_commission_paise >= 0),
            net_earnings_paise INTEGER NOT NULL CHECK(net_earnings_paise >= 0),
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'paid', 'failed', 'reversed')),
            payout_id INTEGER REFERENCES payout_transactions(id),
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS delivery_earnings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id TEXT UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            delivery_person_id INTEGER NOT NULL REFERENCES users(id),
            amount REAL NOT NULL DEFAULT 0 CHECK(amount >= 0),
            payout_status TEXT NOT NULL DEFAULT 'pending' CHECK(payout_status IN ('pending', 'paid')),
            earned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            payout_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK(payout_amount_paise >= 0),
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'paid', 'failed', 'reversed')),
            payout_id INTEGER REFERENCES payout_transactions(id),
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            paid_at TIMESTAMP
        )
    """)
    cur.execute("PRAGMA table_info(delivery_earnings)")
    de_cols = {row[1] for row in cur.fetchall()}
    for col_name, col_def in (
        ("amount", "REAL NOT NULL DEFAULT 0"),
        ("payout_status", "TEXT NOT NULL DEFAULT 'pending'"),
        ("earned_at", "TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP"),
        ("payout_amount_paise", "INTEGER NOT NULL DEFAULT 0"),
        ("status", "TEXT NOT NULL DEFAULT 'pending'"),
        ("payout_id", "INTEGER"),
        ("created_at", "TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP"),
        ("updated_at", "TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP"),
        ("paid_at", "TIMESTAMP"),
    ):
        if col_name not in de_cols:
            cur.execute(f"ALTER TABLE delivery_earnings ADD COLUMN {col_name} {col_def}")
    cur.execute("""
        CREATE TABLE IF NOT EXISTS financial_ledger_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_type TEXT NOT NULL CHECK(entry_type IN (
                'CUSTOMER_PAYMENT', 'PAYMENT_REFUND', 'PHARMACY_EARNING',
                'PHARMACY_REVERSAL', 'DELIVERY_EARNING', 'DELIVERY_REVERSAL',
                'PAYOUT_DISBURSEMENT'
            )),
            order_id TEXT REFERENCES orders(id),
            payout_id INTEGER REFERENCES payout_transactions(id),
            entity_type TEXT NOT NULL,
            entity_id INTEGER NOT NULL,
            amount_paise INTEGER NOT NULL,
            description TEXT NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)


def _apply_v3(cur):
    order_cols = {row[1] for row in cur.execute("PRAGMA table_info(orders)").fetchall()}
    if "payment_method" not in order_cols:
        cur.execute("ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'COD'")
    pay_cols = {row[1] for row in cur.execute("PRAGMA table_info(payments)").fetchall()}
    if "payment_method" not in pay_cols:
        cur.execute("ALTER TABLE payments ADD COLUMN payment_method TEXT DEFAULT 'UPI'")


def apply_migrations(db_path: str = None):
    """Checks schema_migrations and applies any outstanding migrations."""
    init_db(db_path)
    conn = get_connection(db_path)
    cur = conn.cursor()

    cur.execute("SELECT version FROM schema_migrations")
    applied_versions = {row[0] for row in cur.fetchall()}

    for version, desc in sorted(MIGRATIONS.items()):
        if version not in applied_versions:
            if version == 2:
                # Enforce single admin account invariant on existing databases
                cur.execute("SELECT id, email FROM users WHERE role = 'admin' ORDER BY CASE WHEN email = 'admin@mediapp.local' THEN 0 ELSE 1 END, id ASC")
                admins = cur.fetchall()
                if len(admins) > 1:
                    for extra_id, _ in admins[1:]:
                        cur.execute("DELETE FROM users WHERE id = ?", (extra_id,))
                cur.execute(
                    "INSERT OR IGNORE INTO platform_settings (key, value) VALUES ('delivery_payout_rate', '75.0')"
                )
                cur.execute(
                    "INSERT OR IGNORE INTO platform_settings (key, value) VALUES ('platform_fee_rate', '0.05')"
                )
                _apply_v2(cur)
            elif version == 3:
                _apply_v3(cur)
            cur.execute(
                "INSERT INTO schema_migrations (version, description) VALUES (?, ?)",
                (version, desc)
            )
            print(f"Applied migration {version}: {desc}")

    # Ensure financial tables and columns exist even if migration marker was already present
    _apply_v2(cur)
    _apply_v3(cur)

    conn.commit()
    conn.close()


if __name__ == "__main__":
    apply_migrations()
