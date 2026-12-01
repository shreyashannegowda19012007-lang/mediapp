"""
Schema Migration Tracker for MediApp.
Tracks schema versions and applies incremental database modifications safely.
"""
from app.database import get_connection, init_db

CURRENT_SCHEMA_VERSION = 2

MIGRATIONS = {
    1: "Initial schema creation with core tables, foreign keys, and indexes",
    2: "Add delivery_earnings, delivery_rejections, platform_settings, realtime_events, and single-admin invariant"
}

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
                    keep_id = admins[0][0]
                    for extra_id, _ in admins[1:]:
                        cur.execute("DELETE FROM users WHERE id = ?", (extra_id,))
                cur.execute(
                    "INSERT OR IGNORE INTO platform_settings (key, value) VALUES ('delivery_payout_rate', '75.0')"
                )
                cur.execute(
                    "INSERT OR IGNORE INTO platform_settings (key, value) VALUES ('platform_fee_rate', '0.05')"
                )
            cur.execute(
                "INSERT INTO schema_migrations (version, description) VALUES (?, ?)",
                (version, desc)
            )
            print(f"Applied migration {version}: {desc}")
            
    conn.commit()
    conn.close()

if __name__ == "__main__":
    apply_migrations()
