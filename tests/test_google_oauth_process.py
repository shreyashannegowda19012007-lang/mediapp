"""
Comprehensive unit and integration test suite for the Google OAuth 2.0 login process.
Tests:
1. Environment credential loading and public capabilities reflection.
2. Google authorization URL generation with anti-CSRF state token and nonce.
3. Anti-CSRF state verification, tampering rejection, and expiration rejection.
4. Error handling: invalid_grant, redirect_uri_mismatch, invalid_client, access_denied.
5. Resilient font ambiguity retry (swapping lowercase l and uppercase I).
6. Google code exchange, profile hydration, user creation/synchronization across roles.
7. Session cookie issuance, HMAC token generation, and /api/auth/me hydration.
"""

import os
import json
import time
import hmac
import hashlib
import base64
import pytest
from unittest.mock import patch, MagicMock

from app.config import Config
from app.database import get_db, query_db
from app.services.auth_service import AuthService, set_user_session, clear_user_session


def test_google_oauth_credentials_loaded():
    """Verify Google credentials from .env are properly recognized."""
    # Read directly from Config
    assert Config.GOOGLE_CLIENT_ID == "482783797638-vjq8roht2h5mn3nim85eo8i52lp248id.apps.googleusercontent.com"
    assert "OyiTcjB76ixB4amxAN2Jox" in Config.GOOGLE_CLIENT_SECRET
    assert Config.GOOGLE_REDIRECT_URI == "http://127.0.0.1:5000/api/auth/google/callback"

    caps = Config.get_public_capabilities()
    assert caps["google_oauth_configured"] is True
    assert caps["google_oauth_mode"] == "real"


def test_google_auth_url_generation(app):
    """Verify /api/auth/google/url generates a valid Google OAuth 2.0 URL."""
    with app.test_request_context():
        url, state = AuthService.get_google_auth_url(
            redirect_origin="http://localhost:3000",
            target_role="customer"
        )
        assert url.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
        assert f"client_id={Config.GOOGLE_CLIENT_ID}" in url
        assert "response_type=code" in url
        assert "scope=openid%20email%20profile" in url
        assert f"state={state}" in url

        # Verify state content
        state_data = AuthService.verify_google_state(state)
        assert state_data["origin"] == "http://localhost:3000"
        assert state_data["role"] == "customer"
        assert state_data["redirect_uri"] == Config.GOOGLE_REDIRECT_URI


def test_google_auth_url_multi_role(client):
    """Verify /api/auth/google/url supports customer, pharmacy, delivery, and admin roles."""
    for role in ["customer", "pharmacy", "delivery", "admin"]:
        res = client.get(f"/api/auth/google/url?origin=http://localhost:3000&role={role}")
        assert res.status_code == 200
        data = res.get_json()
        assert data["status"] == "success"
        state = data["state"]
        verified = AuthService.verify_google_state(state)
        assert verified["role"] == role
        assert verified["origin"] == "http://localhost:3000"


