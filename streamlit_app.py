"""
MediApp — Licensed Clinical Pharmacy & Cold-Chain Logistics Hub
Complete Streamlit Parity Mirror of the Local Next.js + Flask Reference Application.
Connects directly to the authoritative Flask app (app/__init__.py) and SQLite database
with full RBAC, Google OAuth (Customer), Credential Auth (Pharmacy, Delivery, Admin),
Real-Time Event Polling, OCR Prescription Scanning, AI Ailment Specialist, and 4 Portals.
"""
from __future__ import annotations

import html
import io
import os
import urllib.parse
from typing import Any

import requests
import streamlit as st
from dotenv import load_dotenv

load_dotenv()

st.set_page_config(
    page_title="MediApp Clinical Network",
    page_icon="M",
    layout="wide",
    initial_sidebar_state="collapsed",
)

# ---------------------------------------------------------------------------
# 1. Authoritative Backend Initialization (Single Source of Truth)
# ---------------------------------------------------------------------------
@st.cache_resource
def get_flask_app():
    from app import create_app
    from app.migrations import apply_migrations
    from app.seed import seed_database

    apply_migrations()
    seed_database()
    return create_app()


def _detect_streamlit_origin() -> str:
    explicit = os.getenv("STREAMLIT_GOOGLE_REDIRECT_URI", "").strip()
    if explicit:
        parsed = urllib.parse.urlparse(explicit)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
    try:
        headers = st.context.headers
        host = headers.get("Host") or headers.get("X-Forwarded-Host") or ""
        proto = headers.get("X-Forwarded-Proto") or ("https" if "streamlit.app" in host else "http")
        if host:
            return f"{proto}://{host}"
    except Exception:
        pass
    return "http://localhost:8501"


def api_call(
    method: str,
    path: str,
    json_data: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
    files: dict[str, Any] | None = None,
    data: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any]]:
    """Executes a request against the authoritative Flask backend using the session Bearer token."""
    flask_app = get_flask_app()
    headers: dict[str, str] = {}
    token = st.session_state.get("auth_token")
    if token:
        headers["Authorization"] = f"Bearer {token}"

    with flask_app.test_client() as client:
        kwargs: dict[str, Any] = {"headers": headers}
        if params:
            kwargs["query_string"] = params
        if files:
            form_data = dict(data or {})
            for key, (fname, fbytes, fmime) in files.items():
                form_data[key] = (io.BytesIO(fbytes), fname, fmime)
            kwargs["data"] = form_data
            kwargs["content_type"] = "multipart/form-data"
        elif json_data is not None:
            kwargs["json"] = json_data
        elif data is not None:
            kwargs["data"] = data

        resp = getattr(client, method.lower())(path, **kwargs)
        try:
            payload = resp.get_json(silent=True) or {}
        except Exception:
            payload = {}
        return resp.status_code, payload


def init_session_state():
    defaults: dict[str, Any] = {
        "portal": "landing",
        "auth_token": None,
        "user": None,
        "auth_notice": None,
        "live_notice": None,
        "last_event_id": 0,
        "cart_open": False,
        "pending_cart_action": None,
        "customer_tab": "A-Z Brand Search",
        "cust_search_q": "",
        "cust_category": "All",
        "scan_result": None,
        "ailment_result": None,
        "selected_order_detail_id": None,
        "pharmacy_view": "Orders",
        "pharmacy_order_subtab": "New Orders",
        "delivery_tab": "Available Orders",
        "admin_tab": "Analytics Dashboard",
        "admin_timeframe": "all",
        "admin_selected_order_id": None,
        "admin_show_add_pharmacy": False,
        "admin_reset_pharmacy_target": None,
        "admin_show_add_delivery": False,
        "admin_reset_delivery_target": None,
    }
    for k, v in defaults.items():
        if k not in st.session_state:
            st.session_state[k] = v


init_session_state()


def restore_session_from_token():
    if st.session_state.get("auth_token") and not st.session_state.get("user"):
        code, payload = api_call("get", "/api/auth/session")
        if code == 200 and payload.get("authenticated") and payload.get("user"):
            st.session_state["user"] = payload["user"]
        else:
            st.session_state["auth_token"] = None
            st.session_state["user"] = None


def handle_query_params():
    qp = st.query_params
    portal_qp = qp.get("portal")
    if portal_qp in ("landing", "customer", "pharmacy", "delivery", "admin"):
        st.session_state["portal"] = portal_qp

    if "auth_error" in qp:
        st.session_state["auth_notice"] = str(qp.get("auth_error"))
        qp.clear()
        return

    if "token" in qp and qp.get("login_success") == "1":
        st.session_state["auth_token"] = str(qp.get("token"))
        role = str(qp.get("role") or "customer")
        if role in ("customer", "pharmacy", "delivery", "admin"):
            st.session_state["portal"] = role
        restore_session_from_token()
        pending = st.session_state.get("pending_cart_action")
        if pending and st.session_state.get("user"):
            api_call("post", "/api/cart/items", json_data={"medicine_id": pending["medicine_id"], "quantity": 1})
            st.session_state["live_notice"] = f"Added {pending.get('name', 'medicine')} to your cart."
            st.session_state["pending_cart_action"] = None
        qp.clear()
        return

    # Direct Google OAuth callback when redirect_uri points to Streamlit root
    if "code" in qp and "state" in qp:
        code_val = str(qp.get("code"))
        state_val = str(qp.get("state"))
        flask_app = get_flask_app()
        with flask_app.test_client() as client:
            resp = client.get(f"/api/auth/google/callback?code={urllib.parse.quote(code_val)}&state={urllib.parse.quote(state_val)}")
            loc = resp.headers.get("Location", "")
        qp.clear()
        if "token=" in loc:
            parsed = urllib.parse.parse_qs(urllib.parse.urlparse(loc).query)
            st.session_state["auth_token"] = parsed.get("token", [None])[0]
            role = parsed.get("role", ["customer"])[0]
            if role in ("customer", "pharmacy", "delivery", "admin"):
                st.session_state["portal"] = role
            restore_session_from_token()
        elif "auth_error=" in loc:
            parsed = urllib.parse.parse_qs(urllib.parse.urlparse(loc).query)
            st.session_state["auth_notice"] = parsed.get("auth_error", ["Google login failed"])[0]
        st.rerun()


restore_session_from_token()
handle_query_params()


def sign_out():
    api_call("post", "/api/auth/logout")
    st.session_state["auth_token"] = None
    st.session_state["user"] = None
    st.session_state["live_notice"] = None
    st.session_state["last_event_id"] = 0
    st.rerun()


def start_customer_google_login():
    origin = _detect_streamlit_origin()
    code, payload = api_call("get", "/api/auth/google/url", params={"origin": origin, "role": "customer"})
    if code == 200 and payload.get("url"):
        url = str(payload["url"])
        # If demo-callback URL is returned by backend in DEMO mode, execute it directly in-process
        if "/api/auth/google/demo-callback" in url:
            parsed = urllib.parse.urlparse(url)
            flask_app = get_flask_app()
            with flask_app.test_client() as client:
                cb = client.get(f"{parsed.path}?{parsed.query}")
                loc = cb.headers.get("Location", "")
            if "token=" in loc:
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(loc).query)
                st.session_state["auth_token"] = qs.get("token", [None])[0]
                restore_session_from_token()
                pending = st.session_state.get("pending_cart_action")
                if pending and st.session_state.get("user"):
                    api_call("post", "/api/cart/items", json_data={"medicine_id": pending["medicine_id"], "quantity": 1})
                    st.session_state["live_notice"] = f"Added {pending.get('name', 'medicine')} to your cart."
                    st.session_state["pending_cart_action"] = None
                st.rerun()
            else:
                st.session_state["auth_notice"] = "Unable to complete Google Sign-In."
                st.rerun()
        else:
            st.markdown(
                f'<meta http-equiv="refresh" content="0;url={html.escape(url)}">',
                unsafe_allow_html=True,
            )
            st.link_button("Continue to Google Sign-In", url, type="primary")
    else:
        st.error(payload.get("error", "Google Sign-In is unavailable."))


