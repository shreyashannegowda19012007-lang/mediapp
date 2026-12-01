"""
Lightweight Real-Time Cross-Portal Synchronization Service for MediApp.
Provides a persistent event log (`realtime_events`) and in-process SSE pub/sub queues
with role-scoped filtering and bounded reconnection recovery.
"""
import json
import queue
import threading
from datetime import datetime, timezone
from typing import Any
from app.database import get_db, query_db


class RealtimeService:
    _lock = threading.Lock()
    _subscribers: list[dict[str, Any]] = []

    @classmethod
    def subscribe(cls, role: str, user_id: int, pharmacy_id: int | None = None) -> tuple[queue.Queue, dict[str, Any]]:
        q: queue.Queue = queue.Queue(maxsize=200)
        sub = {
            "queue": q,
            "role": role,
            "user_id": user_id,
            "pharmacy_id": pharmacy_id,
        }
        with cls._lock:
            cls._subscribers.append(sub)
        return q, sub

    @classmethod
    def unsubscribe(cls, sub: dict[str, Any]):
        with cls._lock:
            if sub in cls._subscribers:
                cls._subscribers.remove(sub)

    @staticmethod
    def is_visible_to(event: dict[str, Any], role: str, user_id: int | None, pharmacy_id: int | None) -> bool:
        if role == "admin":
            return True
        etype = event.get("event_type", "")
        if role == "customer":
            return event.get("customer_id") == user_id or etype == "inventory.updated"
        if role == "pharmacy":
            return event.get("pharmacy_id") == pharmacy_id
        if role == "delivery":
            if etype in ("order.ready_for_pickup", "order.cancelled", "order.rejected") and event.get("delivery_person_id") in (None, user_id):
                return True
            return event.get("delivery_person_id") == user_id
        return False

    @classmethod
    def emit_event(
        cls,
        event_type: str,
        order_id: str | None = None,
        pharmacy_id: int | None = None,
        customer_id: int | None = None,
        delivery_person_id: int | None = None,
        payload: dict[str, Any] | None = None,
        conn=None,
    ) -> dict[str, Any]:
        """Persists a real-time event and fans it out to authorized SSE subscribers."""
        payload_data = payload or {}
        payload_json = json.dumps(payload_data)
        created_at = datetime.now(timezone.utc).isoformat()

        db_conn = conn or get_db()
        cur = db_conn.cursor()
        cur.execute(
            """
            INSERT INTO realtime_events (event_type, order_id, pharmacy_id, customer_id, delivery_person_id, payload_json)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (event_type, order_id, pharmacy_id, customer_id, delivery_person_id, payload_json),
        )
        event_id = cur.lastrowid
        if conn is None:
            db_conn.commit()

        event = {
            "id": event_id,
            "event_type": event_type,
            "order_id": order_id,
            "pharmacy_id": pharmacy_id,
            "customer_id": customer_id,
            "delivery_person_id": delivery_person_id,
            "payload": payload_data,
            "created_at": created_at,
        }

        with cls._lock:
            subs = list(cls._subscribers)

        for sub in subs:
            if cls.is_visible_to(event, sub["role"], sub["user_id"], sub["pharmacy_id"]):
                try:
                    sub["queue"].put_nowait(event)
                except queue.Full:
                    pass

        return event

    @classmethod
    def get_events_since(
        cls,
        since_id: int,
        role: str,
        user_id: int | None,
        pharmacy_id: int | None = None,
        limit: int = 50,
    ) -> tuple[list[dict[str, Any]], int]:
        rows = query_db(
            """
            SELECT id, event_type, order_id, pharmacy_id, customer_id, delivery_person_id, payload_json, created_at
            FROM realtime_events
            WHERE id > ?
            ORDER BY id ASC
            LIMIT ?
            """,
            (since_id, limit),
        )
        latest_row = query_db("SELECT COALESCE(MAX(id), 0) as max_id FROM realtime_events", one=True)
        latest_id = int(latest_row["max_id"]) if latest_row else since_id

        visible = []
        for r in rows:
            try:
                payload = json.loads(r["payload_json"]) if r["payload_json"] else {}
            except Exception:
                payload = {}
            ev = {
                "id": r["id"],
                "event_type": r["event_type"],
                "order_id": r["order_id"],
                "pharmacy_id": r["pharmacy_id"],
                "customer_id": r["customer_id"],
                "delivery_person_id": r["delivery_person_id"],
                "payload": payload,
                "created_at": r["created_at"],
            }
            if cls.is_visible_to(ev, role, user_id, pharmacy_id):
                visible.append(ev)
        return visible, latest_id
