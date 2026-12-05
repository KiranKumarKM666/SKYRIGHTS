"""Application settings and BITM Ballari campus constants."""

from __future__ import annotations

import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv_if_present() -> None:
    env_file = BASE_DIR / ".env"
    if not env_file.is_file():
        return
    for raw_line in env_file.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        os.environ.setdefault(key.strip(), val.strip())


_load_dotenv_if_present()

DB_PATH = Path(os.getenv("SKYRIGHTS_DB_PATH", str(BASE_DIR / "data" / "skyrights.db")))
if not DB_PATH.is_absolute():
    DB_PATH = BASE_DIR / DB_PATH

# Ephemeral runtime secret when SKYRIGHTS_SESSION_SECRET is not set (never a static hardcoded string)
_raw_secret = os.getenv("SKYRIGHTS_SESSION_SECRET", "").strip()
SESSION_SECRET = (
    _raw_secret
    if _raw_secret and _raw_secret != "replace-with-32-byte-random-secret"
    else secrets.token_hex(32)
)

ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "SKYRIGHTS_ALLOWED_ORIGINS",
        "http://127.0.0.1:5173,http://localhost:5173",
    ).split(",")
    if o.strip()
]
_render_url = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
if _render_url and _render_url not in ALLOWED_ORIGINS:
    ALLOWED_ORIGINS.append(_render_url)

DEMO_MODE = os.getenv("SKYRIGHTS_DEMO_MODE", "true").lower() == "true"
WEATHER_ENABLED = os.getenv("SKYRIGHTS_WEATHER_ENABLED", "true").lower() == "true"
LLM_API_KEY = os.getenv("LLM_API_KEY", "").strip()
LLM_MODEL = os.getenv("LLM_MODEL", "claude-3-5-haiku-latest").strip()

BITM_CENTER = {
    "name": "Ballari Institute of Technology & Management (BITM)",
    "campus": "Jnana Gangotri Campus, Hospet Road, Ballari, Karnataka",
    "lat": 15.1683,
    "lon": 76.8504,
    "elevation_m": 473.0,
}

SESSION_TTL_SECONDS = 8 * 3600
STALE_TELEMETRY_MS = 5000
MAX_BODY_BYTES = 64 * 1024