# ---------------------------------------------------------------------------
# 2. Clinical Trust Dark Theme CSS (Exact Localhost Visual System)
# ---------------------------------------------------------------------------
def inject_clinical_css():
    st.markdown(
        """
        <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap');
        :root {
            --bg-canvas: #070b14;
            --bg-surface: #0b1220;
            --bg-card: #0c1220;
            --border-subtle: #1e293b;
            --text-primary: #f8fafc;
            --text-muted: #94a3b8;
            --accent-cyan: #22d3ee;
            --accent-sky: #0284c7;
            --accent-emerald: #10b981;
            --accent-amber: #f59e0b;
            --accent-rose: #f43f5e;
            --accent-indigo: #6366f1;
        }
        html, body, [data-testid="stAppViewContainer"], .main {
            background-color: #070b14 !important;
            background-image:
                radial-gradient(circle at 12% 24%, rgba(126, 34, 206, 0.14), transparent 38%),
                radial-gradient(circle at 88% 24%, rgba(5, 150, 105, 0.12), transparent 38%),
                radial-gradient(circle at 50% 85%, rgba(8, 145, 178, 0.08), transparent 45%) !important;
            color: #f1f5f9 !important;
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif !important;
        }
        [data-testid="stHeader"], #MainMenu, footer { display: none !important; }
        .block-container {
            max-width: 1280px !important;
            padding-top: 1.25rem !important;
            padding-bottom: 2.5rem !important;
        }
        .medi-card {
            background: #0b1220;
            border: 1px solid #1e293b;
            border-radius: 16px;
            padding: 1.25rem;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35);
            margin-bottom: 0.75rem;
        }
        .medi-kpi {
            background: #0c1220;
            border: 1px solid #1e293b;
            border-radius: 14px;
            padding: 1rem 1.15rem;
        }
        .medi-kpi-label {
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 0.08em;
            text-transform: uppercase;
            color: #94a3b8;
            margin-bottom: 0.35rem;
        }
        .medi-kpi-value {
            font-size: 1.45rem;
            font-weight: 800;
            color: #ffffff;
        }
        .badge {
            display: inline-block;
            padding: 2px 9px;
            border-radius: 9999px;
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 0.03em;
        }
        .badge-emerald { background: rgba(16,185,129,0.12); color: #34d399; border: 1px solid rgba(16,185,129,0.28); }
        .badge-amber { background: rgba(245,158,11,0.12); color: #fbbf24; border: 1px solid rgba(245,158,11,0.3); }
        .badge-cyan { background: rgba(34,211,238,0.12); color: #22d3ee; border: 1px solid rgba(34,211,238,0.3); }
        .badge-rose { background: rgba(244,63,94,0.12); color: #fb7185; border: 1px solid rgba(244,63,94,0.3); }
        .badge-indigo { background: rgba(99,102,241,0.14); color: #a5b4fc; border: 1px solid rgba(99,102,241,0.3); }
        .badge-slate { background: rgba(148,163,184,0.12); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.22); }
        .stButton > button {
            border-radius: 10px !important;
            font-weight: 600 !important;
            font-size: 0.82rem !important;
            border: 1px solid #1e293b !important;
            background-color: #0f172a !important;
            color: #e2e8f0 !important;
            transition: all 0.15s ease !important;
        }
        .stButton > button:hover {
            border-color: #0284c7 !important;
            color: #ffffff !important;
        }
        .stButton > button[kind="primary"] {
            background-color: #0284c7 !important;
            border-color: #0284c7 !important;
            color: #ffffff !important;
        }
        .stButton > button[kind="primary"]:hover {
            background-color: #0369a1 !important;
        }
        input, textarea, select, [data-baseweb="input"] input, [data-baseweb="select"] > div {
            background-color: #0f172a !important;
            color: #f8fafc !important;
            border-color: #334155 !important;
            border-radius: 10px !important;
        }
        [data-testid="stTabs"] button[role="tab"] {
            background: #0b1220 !important;
            border: 1px solid #1e293b !important;
            border-radius: 10px !important;
            color: #94a3b8 !important;
            font-weight: 600 !important;
            padding: 0.45rem 0.9rem !important;
            margin-right: 0.35rem !important;
        }
        [data-testid="stTabs"] button[aria-selected="true"] {
            background: #0284c7 !important;
            border-color: #0284c7 !important;
            color: #ffffff !important;
        }
        </style>
        """,
        unsafe_allow_html=True,
    )


inject_clinical_css()


def render_html(markup: str):
    """Renders raw HTML without CommonMark 4-space code-block indentation issues."""
    cleaned = "\n".join(line.lstrip() for line in markup.splitlines() if line.strip())
    st.markdown(cleaned, unsafe_allow_html=True)


