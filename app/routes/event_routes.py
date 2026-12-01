"""
Real-Time Cross-Portal Synchronization Routes (SSE + Conditional Polling Fallback).
"""
import json
import queue
import time
from flask import Blueprint, Response, request, jsonify, session, stream_with_context
from app.services.auth_service import login_required, get_user_from_request
from app.services.realtime_service import RealtimeService
from app.database import query_db

event_bp = Blueprint("events", __name__, url_prefix="/api/events")


def _resolve_event_context():
    user = get_user_from_request()
    if not user:
        return None, None, None
    role = session.get("role") or user["role"]
    pharmacy_id = session.get("pharmacy_id")
    if role == "pharmacy" and not pharmacy_id:
        staff = query_db("SELECT pharmacy_id FROM pharmacy_staff WHERE user_id = ?", (user["id"],), one=True)
        pharmacy_id = staff["pharmacy_id"] if staff else None
    return user["id"], role, pharmacy_id


@event_bp.route("/poll", methods=["GET"])
@login_required
def poll_events():
    """Conditional polling endpoint for recovering missed events and fallback sync."""
    user_id, role, pharmacy_id = _resolve_event_context()
    try:
        since = int(request.args.get("since", "0"))
    except ValueError:
        since = 0

    events, latest_id = RealtimeService.get_events_since(
        since_id=since,
        role=role,
        user_id=user_id,
        pharmacy_id=pharmacy_id,
    )
    return jsonify({
        "status": "success",
        "events": events,
        "latest_id": latest_id,
    })


@event_bp.route("/stream", methods=["GET"])
def stream_events():
    """Server-Sent Events (SSE) stream for live cross-portal synchronization."""
    user_id, role, pharmacy_id = _resolve_event_context()
    if not user_id:
        return jsonify({"error": "Authentication required."}), 401

    raw_since = request.headers.get("Last-Event-ID") or request.args.get("since", "0")
    try:
        since = int(raw_since)
    except ValueError:
        since = 0

    # Subscribe before fetching backlog to avoid race gaps
    q, sub = RealtimeService.subscribe(role=role, user_id=user_id, pharmacy_id=pharmacy_id)

    def generate():
        nonlocal since
        try:
            # 1. Catch up on missed events since `since`
            missed, latest_id = RealtimeService.get_events_since(
                since_id=since,
                role=role,
                user_id=user_id,
                pharmacy_id=pharmacy_id,
            )
            for ev in missed:
                since = max(since, ev["id"])
                yield f"id: {ev['id']}\nevent: {ev['event_type']}\ndata: {json.dumps(ev)}\n\n"

            yield f"event: connected\ndata: {json.dumps({'latest_id': max(since, latest_id)})}\n\n"

            # 2. Stream live events with bounded 25s lifetime per connection (EventSource auto-reconnects)
            deadline = time.time() + 25.0
            while time.time() < deadline:
                try:
                    ev = q.get(timeout=5.0)
                    if ev["id"] > since:
                        since = ev["id"]
                        yield f"id: {ev['id']}\nevent: {ev['event_type']}\ndata: {json.dumps(ev)}\n\n"
                except queue.Empty:
                    yield ": keepalive\n\n"
        finally:
            RealtimeService.unsubscribe(sub)

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
