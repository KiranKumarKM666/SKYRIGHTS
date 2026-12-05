"""Security helpers: scrypt password hashing, HMAC-signed sessions, RBAC, and rate limiting."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import defaultdict, deque
from typing import Any

from fastapi import Cookie, Header, HTTPException, Request, status

from .config import SESSION_SECRET, SESSION_TTL_SECONDS

VALID_ROLES = ("resident", "operator", "authority", "presenter")


def hash_password(password: str) -> str:
    """Hash a password using memory-hard scrypt (OWASP-approved when Argon2id isn't bundled)."""
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt$16384$8$1${base64.b64encode(salt).decode()}${base64.b64encode(digest).decode()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify scrypt password hash in constant time."""
    try:
        scheme, n_s, r_s, p_s, salt_b64, digest_b64 = stored_hash.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def create_session_token(user_id: str, role: str, name: str, neighborhood_id: str) -> str:
    """Issue an HMAC-SHA256 signed session payload."""
    payload = {
        "uid": user_id,
        "role": role,
        "name": name,
        "nb": neighborhood_id,
        "exp": int(time.time()) + SESSION_TTL_SECONDS,
        "jti": secrets.token_hex(8),
    }
    raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8")).decode()
    sig = hmac.new(SESSION_SECRET.encode("utf-8"), raw.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{raw}.{sig}"


def decode_session_token(token: str) -> dict[str, Any] | None:
    """Verify HMAC signature and expiry of a session token."""
    try:
        raw, sig = token.split(".", 1)
        expected = hmac.new(
            SESSION_SECRET.encode("utf-8"), raw.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        padded = raw + "=" * (-len(raw) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        if data.get("role") not in VALID_ROLES:
            return None
        return data
    except Exception:
        return None


def get_optional_user(
    sr_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
) -> dict[str, Any] | None:
    """Resolve authenticated user from HttpOnly cookie or Bearer header."""
    token = sr_session
    if not token and authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    if not token:
        return None
    return decode_session_token(token)


def require_roles(*roles: str):
    """FastAPI dependency enforcing authenticated role membership (fail closed)."""

    def _dep(
        sr_session: str | None = Cookie(default=None),
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        user = get_optional_user(sr_session=sr_session, authorization=authorization)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required",
            )
        if roles and user["role"] not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Role not permitted",
            )
        return user

    return _dep


class SlidingWindowLimiter:
    """Bounded per-key sliding-window rate limiter (Part N14)."""

    def __init__(self, max_calls: int, window_seconds: int) -> None:
        self.max_calls = max_calls
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> None:
        now = time.time()
        q = self._hits[key]
        cutoff = now - self.window_seconds
        while q and q[0] < cutoff:
            q.popleft()
        if len(q) >= self.max_calls:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Rate limit exceeded; retry shortly",
                headers={"Retry-After": str(self.window_seconds)},
            )
        q.append(now)


login_limiter = SlidingWindowLimiter(max_calls=30, window_seconds=60)
tracker_limiter = SlidingWindowLimiter(max_calls=120, window_seconds=60)
copilot_limiter = SlidingWindowLimiter(max_calls=30, window_seconds=60)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"