def status_badge(status: str) -> str:
    s = (status or "").upper()
    if s in ("DELIVERED", "APPROVED", "VERIFIED", "PAID", "COMPLETED"):
        cls = "badge-emerald"
    elif s in ("READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "IN_TRANSIT", "PICKED_UP"):
        cls = "badge-cyan"
    elif s in ("PLACED", "PENDING", "ACCEPTED", "PREPARING", "PACKED", "PENDING_VERIFICATION"):
        cls = "badge-amber"
    elif s in ("CANCELLED", "REJECTED", "SUSPENDED", "FAILED"):
        cls = "badge-rose"
    else:
        cls = "badge-slate"
    return f'<span class="badge {cls}">{html.escape(s or "UNKNOWN")}</span>'


def render_notice_banners():
    if st.session_state.get("auth_notice"):
        c1, c2 = st.columns([10, 1])
        c1.warning(f"Authentication Notice: {st.session_state['auth_notice']}")
        if c2.button("Dismiss", key="dismiss_auth_notice"):
            st.session_state["auth_notice"] = None
            st.rerun()
    if st.session_state.get("live_notice"):
        c1, c2 = st.columns([10, 1])
        c1.success(st.session_state["live_notice"])
        if c2.button("Dismiss", key="dismiss_live_notice"):
            st.session_state["live_notice"] = None
            st.rerun()


@st.fragment(run_every=8)
def realtime_event_poller():
    """Polls /api/events/poll so order updates synchronize across portals."""
    if not st.session_state.get("auth_token"):
        return
    since = int(st.session_state.get("last_event_id") or 0)
    code, payload = api_call("get", "/api/events/poll", params={"since": since})
    if code == 200:
        events = payload.get("events") or []
        latest_id = int(payload.get("latest_id") or since)
        if since == 0:
            st.session_state["last_event_id"] = latest_id
            return
        if events and latest_id > since:
            st.session_state["last_event_id"] = latest_id
            ev = events[-1]
            et = ev.get("event_type", "update")
            oid = f" (#{ev['order_id']})" if ev.get("order_id") else ""
            st.session_state["live_notice"] = f"Live Sync: {et}{oid}"
            st.rerun()


# ---------------------------------------------------------------------------
# 3. Landing Page (Mirror of PortalLandingView.tsx)
# ---------------------------------------------------------------------------
def render_landing_page():
    user = st.session_state.get("user")
    h1, h2 = st.columns([6, 4])
    with h1:
        st.markdown(
            '<div style="display:flex;align-items:center;gap:10px;padding-top:6px;">'
            '<span style="color:#22d3ee;font-weight:900;font-size:1.35rem;">Medi<span style="color:#ffffff;">App</span></span>'
            '</div>',
            unsafe_allow_html=True,
        )
    with h2:
        r1, r2 = st.columns([3, 2])
        r1.markdown(
            '<div style="text-align:right;font-size:12px;color:#94a3b8;padding-top:10px;">Hyperlocal medicine delivery · India</div>',
            unsafe_allow_html=True,
        )
        with r2:
            if user and user.get("email"):
                if st.button(f"Sign Out ({user.get('full_name') or user.get('email')})", key="landing_signout", use_container_width=True):
                    sign_out()
            else:
                if st.button("Continue with Google", key="landing_google", type="primary", use_container_width=True):
                    start_customer_google_login()

    st.markdown(
        """
        <div style="text-align:center; padding: 2.2rem 1rem 1.8rem 1rem;">
            <div style="display:inline-block;padding:6px 16px;border-radius:9999px;background:#0f172a;border:1px solid #1e293b;font-size:12px;color:#cbd5e1;margin-bottom:1.25rem;">
                <span style="color:#22d3ee;font-weight:700;">Clinical</span> · Prescription first · Safety-checked · Delivered fast
            </div>
            <h1 style="font-size:3rem;font-weight:900;line-height:1.12;color:#ffffff;margin-bottom:0.85rem;">
                Medicines delivered from <br><span style="color:#22d3ee;">pharmacies near you</span>
            </h1>
            <p style="font-size:1rem;color:#94a3b8;max-width:680px;margin:0 auto 2rem auto;">
                One platform for customers, pharmacies, admins and delivery partners — with AI prescription reading and drug-interaction safety built in.
            </p>
            <div style="font-size:11px;font-weight:700;letter-spacing:0.2em;text-transform:uppercase;color:#94a3b8;margin-bottom:0.5rem;">
                CHOOSE YOUR PORTAL
            </div>
        </div>
        """,
        unsafe_allow_html=True,
    )

    c1, c2, c3, c4 = st.columns(4)
    portals = [
        (
            c1,
            "customer",
            "#22d3ee",
            "ORDER MEDICINES",
            "Customer",
            "Upload a prescription, get OCR + drug interaction safety checks, and doorstep delivery.",
        ),
        (
            c2,
            "pharmacy",
            "#818cf8",
            "FULFIL ORDERS",
            "Pharmacy Partner",
            "Manage daily stock from the A-Z medicine database and accept nearby orders in real-time.",
        ),
        (
            c3,
            "admin",
            "#fb7185",
            "OPERATE PLATFORM",
            "Admin",
            "Restricted console: manage pharmacies, monitor & cancel orders, and view analytics.",
        ),
        (
            c4,
            "delivery",
            "#fbbf24",
            "EARN ON THE GO",
            "Delivery Partner",
            "See pending deliveries nearby, track expected payouts, and manage your earnings.",
        ),
    ]
    for col, key, accent, overline, title, desc in portals:
        with col:
            st.markdown(
                f"""
                <div class="medi-card" style="min-height:210px;border-top:2px solid {accent};">
                    <div style="font-size:10px;font-weight:800;letter-spacing:0.08em;color:{accent};margin-bottom:6px;">{overline}</div>
                    <div style="font-size:1.25rem;font-weight:800;color:#ffffff;margin-bottom:8px;">{title}</div>
                    <div style="font-size:12px;color:#94a3b8;line-height:1.5;">{desc}</div>
                </div>
                """,
                unsafe_allow_html=True,
            )
            if st.button(f"Enter {title} Portal ->", key=f"enter_{key}", use_container_width=True):
                st.session_state["portal"] = key
                st.rerun()

    st.markdown(
        '<div style="text-align:center;font-size:12px;color:#475569;padding-top:2.5rem;">'
        'MediApp Clinical Healthcare Network · Real-Time Decentralized Pharmacy System'
        '</div>',
        unsafe_allow_html=True,
    )


# ---------------------------------------------------------------------------
# 4. Cart Drawer / Modal (Mirror of CartDrawer.tsx)
# ---------------------------------------------------------------------------
def render_cart_panel():
    user = st.session_state.get("user")
    st.markdown('<div class="medi-card" style="border-color:#0284c7;">', unsafe_allow_html=True)
    hc1, hc2 = st.columns([8, 2])
    hc1.markdown("### Prescription Cart")
    if hc2.button("Close Cart", key="close_cart_btn", use_container_width=True):
        st.session_state["cart_open"] = False
        st.rerun()

    if not user:
        st.info("Sign in with Google to view your persistent cart and place orders.")
        if st.button("Continue with Google", key="cart_google_signin", type="primary"):
            start_customer_google_login()
        st.markdown("</div>", unsafe_allow_html=True)
        return

    code, cart_res = api_call("get", "/api/cart")
    cart = cart_res.get("cart", {}) if code == 200 else {}
    items = cart.get("items") or []
    if not items:
        st.caption("Your prescription cart is currently empty.")
        st.markdown("</div>", unsafe_allow_html=True)
        return

    st.caption(f"Dispensary: **{cart.get('pharmacy_name') or 'Apollo Clinical Hub'}**")
    for item in items:
        ic1, ic2, ic3, ic4 = st.columns([5, 2, 2, 1])
        ic1.markdown(
            f"**{item.get('name')}**  \n"
            f"<span style='font-size:11px;color:#94a3b8;'>{item.get('generic_name', '')} · ₹{float(item.get('unit_price', 0)):.2f}</span>",
            unsafe_allow_html=True,
        )
        qty = int(item.get("quantity", 1))
        if ic2.button("−", key=f"cart_dec_{item['id']}"):
            if qty > 1:
                api_call("put", f"/api/cart/items/{item['id']}", json_data={"quantity": qty - 1})
            else:
                api_call("delete", f"/api/cart/items/{item['id']}")
            st.rerun()
        ic2.markdown(f"<span style='font-weight:700;'>Qty: {qty}</span>", unsafe_allow_html=True)
        if ic3.button("+", key=f"cart_inc_{item['id']}"):
            api_call("put", f"/api/cart/items/{item['id']}", json_data={"quantity": qty + 1})
            st.rerun()
        if ic4.button("Remove", key=f"cart_del_{item['id']}"):
            api_call("delete", f"/api/cart/items/{item['id']}")
            st.rerun()

    # DDI check
    med_ids = [int(it["medicine_id"]) for it in items if it.get("medicine_id")]
    if len(med_ids) >= 2:
        d_code, d_res = api_call("post", "/api/medicines/check-ddi", json_data={"medicine_ids": med_ids})
        if d_code == 200 and d_res.get("interactions"):
            for warn in d_res["interactions"]:
                st.warning(f"DDI Alert ({warn.get('severity', 'Moderate')}): {warn.get('description')}")

    subtotal = float(cart.get("subtotal") or sum(float(i.get("unit_price", 0)) * int(i.get("quantity", 1)) for i in items))
    delivery_fee = 0.0 if subtotal >= 499 else 40.0
    platform_fee = round(subtotal * 0.05, 2)
    total = round(subtotal + delivery_fee + platform_fee, 2)
    st.markdown(
        f"**Subtotal:** ₹{subtotal:.2f} · **Delivery:** {'FREE' if delivery_fee == 0 else f'₹{delivery_fee:.2f}'} · "
        f"**Platform Fee (5%):** ₹{platform_fee:.2f} · **Total:** **₹{total:.2f}**"
    )

    # Addresses
    acode, ares = api_call("get", "/api/auth/addresses")
    addresses = ares.get("addresses", []) if acode == 200 else []
    addr_options = {
        int(a["id"]): f"{a.get('address_line1', '')}, {a.get('city', '')} - {a.get('pincode', '')}"
        for a in addresses
    }
    selected_addr_id = None
    if addr_options:
        selected_addr_id = st.selectbox(
            "Delivery Address",
            options=list(addr_options.keys()),
            format_func=lambda k: addr_options[k],
            key="checkout_addr_select",
        )
    else:
        st.caption("Add a delivery address below to place your order.")

    with st.expander("Add New Delivery Address", expanded=not bool(addr_options)):
        with st.form("add_address_form"):
            l1 = st.text_input("Address Line 1", placeholder="Flat 402, Green Glen Layout")
            l2 = st.text_input("Landmark / Area", placeholder="Bellandur, Bengaluru")
            c_city, c_pin = st.columns(2)
            city = c_city.text_input("City", value="Bengaluru")
            pin = c_pin.text_input("Pincode", value="560103")
            if st.form_submit_button("Save Address"):
                rc, rres = api_call(
                    "post",
                    "/api/auth/addresses",
                    json_data={"address_line1": l1, "address_line2": l2, "city": city, "state": "Karnataka", "pincode": pin, "is_default": True},
                )
                if rc in (200, 201):
                    st.success("Address saved.")
                    st.rerun()
                else:
                    st.error(rres.get("error", "Failed to save address."))

    notes = st.text_input("Delivery Instructions (optional)", placeholder="Leave at reception / Ring bell")
    pay_method = st.selectbox("Payment Method", ["demo", "cod", "razorpay"], key="checkout_pay_method")
    if st.button("Place Order", key="btn_place_order", type="primary", use_container_width=True):
        if not selected_addr_id:
            st.error("Please add and select a delivery address first.")
        else:
            oc, ores = api_call(
                "post",
                "/api/orders",
                json_data={
                    "delivery_address_id": selected_addr_id,
                    "payment_method": pay_method,
                    "delivery_notes": notes,
                },
            )
            if oc in (200, 201):
                order_obj = ores.get("order") or {}
                st.session_state["live_notice"] = f"Order #{order_obj.get('id', '')} placed successfully!"
                st.session_state["cart_open"] = False
                st.session_state["customer_tab"] = "My Orders"
                st.rerun()
            else:
                st.error(ores.get("error", "Failed to place order."))
    st.markdown("</div>", unsafe_allow_html=True)


# ---------------------------------------------------------------------------
# 5. Customer Portal (Mirror of CustomerPortalView.tsx)
# ---------------------------------------------------------------------------
def render_customer_portal():
    user = st.session_state.get("user")
    is_auth = bool(user and user.get("email"))

    cart_count = 0
    if is_auth:
        cc, cres = api_call("get", "/api/cart")
        if cc == 200:
            cart_count = len((cres.get("cart") or {}).get("items") or [])

    # Header Bar
    h1, h2, h3, h4 = st.columns([2, 5, 2, 3])
    if h1.button("<- All portals", key="cust_back"):
        st.session_state["portal"] = "landing"
        st.rerun()
    h2.markdown(
        '<div style="padding-top:6px;">'
        '<span style="font-size:1.15rem;font-weight:800;color:#ffffff;">MediApp</span> '
        '<span class="badge badge-emerald">Live DB Connected</span>'
        '</div>',
        unsafe_allow_html=True,
    )
    if h3.button(f"Cart ({cart_count})", key="cust_cart_btn", use_container_width=True):
        st.session_state["cart_open"] = not st.session_state.get("cart_open", False)
        st.rerun()
    with h4:
        if is_auth:
            if st.button(f"Sign Out ({user.get('full_name') or user.get('email')})", key="cust_signout", use_container_width=True):
                sign_out()
        else:
            if st.button("Google Sign-In", key="cust_google_btn", type="primary", use_container_width=True):
                start_customer_google_login()

    realtime_event_poller()
    render_notice_banners()

    if st.session_state.get("cart_open"):
        render_cart_panel()

    if st.session_state.get("pending_cart_action") and not is_auth:
        st.warning(
            f"Sign in with Google to add **{st.session_state['pending_cart_action'].get('name', 'medicine')}** to your cart."
        )
        pc1, pc2 = st.columns(2)
        if pc1.button("Continue with Google", key="pending_cart_google", type="primary"):
            start_customer_google_login()
        if pc2.button("Cancel", key="pending_cart_cancel"):
            st.session_state["pending_cart_action"] = None
            st.rerun()

    st.markdown(
        '<div style="padding:0.5rem 0 1rem 0;">'
        '<h2 style="margin:0;color:#ffffff;font-weight:800;">MediApp Substitutes</h2>'
        '<p style="margin:4px 0 0 0;color:#94a3b8;font-size:0.9rem;">Get authentic, lower-cost generic medicines from verified nearby pharmacies.</p>'
        '</div>',
        unsafe_allow_html=True,
    )

    tabs = st.tabs(["A-Z Brand Search", "AI Prescription Scanner", "AI Ailment Specialist", "My Orders"])

    # --- TAB 1: A-Z Brand Search ---
    with tabs[0]:
        sc1, sc2 = st.columns([5, 2])
        q = sc1.text_input(
            "Search Medicines",
            value=st.session_state.get("cust_search_q", ""),
            placeholder="Search 250,000+ brands (e.g. Augmentin, Dolo, Pan-D, Azee, Allegra)...",
            label_visibility="collapsed",
        )
        categories = ["All", "Analgesic", "Antibiotic", "Antacid", "Cardiovascular", "Antidiabetic", "Respiratory", "Dermatology"]
        cat = sc2.selectbox("Category", categories, index=categories.index(st.session_state.get("cust_category", "All")), label_visibility="collapsed")
        st.session_state["cust_search_q"] = q
        st.session_state["cust_category"] = cat

        if not q.strip() and cat == "All":
            ec1, ec2 = st.columns(2)
            ec1.markdown(
                '<div class="medi-card"><div class="medi-kpi-label" style="color:#22d3ee;">EXTENSIVE A-Z SUBSTITUTE DATABASE</div>'
                '<div style="font-size:13px;color:#cbd5e1;">Search across branded formulations and immediately discover bioequivalent generics with verified ₹ and % savings.</div></div>',
                unsafe_allow_html=True,
            )
            ec2.markdown(
                '<div class="medi-card"><div class="medi-kpi-label" style="color:#fbbf24;">PROACTIVE SAFETY WARNINGS</div>'
                '<div style="font-size:13px;color:#cbd5e1;">Schedule H/X prescription controls, cold-chain 2°C - 8°C monitoring, and live Drug-Drug Interaction screening.</div></div>',
                unsafe_allow_html=True,
            )
        else:
            params: dict[str, Any] = {"limit": 24}
            if q.strip():
                params["q"] = q.strip()
            if cat != "All":
                params["category"] = cat
            mcode, mres = api_call("get", "/api/medicines", params=params)
            meds = mres.get("medicines", []) if mcode == 200 else []
            st.markdown(f"**FOUND {len(meds)} BRANDS & BIOEQUIVALENT SUBSTITUTES:**")
            if not meds:
                st.info("No matching medicines found. Try another brand or generic molecule.")
            if "generic_alt_cache" not in st.session_state:
                st.session_state["generic_alt_cache"] = {}
            alt_cache = st.session_state["generic_alt_cache"]

            for m in meds:
                mid = int(m["id"])
                mrp = float(m.get("mrp") or m.get("unit_price") or 0)
                price = float(m.get("unit_price") or mrp)
                rx_badge = '<span class="badge badge-amber">Rx Required</span>' if m.get("prescription_required") or m.get("requires_prescription") else '<span class="badge badge-emerald">OTC Approved</span>'
                cold_badge = ' <span class="badge badge-cyan">Cold-Chain 2°C - 8°C</span>' if m.get("cold_chain") else ""

                if mid not in alt_cache:
                    ac, ares = api_call("get", f"/api/medicines/{mid}/generic-alternatives")
                    alts = ares.get("alternatives", []) if ac == 200 else []
                    cheaper = next(
                        (
                            a
                            for a in alts
                            if float(a.get("mrp") or a.get("unit_price") or a.get("price") or 0) < price
                            and float(a.get("savings_pct") or 0) > 0
                        ),
                        None,
                    )
                    alt_cache[mid] = cheaper
                cheaper = alt_cache.get(mid)

                savings_html = ""
                if cheaper:
                    sav_pct = float(cheaper.get("savings_pct") or 0)
                    sav_price = float(cheaper.get("mrp") or cheaper.get("unit_price") or cheaper.get("price") or 0)
                    savings_html = f'<div style="margin-top:6px;"><span class="badge badge-emerald">Cheaper Generic: {html.escape(str(cheaper["name"]))} (₹{sav_price:.1f}) · Save {sav_pct:.1f}%</span></div>'

                render_html(
                    f"""
                    <div class="medi-card">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
                            <div>
                                <div style="font-size:1rem;font-weight:700;color:#ffffff;">{html.escape(str(m.get("name", "")))} {rx_badge}{cold_badge}</div>
                                <div style="font-size:12px;color:#94a3b8;margin-top:3px;">Active Molecule: <b>{html.escape(str(m.get("generic_name", "")))}</b> · {html.escape(str(m.get("dosage_form", "Tablet")))} {html.escape(str(m.get("strength", "")))}</div>
                                {savings_html}
                            </div>
                            <div style="text-align:right;">
                                <div style="font-size:1.15rem;font-weight:800;color:#22d3ee;">₹{price:.2f}</div>
                                <div style="font-size:11px;color:#64748b;">Stock: {int(m.get("stock_quantity") or 0)}</div>
                            </div>
                        </div>
                    </div>
                    """
                )
                bc1, bc2 = st.columns([4, 1])
                if bc2.button("Add to Cart", key=f"add_med_{mid}", type="primary", use_container_width=True):
                    if not is_auth:
                        st.session_state["pending_cart_action"] = {"medicine_id": mid, "name": m.get("name")}
                        st.rerun()
                    else:
                        ac, ares = api_call("post", "/api/cart/items", json_data={"medicine_id": mid, "quantity": 1})
                        if ac in (200, 201):
                            st.session_state["live_notice"] = f"Added {m.get('name')} to your cart."
                            st.rerun()
                        else:
                            st.error(ares.get("error", "Unable to add to cart."))

    # --- TAB 2: AI Prescription Scanner ---
    with tabs[1]:
        st.markdown("### Clinical OCR Handwriting & Document Engine")
        st.caption("Upload a prescription image (PNG/JPG) or PDF to extract verified medicines and check Drug-Drug Interactions.")
        up_file = st.file_uploader("Upload Image / PDF", type=["png", "jpg", "jpeg", "pdf"], key="rx_uploader")
        sc_b1, sc_b2 = st.columns(2)
        if sc_b1.button("Scan Uploaded Prescription", key="btn_scan_upload", type="primary", use_container_width=True):
            if not up_file:
                st.warning("Please upload a prescription image or PDF first.")
            else:
                endpoint = "/api/prescriptions/upload" if is_auth else "/api/prescriptions/scan"
                rc, rres = api_call(
                    "post",
                    endpoint,
                    files={"file": (up_file.name, up_file.getvalue(), up_file.type or "application/octet-stream")},
                )
                st.session_state["scan_result"] = (rc, rres)
        if sc_b2.button("Scan Clinical Sample", key="btn_scan_sample", use_container_width=True):
            sample_path = os.path.join("tests", "test_prescriptions", "rx_01_cardiology_printed.png")
            if os.path.exists(sample_path):
                with open(sample_path, "rb") as f:
                    raw = f.read()
                endpoint = "/api/prescriptions/upload" if is_auth else "/api/prescriptions/scan"
                rc, rres = api_call("post", endpoint, files={"file": ("rx_01_cardiology_printed.png", raw, "image/png")})
                st.session_state["scan_result"] = (rc, rres)
            else:
                st.error("Sample prescription file not found.")

        if st.session_state.get("scan_result"):
            rc, rres = st.session_state["scan_result"]
            if rc in (200, 201):
                matched = rres.get("matched_medicines") or rres.get("detected_medicines") or []
                st.success(f"OCR Extraction Complete — Matched {len(matched)} medicine(s).")
                if rres.get("extracted_text"):
                    with st.expander("Extracted Prescription Text"):
                        st.code(rres["extracted_text"])
                for idx, mm in enumerate(matched):
                    if isinstance(mm, str):
                        med_name = mm
                        gen_name = ""
                        med_id = None
                        unit_p = 0.0
                        mc_code, mc_res = api_call("get", "/api/medicines", params={"q": mm, "limit": 1})
                        if mc_code == 200 and (mc_res.get("medicines") or []):
                            first_med = mc_res["medicines"][0]
                            med_id = first_med.get("id")
                            med_name = first_med.get("name") or mm
                            gen_name = first_med.get("generic_name") or ""
                            unit_p = float(first_med.get("unit_price") or first_med.get("mrp") or 0)
                    elif isinstance(mm, dict):
                        med_obj = mm.get("matched_medicine") if isinstance(mm.get("matched_medicine"), dict) else mm
                        med_id = med_obj.get("id") or mm.get("medicine_id")
                        med_name = med_obj.get("name") or mm.get("detected_name") or mm.get("name") or "Medicine"
                        gen_name = med_obj.get("generic_name") or mm.get("generic_name") or ""
                        unit_p = float(med_obj.get("unit_price") or med_obj.get("mrp") or mm.get("mrp") or 0)
                    else:
                        continue
                    mc1, mc2 = st.columns([4, 1])
                    mc1.markdown(f"**{med_name}** ({gen_name}) — ₹{unit_p:.2f}")
                    if med_id and mc2.button("Add", key=f"rx_add_{med_id}_{idx}"):
                        if not is_auth:
                            st.session_state["pending_cart_action"] = {"medicine_id": int(med_id), "name": med_name}
                            st.rerun()
                        else:
                            api_call("post", "/api/cart/items", json_data={"medicine_id": int(med_id), "quantity": 1})
                            st.session_state["live_notice"] = f"Added {med_name} to your cart."
                            st.rerun()
            else:
                st.error(rres.get("error", "Unable to read prescription. Ensure the image is clear and legible."))

    # --- TAB 3: AI Ailment Specialist ---
    with tabs[2]:
        st.markdown("### AI Ailment Specialist & Symptom Triage")
        chips = [
            "Acid reflux & heartburn",
            "Mild acute fever & chills",
            "Tension headache & eye strain",
            "Seasonal allergies & hives",
            "Loose motions & diarrhea",
            "Sore throat & painful swallowing",
            "Mouth ulcers & canker sores",
            "Muscle sprain & sports strain",
            "Nausea & motion sickness",
            "Gas & abdominal bloating",
        ]
        chip_cols = st.columns(5)
        for idx, ch in enumerate(chips):
            if chip_cols[idx % 5].button(ch, key=f"chip_{idx}", use_container_width=True):
                ac, ares = api_call("post", "/api/ai/consult", json_data={"query": ch})
                st.session_state["ailment_result"] = (ac, ares)

        sym_text = st.text_area("Describe symptoms in plain words...", key="ailment_input", height=90)
        if st.button("Assess Symptoms", key="btn_assess_ailment", type="primary"):
            if sym_text.strip():
                ac, ares = api_call("post", "/api/ai/consult", json_data={"query": sym_text.strip()})
                st.session_state["ailment_result"] = (ac, ares)
            else:
                st.warning("Please enter your symptoms.")

        if st.session_state.get("ailment_result"):
            ac, ares = st.session_state["ailment_result"]
            if ac == 200:
                payload = ares.get("result") or ares
                if payload.get("is_emergency"):
                    st.error(payload.get("emergency_message") or "EMERGENCY ALERT: Seek immediate emergency care (112 / 911).")
                render_html(f'<div class="medi-card">{payload.get("response", "")}</div>')
                recs = payload.get("recommended_medicines") or []
                if recs:
                    st.markdown("**LIVE STOCK VERIFIED DISPENSARY FORMULATIONS**")
                    for rm in recs:
                        rc1, rc2 = st.columns([4, 1])
                        rc1.markdown(
                            f"**{rm.get('name')}** · {rm.get('generic_name', '')} · ₹{float(rm.get('unit_price') or rm.get('mrp') or 0):.2f} "
                            f"(`{int(rm.get('stock_quantity') or 0)} in stock`)"
                        )
                        if rc2.button("Add", key=f"ai_add_{rm['id']}"):
                            if not is_auth:
                                st.session_state["pending_cart_action"] = {"medicine_id": int(rm["id"]), "name": rm.get("name")}
                                st.rerun()
                            else:
                                api_call("post", "/api/cart/items", json_data={"medicine_id": int(rm["id"]), "quantity": 1})
                                st.session_state["live_notice"] = f"Added {rm.get('name')} to your cart."
                                st.rerun()
            else:
                st.error(ares.get("error", "AI Ailment Specialist is currently unavailable."))

    # --- TAB 4: My Orders ---
    with tabs[3]:
        if not is_auth:
            st.markdown('<div class="medi-card" style="text-align:center;padding:2rem;">', unsafe_allow_html=True)
            st.markdown("### Sign in to view your orders")
            st.caption("Track real-time pharmacy preparation, delivery partner assignment, and order history.")
            if st.button("Continue with Google", key="orders_google_btn", type="primary"):
                start_customer_google_login()
            st.markdown("</div>", unsafe_allow_html=True)
        else:
            oc, ores = api_call("get", "/api/orders")
            all_orders = ores.get("orders", []) if oc == 200 else []
            filt = st.radio("Filter Orders", ["Current", "Completed", "Cancelled", "Rejected"], horizontal=True)
            filtered = []
            for o in all_orders:
                s = str(o.get("order_status", "")).upper()
                if filt == "Current" and s in ("PLACED", "PENDING_VERIFICATION", "PRESCRIPTION_VERIFIED", "ACCEPTED", "PREPARING", "PACKED", "READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "IN_TRANSIT", "PICKED_UP"):
                    filtered.append(o)
                elif filt == "Completed" and s == "DELIVERED":
                    filtered.append(o)
                elif filt == "Cancelled" and s == "CANCELLED":
                    filtered.append(o)
                elif filt == "Rejected" and s == "REJECTED":
                    filtered.append(o)

            if not filtered:
                st.info(f"No {filt.lower()} orders found.")
            for o in filtered:
                render_html(
                    f"""
                    <div class="medi-card">
                        <div style="display:flex;justify-content:space-between;align-items:center;">
                            <div>
                                <span style="font-weight:800;color:#ffffff;">Order #{html.escape(str(o.get("id")))}</span>
                                <span style="color:#94a3b8;font-size:12px;"> · {html.escape(str(o.get("pharmacy_name", "")))}</span>
                            </div>
                            <div>{status_badge(str(o.get("order_status", "")))} <b style="color:#22d3ee;margin-left:8px;">₹{float(o.get("total_amount", 0)):.2f}</b></div>
                        </div>
                        <div style="font-size:12px;color:#94a3b8;margin-top:6px;">Placed: {html.escape(str(o.get("created_at", "")))} · Address: {html.escape(str(o.get("delivery_address", "")))}</div>
                    </div>
                    """
                )
                oc1, oc2 = st.columns([1, 1])
                if oc1.button("Inspect Timeline", key=f"cust_inspect_{o['id']}"):
                    st.session_state["selected_order_detail_id"] = o["id"]
                if str(o.get("order_status", "")).upper() in ("PLACED", "ACCEPTED", "PENDING_VERIFICATION"):
                    if oc2.button("Cancel Order", key=f"cust_cancel_{o['id']}"):
                        cc, cres = api_call("post", f"/api/orders/{o['id']}/cancel", json_data={"reason": "Customer requested cancellation"})
                        if cc == 200:
                            st.session_state["live_notice"] = f"Order #{o['id']} cancelled."
                            st.rerun()
                        else:
                            st.error(cres.get("error", "Cannot cancel order."))

            if st.session_state.get("selected_order_detail_id"):
                dc, dres = api_call("get", f"/api/orders/{st.session_state['selected_order_detail_id']}")
                if dc == 200 and dres.get("order"):
                    od = dres["order"]
                    with st.expander(f"Order #{od['id']} Details & Status History", expanded=True):
                        for item in od.get("items") or []:
                            st.write(f"- {item.get('medicine_name')} x {item.get('quantity')} (₹{float(item.get('subtotal', 0)):.2f})")
                        st.markdown("**Status Timeline:**")
                        for h in od.get("status_history") or []:
                            st.caption(f"{h.get('created_at')} — **{h.get('to_status')}** ({h.get('role')}): {h.get('notes', '')}")

    st.markdown(
        '<div style="text-align:center;font-size:11px;color:#475569;padding-top:2rem;">'
        'MediApp India © 2026 — Powered by Extensive A-Z Medicine Database of India — AI Diagnostics and OCR Powered by Gemini 1.5'
        '</div>',
        unsafe_allow_html=True,
    )


# ---------------------------------------------------------------------------
# 6. Pharmacy Partner Portal (Mirror of PharmacyPortalView.tsx)
# ---------------------------------------------------------------------------
def render_pharmacy_portal():
    user = st.session_state.get("user")
    is_pharmacy = bool(user and (user.get("role") == "pharmacy" or user.get("active_role") == "pharmacy" or user.get("role") == "admin"))

    h1, h2, h3 = st.columns([2, 7, 3])
    if h1.button("<- All portals", key="pharm_back"):
        st.session_state["portal"] = "landing"
        st.rerun()
    h2.markdown("### MediApp Pharmacy Partner")
    if is_pharmacy and h3.button(f"Sign Out ({user.get('full_name')})", key="pharm_signout", use_container_width=True):
        sign_out()

    if not is_pharmacy:
        if user:
            st.error(f"Access Denied: Signed in as {user.get('email')} (role: {user.get('role')}). Sign out to log into a Pharmacy Partner desk.")
            if st.button("Sign Out Current Account", key="pharm_wrong_role_logout"):
                sign_out()
            return

        st.markdown('<div class="medi-card" style="max-width:520px;margin:2rem auto;">', unsafe_allow_html=True)
        st.markdown("### Pharmacy Partner Login")
        st.caption("Select your registered pharmacy and enter your store password. Google Sign-In is disabled for Pharmacy Partner accounts.")
        pcode, pres = api_call("get", "/api/auth/pharmacies")
        pharms = pres.get("pharmacies", []) if pcode == 200 else []
        with st.form("pharmacy_login_form"):
            if pharms:
                selected_pid = st.selectbox(
                    "Registered Pharmacy",
                    options=[int(p["id"]) for p in pharms],
                    format_func=lambda pid: next((f"{p['name']} — {p['city']}" for p in pharms if int(p["id"]) == pid), str(pid)),
                )
            else:
                selected_pid = None
                st.text_input("Pharmacy Email", key="pharm_fallback_email")
            pwd = st.text_input("Pharmacy Password", type="password", placeholder="Enter store password")
            if st.form_submit_button("Sign In to Pharmacy Desk", type="primary", use_container_width=True):
                if selected_pid:
                    lc, lres = api_call("post", "/api/auth/pharmacy-login", json_data={"pharmacy_id": selected_pid, "password": pwd})
                else:
                    lc, lres = api_call("post", "/api/auth/login", json_data={"email": st.session_state.get("pharm_fallback_email", ""), "password": pwd})
                if lc == 200 and lres.get("token"):
                    st.session_state["auth_token"] = lres["token"]
                    st.session_state["user"] = lres["user"]
                    st.rerun()
                else:
                    st.error(lres.get("error", "Invalid pharmacy credentials."))
        st.markdown("</div>", unsafe_allow_html=True)
        return

    realtime_event_poller()
    render_notice_banners()

    st.caption(f"{user.get('pharmacy_name') or 'Pharmacy Desk'} · {user.get('full_name')} · Live Sync: connected")
    nav1, nav2, nav3 = st.columns([2, 2, 1])
    if nav1.button("Orders", key="pharm_nav_orders", type="primary" if st.session_state["pharmacy_view"] == "Orders" else "secondary", use_container_width=True):
        st.session_state["pharmacy_view"] = "Orders"
        st.rerun()
    if nav2.button("Inventory", key="pharm_nav_inv", type="primary" if st.session_state["pharmacy_view"] == "Inventory" else "secondary", use_container_width=True):
        st.session_state["pharmacy_view"] = "Inventory"
        st.rerun()
    if nav3.button("Refresh", key="pharm_refresh", use_container_width=True):
        st.rerun()

    if st.session_state["pharmacy_view"] == "Orders":
        oc, ores = api_call("get", "/api/pharmacy/orders")
        orders = ores.get("orders", []) if oc == 200 else []
        subtabs = st.tabs(["New Orders", "Current Orders", "Ready for Pickup", "Completed Orders", "Rejected / Cancelled"])

        buckets = {
            "New Orders": [o for o in orders if str(o.get("order_status", "")).upper() in ("PLACED", "PENDING_VERIFICATION", "PRESCRIPTION_VERIFIED")],
            "Current Orders": [o for o in orders if str(o.get("order_status", "")).upper() in ("ACCEPTED", "PREPARING", "PACKED")],
            "Ready for Pickup": [o for o in orders if str(o.get("order_status", "")).upper() in ("READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "IN_TRANSIT")],
            "Completed Orders": [o for o in orders if str(o.get("order_status", "")).upper() in ("PICKED_UP", "DELIVERED")],
            "Rejected / Cancelled": [o for o in orders if str(o.get("order_status", "")).upper() in ("REJECTED", "CANCELLED")],
        }

        for tab_ui, (b_name, b_orders) in zip(subtabs, buckets.items()):
            with tab_ui:
                if not b_orders:
                    st.info(f"No {b_name.lower()} at this time.")
                for o in b_orders:
                    oid = str(o["id"])
                    status = str(o.get("order_status", "")).upper()
                    items_txt = ", ".join(f"{it.get('medicine_name')} x{it.get('quantity')}" for it in (o.get("items") or []))
                    render_html(
                        f"""
                        <div class="medi-card">
                            <div style="display:flex;justify-content:space-between;align-items:center;">
                                <div><b style="color:#ffffff;">#{html.escape(oid)}</b> · {html.escape(str(o.get("customer_name", "")))} ({html.escape(str(o.get("customer_phone", "")))})</div>
                                <div>{status_badge(status)} <b style="color:#a5b4fc;margin-left:8px;">₹{float(o.get("total_amount", 0)):.2f}</b></div>
                            </div>
                            <div style="font-size:12px;color:#94a3b8;margin-top:4px;">Address: {html.escape(str(o.get("delivery_address", "")))}</div>
                            <div style="font-size:12px;color:#cbd5e1;margin-top:4px;">Items: {html.escape(items_txt or "—")}</div>
                        </div>
                        """
                    )
                    act_cols = st.columns(4)
                    if status in ("PLACED", "PENDING_VERIFICATION", "PRESCRIPTION_VERIFIED"):
                        if act_cols[0].button("Accept", key=f"ph_acc_{oid}", type="primary"):
                            api_call("post", f"/api/pharmacy/orders/{oid}/accept")
                            st.rerun()
                        if act_cols[1].button("Reject", key=f"ph_rej_{oid}"):
                            api_call("post", f"/api/pharmacy/orders/{oid}/reject", json_data={"reason": "Unavailable at pharmacy"})
                            st.rerun()
                    elif status in ("ACCEPTED", "PREPARING"):
                        if act_cols[0].button("Mark Packed", key=f"ph_pack_{oid}", type="primary"):
                            api_call("post", f"/api/pharmacy/orders/{oid}/pack")
                            st.rerun()
                        if act_cols[1].button("Ready for Pickup", key=f"ph_rdy_{oid}"):
                            api_call("post", f"/api/pharmacy/orders/{oid}/dispatch")
                            st.rerun()
                    elif status == "PACKED":
                        if act_cols[0].button("Ready for Pickup", key=f"ph_disp_{oid}", type="primary"):
                            api_call("post", f"/api/pharmacy/orders/{oid}/dispatch")
                            st.rerun()
                    elif status in ("READY_FOR_PICKUP", "OUT_FOR_DELIVERY", "IN_TRANSIT"):
                        if act_cols[0].button("Confirm Physical Pickup", key=f"ph_pick_{oid}", type="primary"):
                            api_call("post", f"/api/pharmacy/orders/{oid}/picked-up")
                            st.rerun()
    else:
        iq = st.text_input("Search pharmacy inventory by brand, generic, or category...", key="pharm_inv_q")
        ic, ires = api_call("get", "/api/pharmacy/inventory")
        inv = ires.get("inventory", []) if ic == 200 else []
        if iq.strip():
            ql = iq.strip().lower()
            inv = [it for it in inv if ql in str(it.get("name", "")).lower() or ql in str(it.get("generic_name", "")).lower() or ql in str(it.get("category", "")).lower()]
        for it in inv[:40]:
            mid = int(it["medicine_id"])
            qty = int(it.get("stock_quantity") or 0)
            c1, c2, c3, c4 = st.columns([4, 2, 1, 1])
            c1.markdown(f"**{it.get('name')}** · <span style='color:#94a3b8;font-size:12px;'>{it.get('generic_name', '')}</span>", unsafe_allow_html=True)
            c2.write(f"₹{float(it.get('unit_price') or 0):.2f} · Stock: **{qty}**")
            if c3.button("+10", key=f"inv_inc_{mid}"):
                api_call("put", f"/api/pharmacy/inventory/{mid}", json_data={"stock_quantity": qty + 10})
                st.rerun()
            if c4.button("-1", key=f"inv_dec_{mid}"):
                api_call("put", f"/api/pharmacy/inventory/{mid}", json_data={"stock_quantity": max(0, qty - 1)})
                st.rerun()


# ---------------------------------------------------------------------------
# 7. Delivery Partner Portal (Mirror of DeliveryPortalView.tsx)
# ---------------------------------------------------------------------------
def render_delivery_portal():
    user = st.session_state.get("user")
    is_delivery = bool(user and (user.get("role") == "delivery" or user.get("active_role") == "delivery" or user.get("role") == "admin"))

    h1, h2, h3 = st.columns([2, 7, 3])
    if h1.button("<- All portals", key="deliv_back"):
        st.session_state["portal"] = "landing"
        st.rerun()
    h2.markdown("### MediApp Delivery Partner")
    if is_delivery and h3.button(f"Sign Out ({user.get('full_name')})", key="deliv_signout", use_container_width=True):
        sign_out()

    if not is_delivery:
        if user:
            st.error(f"Access Denied for Current Account: Signed in as {user.get('email')} (role: {user.get('role')}). Only Admin-approved delivery partner accounts may access delivery operations.")
            if st.button(f"Sign out of {user.get('email')}", key="deliv_wrong_role_logout"):
                sign_out()
            return

        st.markdown('<div class="medi-card" style="max-width:480px;margin:2rem auto;">', unsafe_allow_html=True)
        st.markdown("### Delivery Partner Sign-In")
        st.caption("Sign in with the username/email and password assigned by the MediApp Administrator. Only Admin-approved delivery partners can accept and fulfill orders.")
        with st.form("delivery_login_form"):
            email = st.text_input("Delivery Username or Email", placeholder="delivery@mediapp.local")
            pwd = st.text_input("Password", type="password", placeholder="Enter assigned password")
            if st.form_submit_button("Sign In to Delivery Portal", type="primary", use_container_width=True):
                lc, lres = api_call("post", "/api/auth/login", json_data={"email": email.strip(), "password": pwd})
                if lc == 200 and lres.get("token"):
                    st.session_state["auth_token"] = lres["token"]
                    st.session_state["user"] = lres["user"]
                    st.rerun()
                else:
                    st.error(lres.get("error", "Invalid delivery credentials or account pending Admin approval."))
        st.markdown("</div>", unsafe_allow_html=True)
        return

    realtime_event_poller()
    render_notice_banners()

    st.caption(f"{user.get('full_name')} · Live Sync: Connected")
    dc, dres = api_call("get", "/api/delivery/dashboard")
    data = dres if dc == 200 else {}
    available = data.get("available_orders") or []
    active = data.get("active_orders") or []
    completed = data.get("completed_deliveries") or []
    rejected = data.get("rejected_orders") or []
    earnings = data.get("earnings") or {}

    k1, k2, k3, k4, k5 = st.columns(5)
    kpis = [
        (k1, "AVAILABLE RUNS", str(len(available)), "#22d3ee"),
        (k2, "ACTIVE DELIVERIES", str(len(active)), "#fbbf24"),
        (k3, "COMPLETED", str(len(completed)), "#34d399"),
        (k4, "TODAY EARNINGS", f"₹{float(earnings.get('today') or 0):.2f}", "#34d399"),
        (k5, "TOTAL EARNINGS", f"₹{float(earnings.get('total_earnings') or 0):.2f}", "#ffffff"),
    ]
    for col, lbl, val, clr in kpis:
        col.markdown(
            f'<div class="medi-kpi"><div class="medi-kpi-label">{lbl}</div>'
            f'<div class="medi-kpi-value" style="color:{clr};">{val}</div></div>',
            unsafe_allow_html=True,
        )

    dtabs = st.tabs([
        f"Available Orders ({len(available)})",
        f"Active Deliveries ({len(active)})",
        f"Completed Deliveries ({len(completed)})",
        f"Rejected Orders ({len(rejected)})",
        "Earnings & Payouts",
    ])

    with dtabs[0]:
        if not available:
            st.info("No Ready for Pickup orders available right now.")
        for o in available:
            oid = str(o["id"])
            render_html(
                f"""
                <div class="medi-card">
                    <div style="display:flex;justify-content:space-between;">
                        <b style="color:#ffffff;">#{html.escape(oid)} · {html.escape(str(o.get("pharmacy_name", "")))}</b>
                        <span class="badge badge-emerald">Payout: ₹{float(o.get("delivery_payout") or earnings.get("payout_rate") or 75):.2f}</span>
                    </div>
                    <div style="font-size:12px;color:#94a3b8;margin-top:4px;">Pickup: {html.escape(str(o.get("pharmacy_address", "")))} -> Drop: {html.escape(str(o.get("delivery_address", "")))}</div>
                </div>
                """
            )
            ac1, ac2 = st.columns(2)
            if ac1.button("Accept Delivery", key=f"del_acc_{oid}", type="primary"):
                rc, rres = api_call("post", f"/api/delivery/orders/{oid}/accept")
                if rc == 200:
                    st.session_state["live_notice"] = f"Accepted #{oid}. Status is now Out for Delivery."
                    st.rerun()
                else:
                    st.error(rres.get("error", "Order already claimed."))
            if ac2.button("Reject", key=f"del_rej_{oid}"):
                api_call("post", f"/api/delivery/orders/{oid}/reject", json_data={"reason": "Declined by delivery partner"})
                st.rerun()

    with dtabs[1]:
        if not active:
            st.info("No active deliveries assigned.")
        for o in active:
            oid = str(o["id"])
            st.markdown(
                f'<div class="medi-card"><b>#{html.escape(oid)}</b> · {status_badge(str(o.get("order_status", "")))} · Drop: {html.escape(str(o.get("delivery_address", "")))}</div>',
                unsafe_allow_html=True,
            )
            proof = st.text_input("Proof / Delivery Note (no OTP required)", key=f"proof_{oid}", placeholder="Handed to customer at door")
            bc1, bc2 = st.columns(2)
            if bc1.button("Mark In Transit", key=f"del_trans_{oid}"):
                api_call("post", f"/api/delivery/orders/{oid}/in-transit")
                st.rerun()
            if bc2.button("Complete Delivery", key=f"del_comp_{oid}", type="primary"):
                cc, cres = api_call("post", f"/api/delivery/orders/{oid}/complete", json_data={"proof_of_delivery": proof or "Delivered to customer (no OTP required)"})
                if cc == 200:
                    st.session_state["live_notice"] = f"Order #{oid} marked Delivered! Payout recorded."
                    st.rerun()
                else:
                    st.error(cres.get("error", "Unable to complete delivery."))

    with dtabs[2]:
        if not completed:
            st.info("No completed deliveries yet.")
        for o in completed:
            st.markdown(
                f'<div class="medi-card"><b>#{html.escape(str(o.get("id")))}</b> · {html.escape(str(o.get("pharmacy_name", "")))} · <span class="badge badge-emerald">₹{float(o.get("payout_amount") or 0):.2f}</span></div>',
                unsafe_allow_html=True,
            )

    with dtabs[3]:
        if not rejected:
            st.info("No rejected deliveries.")
        for o in rejected:
            st.markdown(f'<div class="medi-card"><b>#{html.escape(str(o.get("id")))}</b> · {html.escape(str(o.get("reason", "Declined")))}</div>', unsafe_allow_html=True)

    with dtabs[4]:
        e1, e2, e3, e4 = st.columns(4)
        e1.metric("Today", f"₹{float(earnings.get('today') or 0):.2f}")
        e2.metric("This Week", f"₹{float(earnings.get('week') or 0):.2f}")
        e3.metric("This Month", f"₹{float(earnings.get('month') or 0):.2f}")
        e4.metric("Pending Payout", f"₹{float(earnings.get('pending_payout') or 0):.2f}")
        for h in earnings.get("history") or []:
            st.write(f"Order #{h.get('order_id')} — ₹{float(h.get('amount') or 0):.2f} ({h.get('payout_status')})")


# ---------------------------------------------------------------------------
# 8. Admin Portal (Mirror of AdminPortalView.tsx)
# ---------------------------------------------------------------------------
def render_admin_portal():
    user = st.session_state.get("user")
    is_admin = bool(user and user.get("role") == "admin")

    h1, h2, h3 = st.columns([2, 7, 3])
    if h1.button("<- All portals", key="adm_back"):
        st.session_state["portal"] = "landing"
        st.rerun()
    h2.markdown("### MediApp Command Center")
    if is_admin and h3.button(f"Sign Out ({user.get('email')})", key="adm_signout", use_container_width=True):
        sign_out()

    if not is_admin:
        if user:
            st.error(f"ACCESS RESTRICTED (403 FORBIDDEN): Signed in as {user.get('email')} (role: {user.get('role')}).")
            if st.button("Sign Out & Return to Admin Login", key="adm_wrong_role_logout"):
                sign_out()
            return

        st.markdown('<div class="medi-card" style="max-width:460px;margin:2rem auto;">', unsafe_allow_html=True)
        st.markdown("### Administrator Sign-In")
        st.caption("Protected single-administrator access. Google login and public registration are disabled.")
        with st.form("admin_login_form"):
            uname = st.text_input("Administrator Username or Email", placeholder="admin or admin@mediapp.local")
            pwd = st.text_input("Password", type="password", placeholder="Enter Admin password")
            if st.form_submit_button("Sign In as Administrator", type="primary", use_container_width=True):
                lc, lres = api_call("post", "/api/auth/login", json_data={"email": uname.strip(), "password": pwd})
                if lc == 200 and lres.get("token") and (lres.get("user") or {}).get("role") == "admin":
                    st.session_state["auth_token"] = lres["token"]
                    st.session_state["user"] = lres["user"]
                    st.rerun()
                else:
                    st.error(lres.get("error", "Invalid administrator credentials."))
        st.markdown("</div>", unsafe_allow_html=True)
        return

    realtime_event_poller()
    render_notice_banners()

    tc1, tc2 = st.columns([7, 3])
    tc1.caption(f"{user.get('email')} · Live Sync: connected")
    tf = tc2.selectbox("Timeframe", ["all", "today", "week", "month"], format_func=lambda x: {"all": "All Time", "today": "Last 24 Hours", "week": "Last 7 Days", "month": "Last 30 Days"}[x], label_visibility="collapsed")

    ac, ares = api_call("get", "/api/admin/analytics", params={"timeframe": tf})
    metrics = ares.get("metrics", {}) if ac == 200 else {}
    pharm_perf = ares.get("pharmacy_performance", []) if ac == 200 else []
    oc, ores = api_call("get", "/api/admin/orders")
    orders = ores.get("orders", []) if oc == 200 else []
    pc, pres = api_call("get", "/api/admin/pharmacies")
    pharmacies = pres.get("pharmacies", []) if pc == 200 else []
    dc, dres = api_call("get", "/api/admin/delivery-partners")
    delivery_partners = dres.get("delivery_partners", []) if dc == 200 else []
    auc, aures = api_call("get", "/api/admin/audit-logs")
    audit_logs = aures.get("audit_logs", []) if auc == 200 else []

    atabs = st.tabs([
        "Analytics Dashboard",
        f"Order Management ({len(orders)})",
        f"Pharmacies ({len(pharmacies)})",
        f"Delivery Partners ({len(delivery_partners)})",
        f"Audit Logs ({len(audit_logs)})",
    ])

    # 1. Analytics
    with atabs[0]:
        st.markdown("**ORDER STATISTICS**")
        m1, m2, m3, m4, m5, m6 = st.columns(6)
        m1.metric("Total Orders", metrics.get("total_orders", 0))
        m2.metric("New", metrics.get("new_orders", 0))
        m3.metric("Current/Active", metrics.get("current_orders", 0))
        m4.metric("Completed", metrics.get("completed_orders", 0))
        m5.metric("Cancelled", metrics.get("cancelled_orders", 0))
        m6.metric("Rejected/Failed", metrics.get("rejected_orders", 0))

        st.markdown("**REVENUE & FINANCIAL BREAKDOWN**")
        r1, r2, r3, r4 = st.columns(4)
        r1.metric("Gross Order Value", f"₹{float(metrics.get('gross_revenue') or 0):.2f}")
        r2.metric("Net Pharmacy Sales", f"₹{float(metrics.get('net_pharmacy_sales') or 0):.2f}")
        r3.metric("Platform Revenue", f"₹{float(metrics.get('platform_revenue') or 0):.2f}")
        r4.metric("Delivery Payouts", f"₹{float(metrics.get('delivery_payouts') or 0):.2f}")

        st.markdown("**PHARMACY-WISE ORDERS & SALES**")
        if pharm_perf:
            st.dataframe(pharm_perf, use_container_width=True)

    # 2. Order Management
    with atabs[1]:
        for o in orders[:40]:
            oid = str(o["id"])
            c1, c2, c3 = st.columns([4, 2, 1])
            c1.markdown(f"**#{oid}** · {o.get('customer_name')} -> {o.get('pharmacy_name')}")
            c2.markdown(f"{status_badge(str(o.get('order_status', '')))} · ₹{float(o.get('total_amount') or 0):.2f}", unsafe_allow_html=True)
            if c3.button("View", key=f"adm_view_{oid}"):
                st.session_state["admin_selected_order_id"] = oid

        if st.session_state.get("admin_selected_order_id"):
            soid = st.session_state["admin_selected_order_id"]
            sc, sres = api_call("get", f"/api/admin/orders/{soid}")
            if sc == 200 and sres.get("order"):
                so = sres["order"]
                with st.expander(f"Inspect Order #{soid} & Controlled Intervention", expanded=True):
                    for h in so.get("status_history") or []:
                        st.caption(f"{h.get('to_status')} ({h.get('role')}) — {h.get('notes', '')}")
                    target = st.selectbox("Intervention Target", ["ACCEPTED", "PREPARING", "READY_FOR_PICKUP", "CANCELLED"], key="adm_int_target")
                    reason = st.text_input("Audit Reason", key="adm_int_reason")
                    if st.button("Apply Transition & Log Audit", key="adm_int_btn", type="primary"):
                        ic, ires = api_call("post", f"/api/admin/orders/{soid}/intervene", json_data={"status": target, "reason": reason or "Admin operational intervention"})
                        if ic == 200:
                            st.success(ires.get("message", "Updated."))
                            st.rerun()
                        else:
                            st.error(ires.get("error", "Intervention rejected."))

    # 3. Pharmacies
    with atabs[2]:
        if st.button("+ Register New Pharmacy", key="btn_toggle_add_pharm", type="primary"):
            st.session_state["admin_show_add_pharmacy"] = not st.session_state["admin_show_add_pharmacy"]
        if st.session_state["admin_show_add_pharmacy"]:
            with st.form("admin_create_pharm_form"):
                pn = st.text_input("Pharmacy Name")
                pe = st.text_input("Login Email")
                pa = st.text_input("Address")
                pp = st.text_input("Phone")
                pl = st.text_input("License Number")
                ppw = st.text_input("Initial Password", type="password")
                if st.form_submit_button("Create Pharmacy Account", type="primary"):
                    rc, rres = api_call("post", "/api/admin/pharmacies", json_data={"name": pn, "email": pe, "address": pa, "city": "Bengaluru", "pincode": "560001", "phone": pp, "license_number": pl, "password": ppw})
                    if rc in (200, 201):
                        st.session_state["admin_show_add_pharmacy"] = False
                        st.rerun()
                    else:
                        st.error(rres.get("error", "Failed to create pharmacy."))

        for p in pharmacies:
            pid = int(p["id"])
            c1, c2, c3, c4 = st.columns([4, 2, 1, 1])
            c1.markdown(f"**{p.get('name')}** ({p.get('login_email') or p.get('email')})")
            c2.markdown(f"{status_badge(str(p.get('status', '')))} · Sales: ₹{float(p.get('total_sales') or 0):.2f}", unsafe_allow_html=True)
            lbl = "Deactivate" if p.get("status") == "approved" else "Activate"
            if c3.button(lbl, key=f"adm_ph_tog_{pid}"):
                api_call("put", f"/api/admin/pharmacies/{pid}/status", json_data={"status": "suspended" if p.get("status") == "approved" else "approved"})
                st.rerun()
            if c4.button("Reset PW", key=f"adm_ph_pw_{pid}"):
                st.session_state["admin_reset_pharmacy_target"] = {"id": pid, "name": p.get("name")}

        if st.session_state.get("admin_reset_pharmacy_target"):
            tgt = st.session_state["admin_reset_pharmacy_target"]
            with st.form("adm_reset_ph_pw_form"):
                npw = st.text_input(f"New password for {tgt['name']}", type="password")
                if st.form_submit_button("Save Pharmacy Password", type="primary"):
                    rc, rres = api_call("post", f"/api/admin/pharmacies/{tgt['id']}/reset-password", json_data={"password": npw})
                    if rc == 200:
                        st.session_state["admin_reset_pharmacy_target"] = None
                        st.rerun()
                    else:
                        st.error(rres.get("error", "Failed to reset password."))

    # 4. Delivery Partners
    with atabs[3]:
        pr1, pr2 = st.columns([3, 1])
        new_rate = pr1.number_input("Configurable Delivery Payout Rate (₹)", min_value=0.0, value=float(metrics.get("delivery_payout_rate") or 75.0), step=5.0)
        if pr2.button("Update Rate", key="adm_update_rate", use_container_width=True):
            api_call("put", "/api/admin/settings/payout-rate", json_data={"payout_rate": new_rate})
            st.rerun()

        if st.button("+ Register Delivery Partner", key="btn_toggle_add_deliv", type="primary"):
            st.session_state["admin_show_add_delivery"] = not st.session_state["admin_show_add_delivery"]
        if st.session_state["admin_show_add_delivery"]:
            with st.form("admin_create_deliv_form"):
                df_name = st.text_input("Full Name")
                df_email = st.text_input("Login Email / Username")
                df_phone = st.text_input("Phone")
                df_vtype = st.selectbox("Vehicle Type", ["Two-Wheeler", "EV Scooter", "Bicycle", "Van"])
                df_vnum = st.text_input("Vehicle Number")
                df_dl = st.text_input("Driving License Number")
                df_pw = st.text_input("Initial Password (min 6 chars)", type="password")
                df_stat = st.selectbox("Initial Status", ["approved", "pending"])
                if st.form_submit_button("Create Delivery Partner", type="primary"):
                    rc, rres = api_call(
                        "post",
                        "/api/admin/delivery-partners",
                        json_data={
                            "full_name": df_name,
                            "email": df_email,
                            "phone": df_phone,
                            "vehicle_type": df_vtype,
                            "vehicle_number": df_vnum,
                            "driving_license": df_dl,
                            "password": df_pw,
                            "status": df_stat,
                        },
                    )
                    if rc in (200, 201):
                        st.session_state["admin_show_add_delivery"] = False
                        st.rerun()
                    else:
                        st.error(rres.get("error", "Failed to register delivery partner."))

        for dp in delivery_partners:
            uid = int(dp["user_id"])
            c1, c2, c3, c4 = st.columns([4, 2, 1, 1])
            c1.markdown(
                f"**{dp.get('full_name')}** ({dp.get('email')})  \n"
                f"<span style='font-size:11px;color:#94a3b8;'>{dp.get('vehicle_type', 'Two-Wheeler')} {dp.get('vehicle_number', '')} · DL: {dp.get('driving_license', '—')}</span>",
                unsafe_allow_html=True,
            )
            c2.markdown(f"{status_badge(str(dp.get('status', '')))} · ₹{float(dp.get('total_earnings') or 0):.2f}", unsafe_allow_html=True)
            lbl = "Suspend" if dp.get("status") == "approved" else "Approve"
            if c3.button(lbl, key=f"adm_dp_tog_{uid}"):
                api_call("put", f"/api/admin/delivery-partners/{uid}/status", json_data={"status": "suspended" if dp.get("status") == "approved" else "approved"})
                st.rerun()
            if c4.button("Reset PW", key=f"adm_dp_pw_{uid}"):
                st.session_state["admin_reset_delivery_target"] = {"id": uid, "name": dp.get("full_name")}

        if st.session_state.get("admin_reset_delivery_target"):
            tgt = st.session_state["admin_reset_delivery_target"]
            with st.form("adm_reset_dp_pw_form"):
                npw = st.text_input(f"New password for {tgt['name']}", type="password")
                if st.form_submit_button("Save Delivery Password", type="primary"):
                    rc, rres = api_call("post", f"/api/admin/delivery-partners/{tgt['id']}/reset-password", json_data={"password": npw})
                    if rc == 200:
                        st.session_state["admin_reset_delivery_target"] = None
                        st.rerun()
                    else:
                        st.error(rres.get("error", "Failed to reset password."))

    # 5. Audit Logs
    with atabs[4]:
        if not audit_logs:
            st.info("No administrative audit entries yet.")
        else:
            st.dataframe(audit_logs, use_container_width=True)


# ---------------------------------------------------------------------------
# 9. Main Router
# ---------------------------------------------------------------------------
portal = st.session_state.get("portal", "landing")
if portal == "customer":
    render_customer_portal()
elif portal == "pharmacy":
    render_pharmacy_portal()
elif portal == "delivery":
    render_delivery_portal()
elif portal == "admin":
    render_admin_portal()
else:
    render_landing_page()