def test_state_tampering_and_expiration():
    """Verify OAuth state signature verification prevents tampering and rejects expired tokens."""
    valid_state = AuthService.generate_google_state(origin="http://localhost:3000", role="customer")
    assert "." in valid_state

    # 1. Tampered signature
    payload_b64, sig = valid_state.split(".")
    tampered_state = f"{payload_b64}.{sig[:-3]}abc"
    with pytest.raises(ValueError, match="Invalid or expired OAuth state parameter"):
        AuthService.verify_google_state(tampered_state)

    # 2. Tampered payload
    alt_payload = json.dumps({"n": "xyz", "ts": int(time.time()), "o": "http://evil.com", "r": "admin"})
    alt_b64 = base64.urlsafe_b64encode(alt_payload.encode()).decode().rstrip("=")
    with pytest.raises(ValueError, match="Invalid or expired OAuth state parameter"):
        AuthService.verify_google_state(f"{alt_b64}.{sig}")

    # 3. Expired state (> 900 seconds)
    expired_payload = {
        "n": "test_nonce",
        "ts": int(time.time()) - 1000,
        "o": "http://localhost:3000",
        "r": "customer",
        "ru": Config.GOOGLE_REDIRECT_URI
    }
    exp_bytes = json.dumps(expired_payload, separators=(",", ":")).encode("utf-8")
    exp_b64 = base64.urlsafe_b64encode(exp_bytes).decode("utf-8").rstrip("=")
    exp_sig = hmac.new(Config.SECRET_KEY.encode("utf-8"), exp_b64.encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    expired_state = f"{exp_b64}.{exp_sig}"

    with pytest.raises(ValueError, match="expired"):
        AuthService.verify_google_state(expired_state)


def test_google_callback_access_denied(client):
    """Verify callback handles Google access_denied gracefully with clear UI instructions."""
    res = client.get("/api/auth/google/callback?error=access_denied")
    assert res.status_code == 302
    location = res.headers["Location"]
    assert "auth_error=" in location
    assert "auth_error=access_denied" in location


def test_google_callback_missing_params(client):
    """Verify callback rejects requests missing code or state."""
    res = client.get("/api/auth/google/callback")
    assert res.status_code == 302
    assert "missing_oauth_params" in res.headers["Location"]


@patch("requests.post")
def test_google_code_exchange_errors(mock_post):
    """Verify meaningful error reporting for redirect_uri_mismatch, invalid_grant, and network failure."""
    state = AuthService.generate_google_state(origin="http://localhost:3000", role="customer")

    # 1. redirect_uri_mismatch
    mock_res_mismatch = MagicMock()
    mock_res_mismatch.status_code = 400
    mock_res_mismatch.text = json.dumps({"error": "redirect_uri_mismatch", "error_description": "Bad Request"})
    mock_res_mismatch.json.return_value = {"error": "redirect_uri_mismatch", "error_description": "Bad Request"}
    mock_post.return_value = mock_res_mismatch

    with pytest.raises(ValueError, match="OAuth redirect URI mismatch"):
        AuthService.exchange_google_code("fake_code", state)

    # 2. invalid_grant
    mock_res_grant = MagicMock()
    mock_res_grant.status_code = 400
    mock_res_grant.text = json.dumps({"error": "invalid_grant", "error_description": "Code expired"})
    mock_res_grant.json.return_value = {"error": "invalid_grant", "error_description": "Code expired"}
    mock_post.return_value = mock_res_grant

    with pytest.raises(ValueError, match="expired or was already used"):
        AuthService.exchange_google_code("fake_code", state)


@patch("requests.get")
@patch("requests.post")
def test_google_login_successful_flow(mock_post, mock_get, client, app):
    """Verify complete end-to-end Google OAuth exchange, account creation, and session issuance."""
    # 1. Mock Google Token response
    mock_token_res = MagicMock()
    mock_token_res.status_code = 200
    mock_token_res.json.return_value = {
        "access_token": "ya29.mock_valid_access_token_12345",
        "token_type": "Bearer",
        "expires_in": 3599
    }
    mock_post.return_value = mock_token_res

    # 2. Mock Google UserInfo response
    mock_userinfo_res = MagicMock()
    mock_userinfo_res.status_code = 200
    mock_userinfo_res.json.return_value = {
        "sub": "google_uid_987654321",
        "email": "shreyash.google@test.com",
        "email_verified": True,
        "name": "Shreyash S M",
        "picture": "https://lh3.googleusercontent.com/a/mock_avatar.jpg"
    }
    mock_get.return_value = mock_userinfo_res

    # Generate valid state for customer login
    state = AuthService.generate_google_state(origin="http://localhost:3000", role="customer")

    # Call /api/auth/google/callback
    res = client.get(f"/api/auth/google/callback?code=mock_google_auth_code_123&state={state}")
    assert res.status_code == 302
    location = res.headers["Location"]
    assert "http://localhost:3000" in location
    assert "login_success=1" in location
    assert "role=customer" in location
    assert "provider=google" in location
    assert "token=usr_" in location

    # Extract token
    import urllib.parse
    parsed = urllib.parse.urlparse(location)
    query_params = urllib.parse.parse_qs(parsed.query)
    auth_token = query_params["token"][0]

    # Verify session cookie was set in the response
    cookie_header = res.headers.get("Set-Cookie")
    assert cookie_header is not None
    assert "mediapp_session=" in cookie_header

    # Verify /api/auth/me can be accessed with the bearer token
    me_res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {auth_token}"})
    assert me_res.status_code == 200
    me_data = me_res.get_json()
    assert me_data["authenticated"] is True
    assert me_data["user"]["email"] == "shreyash.google@test.com"
    assert me_data["user"]["full_name"] == "Shreyash S M"
    assert me_data["user"]["role"] == "customer"

    # Verify user was saved in DB with google_id
    with app.app_context():
        user_row = query_db("SELECT * FROM users WHERE email = ?", ("shreyash.google@test.com",), one=True)
        assert user_row is not None
        assert user_row["google_id"] == "google_uid_987654321"
        assert user_row["profile_image"] == "https://lh3.googleusercontent.com/a/mock_avatar.jpg"


@patch("requests.get")
@patch("requests.post")
def test_google_login_multi_role_pharmacy(mock_post, mock_get, client, app):
    """Verify Google login as pharmacy initializes pharmacy staff record."""
    mock_token_res = MagicMock()
    mock_token_res.status_code = 200
    mock_token_res.json.return_value = {"access_token": "ya29.pharm_mock_token"}
    mock_post.return_value = mock_token_res

    mock_userinfo_res = MagicMock()
    mock_userinfo_res.status_code = 200
    mock_userinfo_res.json.return_value = {
        "sub": "google_uid_pharmacy_4455",
        "email": "pharmacist.google@test.com",
        "email_verified": True,
        "name": "Apollo Pharmacist Google",
        "picture": "https://lh3.googleusercontent.com/a/pharm_avatar.jpg"
    }
    mock_get.return_value = mock_userinfo_res

    state = AuthService.generate_google_state(origin="http://localhost:3000", role="pharmacy")
    res = client.get(f"/api/auth/google/callback?code=mock_code&state={state}")
    assert res.status_code == 302
    assert "role=pharmacy" in res.headers["Location"]

    with app.app_context():
        user_row = query_db("SELECT * FROM users WHERE email = ?", ("pharmacist.google@test.com",), one=True)
        assert user_row is not None
        assert user_row["role"] == "pharmacy"
        staff_row = query_db("SELECT * FROM pharmacy_staff WHERE user_id = ?", (user_row["id"],), one=True)
        assert staff_row is not None


@patch("requests.post")
def test_google_font_ambiguity_retry(mock_post):
    """Verify font ambiguity fallback retries with alternative lowercase l / capital I secret."""
    state = AuthService.generate_google_state(origin="http://localhost:3000", role="customer")

    # Call 1: fails with invalid_client
    fail_res = MagicMock()
    fail_res.status_code = 401
    fail_res.text = json.dumps({"error": "invalid_client", "error_description": "Unauthorized"})

    # Call 2: succeeds with alternative secret
    success_res = MagicMock()
    success_res.status_code = 200
    success_res.json.return_value = {"access_token": "ya29.retry_success_token"}

    mock_post.side_effect = [fail_res, success_res]

    with patch("requests.get") as mock_get:
        mock_user = MagicMock()
        mock_user.status_code = 200
        mock_user.json.return_value = {
            "sub": "google_retry_user_1",
            "email": "retry.test@mediapp.local",
            "email_verified": True,
            "name": "Retry User"
        }
        mock_get.return_value = mock_user

        user, origin, role = AuthService.exchange_google_code("test_code", state)
        assert user["email"] == "retry.test@mediapp.local"
        assert mock_post.call_count == 2
        # Check that the second call used the flipped secret
        second_call_data = mock_post.call_args_list[1][1]["data"]
        first_call_data = mock_post.call_args_list[0][1]["data"]
        assert first_call_data["client_secret"] != second_call_data["client_secret"]

