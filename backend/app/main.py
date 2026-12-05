"""SkyRights 3.0 FastAPI backend: SQLite persistence, RBAC, atomic reservations, and 1 Hz WebSocket telemetry."""

from __future__ import annotations

import asyncio
import json
import secrets
import sqlite3
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import ALLOWED_ORIGINS, BASE_DIR, BITM_CENTER, DEMO_MODE
from .database import get_connection, immediate_tx, init_and_seed
from .routing import compute_priority_score, interpolate_path, path_intersects_zone, to_latlon, utc_iso_now
from .security import (
    VALID_ROLES,
    client_ip,
    copilot_limiter,
    create_session_token,
    decode_session_token,
    get_optional_user,
    login_limiter,
    require_roles,
    tracker_limiter,
)
from .services import (
    _append_audit,
    _get_policy,
    _row_to_mission,
    _row_to_zone,
    build_state_snapshot,
    fetch_bitm_weather,
    grounded_copilot_answer,
    run_assessment_on_mission,
    tick_simulation,
)

# Single-process shared SQLite connection & WebSocket subscriber registry
# shortcut: single SQLite connection + in-process WS set for hackathon demo; swap for Postgres + Redis pub/sub on multi-worker deploy
_db: sqlite3.Connection | None = None
_ws_clients: set[WebSocket] = set()


def get_db() -> sqlite3.Connection:
    global _db
    if _db is None:
        _db = get_connection()
        init_and_seed(_db)
    return _db


async def _simulation_loop() -> None:
    while True:
        await asyncio.sleep(1.0)
        try:
            conn = get_db()
            updates = tick_simulation(conn)
            if updates and _ws_clients:
                payload = json.dumps({"type": "telemetry_batch", "updates": updates, "now": int(time.time() * 1000)})
                stale: list[WebSocket] = []
                for ws in list(_ws_clients):
                    try:
                        await ws.send_text(payload)
                    except Exception:
                        stale.append(ws)
                for ws in stale:
                    _ws_clients.discard(ws)
        except asyncio.CancelledError:
            raise
        except Exception:
            # Keep background loop alive; state errors are isolated
            await asyncio.sleep(1.0)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    conn = get_db()
    init_and_seed(conn)
    task = asyncio.create_task(_simulation_loop())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        if _db is not None:
            _db.close()


app = FastAPI(
    title="SkyRights 3.0 API (Simulation)",
    version="3.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.middleware("http")
async def security_headers_and_request_id(request: Request, call_next):
    req_id = str(uuid.uuid4())
    request.state.request_id = req_id
    response = await call_next(request)
    response.headers["X-Request-ID"] = req_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "DENY"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(HTTPException)
async def http_exc_handler(request: Request, exc: HTTPException):
    req_id = getattr(request.state, "request_id", str(uuid.uuid4()))
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "code": exc.status_code,
            "message": str(exc.detail),
            "details": None,
            "request_id": req_id,
        },
        headers=exc.headers or {},
    )


@app.exception_handler(RequestValidationError)
async def validation_exc_handler(request: Request, exc: RequestValidationError):
    req_id = getattr(request.state, "request_id", str(uuid.uuid4()))
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={
            "code": 422,
            "message": "Invalid request payload",
            "details": [{"loc": e["loc"], "msg": e["msg"]} for e in exc.errors()],
            "request_id": req_id,
        },
    )


@app.exception_handler(Exception)
async def unhandled_exc_handler(request: Request, _exc: Exception):
    req_id = getattr(request.state, "request_id", str(uuid.uuid4()))
    return JSONResponse(
        status_code=500,
        content={
            "code": 500,
            "message": "Internal service error",
            "details": None,
            "request_id": req_id,
        },
    )


# --- Pydantic Schemas ---
class LoginBody(BaseModel):
    role: Literal["resident", "operator", "authority", "presenter"]


class DroneCreateBody(BaseModel):
    id: str = Field(..., min_length=2, max_length=32)
    name: str = Field(default="", max_length=64)
    limit: float = Field(..., gt=0, le=100)
    model: str = Field(default="Civic Multi-Rotor", max_length=64)
    weightKg: float = Field(default=3.5, gt=0, le=100)
    enduranceMin: int = Field(default=35, gt=0, le=240)


class MissionCreateBody(BaseModel):
    purpose: str = Field(..., min_length=1, max_length=160)
    droneId: str = Field(..., min_length=2, max_length=32)
    urgency: Literal["commercial", "medical", "survey", "inspection"] = "commercial"
    payload: float = Field(..., ge=0, le=100)
    origin: str = Field(default="BITM Admin Gate Pad", max_length=100)
    destination: str = Field(default="Porthole Hostel East", max_length=100)
    timeWindow: str = Field(default="18:00–18:30", max_length=40)
    evidenceRef: str = Field(default="", max_length=80)
    cameraRequired: bool = False
    altitudeBand: Literal["60m", "90m", "110m"] = "90m"


class PathSelectBody(BaseModel):
    pathId: Literal["A", "B", "C"]


class AltitudeSelectBody(BaseModel):
    altitudeBand: Literal["60m", "90m", "110m"]


class AcceptBody(BaseModel):
    chosenPath: Literal["A", "B", "C"] | None = None


class PolicyUpdateBody(BaseModel):
    capacity: int | None = Field(default=None, ge=0, le=500)
    quiet: str | None = Field(default=None, min_length=3, max_length=40)
    noiseTolerance: Literal["Strict", "Balanced", "Permissive"] | None = None
    cameraPolicy: Literal["Transit-only blur", "No residential recording", "Authorized audit only"] | None = None


class PreferenceBody(BaseModel):
    note: str = Field(default="", max_length=300)
    neighborhoodId: str = Field(default="nb-bitm-core", max_length=40)
    quietHoursPref: str = Field(default="22:00-06:00", max_length=40)
    noiseTolerance: Literal["Strict", "Balanced", "Permissive"] = "Strict"
    cameraRule: str = Field(default="Transit-only blur", max_length=80)


class ZoneToggleBody(BaseModel):
    active: bool


class ComplaintCreateBody(BaseModel):
    neighborhoodId: str = Field(default="nb-bitm-core", max_length=40)
    category: Literal["Noise", "Privacy / Camera", "Low Altitude", "Safety / Deviation"]
    occurredAt: str = Field(default="Just now", max_length=60)
    area: str = Field(..., min_length=1, max_length=120)
    description: str = Field(..., min_length=1, max_length=500)


class ComplaintReviewBody(BaseModel):
    status: Literal["SUBMITTED", "UNDER_REVIEW", "RESOLVED", "DISMISSED"]
    resolutionNote: str = Field(..., min_length=1, max_length=300)


class ConsentBody(BaseModel):
    granted: bool


class TrackerLocationBody(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)
    accuracyM: float | None = Field(default=None, ge=0, le=50000)


class CopilotQueryBody(BaseModel):
    query: str = Field(..., min_length=1, max_length=400)


class DemoFlagBody(BaseModel):
    enabled: bool = True


# --- Helpers ---
def _get_mission_for_user(conn: sqlite3.Connection, mission_id: str, user: dict[str, Any]) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM missions WHERE id=?", (mission_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Mission not available")
    m = _row_to_mission(row)
    if user["role"] == "operator" and m["owner"] != user["uid"]:
        raise HTTPException(status_code=404, detail="Mission not available")
    return m


def _queue_ordered(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM missions WHERE status='ACCEPTED_CONDITIONS' ORDER BY seq").fetchall()
    missions = [_row_to_mission(r) for r in rows]
    missions.sort(key=lambda m: ((0 if m["urgency"] == "medical" and m["verified"] else 1) * 1_000_000) + m["seq"])
    return missions


# --- Public Health & Auth ---
@app.get("/api/v1/health")
def health():
    conn = get_db()
    conn.execute("SELECT 1").fetchone()
    return {
        "status": "ok",
        "service": "skyrights-backend",
        "mode": "SIMULATION",
        "location": BITM_CENTER,
        "demoMode": DEMO_MODE,
    }


@app.post("/api/v1/auth/login")
def login(body: LoginBody, request: Request, response: Response):
    login_limiter.check(client_ip(request))
    if body.role not in VALID_ROLES:
        raise HTTPException(status_code=422, detail="Invalid role")
    conn = get_db()
    row = conn.execute("SELECT * FROM users WHERE role=? AND active=1 LIMIT 1", (body.role,)).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail="Invalid credentials")

    token = create_session_token(row["id"], row["role"], row["name"], row["neighborhood_id"])
    with immediate_tx(conn):
        pol = _get_policy(conn)
        _append_audit(conn, row["id"], row["id"], "SESSION_STARTED", f"Signed in as {row['role']}", pol["version"])

    is_https = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    response.set_cookie(
        key="sr_session",
        value=token,
        httponly=True,
        secure=is_https,
        samesite="lax",
        path="/",
        max_age=8 * 3600,
    )
    user = {"uid": row["id"], "role": row["role"], "name": row["name"], "nb": row["neighborhood_id"]}
    return {"token": token, "state": build_state_snapshot(conn, user)}


@app.post("/api/v1/auth/logout")
def logout(response: Response, user: dict[str, Any] | None = Depends(get_optional_user)):
    conn = get_db()
    if user:
        with immediate_tx(conn):
            pol = _get_policy(conn)
            _append_audit(conn, user["uid"], user["uid"], "SESSION_ENDED", user["role"], pol["version"])
    response.delete_cookie("sr_session", path="/")
    return {"state": build_state_snapshot(conn, None)}


@app.get("/api/v1/me")
def me(user: dict[str, Any] | None = Depends(get_optional_user)):
    if not user:
        return {"user": None}
    return {"user": {"id": user["uid"], "name": user["name"], "role": user["role"], "neighborhoodId": user["nb"]}}


@app.get("/api/v1/state")
def get_state(user: dict[str, Any] | None = Depends(get_optional_user)):
    return build_state_snapshot(get_db(), user)


# --- Fleet ---
@app.post("/api/v1/drones", status_code=201)
def add_drone(body: DroneCreateBody, user: dict[str, Any] = Depends(require_roles("operator"))):
    conn = get_db()
    clean_id = body.id.strip()
    if not clean_id or body.limit <= 0:
        raise HTTPException(status_code=422, detail="ID and positive payload limit required")
    with immediate_tx(conn):
        if conn.execute("SELECT 1 FROM drones WHERE id=?", (clean_id,)).fetchone():
            raise HTTPException(status_code=409, detail="Duplicate drone ID")
        conn.execute(
            """INSERT INTO drones(id, owner, name, model, weight_kg, payload_limit, endurance_min, battery_pct, source)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                clean_id,
                user["uid"],
                body.name.strip() or clean_id,
                body.model.strip() or "Civic Multi-Rotor",
                body.weightKg,
                body.limit,
                body.enduranceMin,
                95,
                "SIMULATED",
            ),
        )
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], clean_id, "DRONE_REGISTERED", f"{clean_id} (limit {body.limit} kg)", pol["version"])
    return build_state_snapshot(conn, user)


# --- Missions & Allocation ---
@app.post("/api/v1/missions", status_code=201)
def create_mission(body: MissionCreateBody, user: dict[str, Any] = Depends(require_roles("operator"))):
    conn = get_db()
    purpose = body.purpose.strip()
    with immediate_tx(conn):
        dr = conn.execute("SELECT * FROM drones WHERE id=?", (body.droneId,)).fetchone()
        if not purpose or not dr:
            raise HTTPException(status_code=422, detail="Purpose and a registered drone are required")
        if body.payload > dr["payload_limit"]:
            raise HTTPException(
                status_code=422,
                detail=f"Payload exceeds declared limit ({dr['payload_limit']} kg)",
            )
        dup = conn.execute(
            "SELECT 1 FROM missions WHERE owner=? AND purpose=? AND drone_id=? AND status!='CANCELLED'",
            (user["uid"], purpose, body.droneId),
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="Duplicate submission")

        seq_row = conn.execute("SELECT value FROM sim_meta WHERE key='mission_seq'").fetchone()
        next_seq = (int(seq_row["value"]) if seq_row else 1) + 1
        conn.execute("INSERT OR REPLACE INTO sim_meta(key, value) VALUES('mission_seq', ?)", (str(next_seq),))
        mid = f"M-{next_seq:03d}"

        op_count = conn.execute("SELECT COUNT(*) FROM missions WHERE owner=?", (user["uid"],)).fetchone()[0] + 1
        p_score = compute_priority_score(body.urgency, False, 2, op_count)

        conn.execute(
            """INSERT INTO missions(
                id, seq, owner, purpose, drone_id, origin, destination, time_window,
                urgency, verified, evidence_ref, camera_required, payload, impact,
                version, path_id, altitude_band, status, accepted, reserved, progress,
                deviation_flagged, priority_score, result_json
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                mid,
                next_seq,
                user["uid"],
                purpose,
                body.droneId,
                body.origin.strip() or "BITM Admin Gate Pad",
                body.destination.strip() or "Porthole Hostel East",
                body.timeWindow.strip() or "18:00–18:30",
                body.urgency,
                0,
                body.evidenceRef.strip(),
                1 if body.cameraRequired else 0,
                body.payload,
                2,
                1,
                "A",
                body.altitudeBand,
                "SUBMITTED",
                0,
                0,
                0.0,
                0,
                p_score,
                None,
            ),
        )
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], mid, "MISSION_SUBMITTED", f"{body.urgency} (urgency unverified)", pol["version"])
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/assess")
def assess_mission(mission_id: str, user: dict[str, Any] = Depends(require_roles("operator", "authority"))):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        if m["status"] in ("RESERVED", "SIM_ACTIVE", "COMPLETED", "CANCELLED"):
            raise HTTPException(status_code=409, detail="Mission no longer assessable")
        res = run_assessment_on_mission(conn, mission_id, int(time.time() * 1000))
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            mission_id,
            "ASSESSED",
            f"{res['check']} {','.join(res['reasons']) or 'CLEAR'}",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/path")
def select_path(mission_id: str, body: PathSelectBody, user: dict[str, Any] = Depends(require_roles("operator"))):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        if m["status"] in ("RESERVED", "SIM_ACTIVE", "COMPLETED", "CANCELLED"):
            raise HTTPException(status_code=409, detail="Cannot change path after reservation")
        new_ver = m["version"] + 1
        conn.execute(
            "UPDATE missions SET path_id=?, version=?, accepted=0, result_json=NULL, status='REVIEW_REQUIRED' WHERE id=?",
            (body.pathId, new_ver, mission_id),
        )
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            mission_id,
            "MISSION_PATH_CHANGED",
            f"path {body.pathId}, v{new_ver} (re-assessment required)",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/altitude")
def select_altitude(
    mission_id: str, body: AltitudeSelectBody, user: dict[str, Any] = Depends(require_roles("operator"))
):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        if m["status"] in ("RESERVED", "SIM_ACTIVE", "COMPLETED", "CANCELLED"):
            raise HTTPException(status_code=409, detail="Cannot change altitude profile after reservation")
        new_ver = m["version"] + 1
        conn.execute(
            "UPDATE missions SET altitude_band=?, version=?, accepted=0, result_json=NULL, status='REVIEW_REQUIRED' WHERE id=?",
            (body.altitudeBand, new_ver, mission_id),
        )
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            mission_id,
            "ALTITUDE_PROFILE_CHANGED",
            f"profile {body.altitudeBand}, v{new_ver} (re-assessment required)",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/accept")
def accept_conditions(
    mission_id: str,
    body: AcceptBody = AcceptBody(),
    user: dict[str, Any] = Depends(require_roles("operator")),
):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        res = m.get("result")
        if not res or res["version"] != m["version"]:
            raise HTTPException(status_code=409, detail="Assessment stale: run checks again")
        if res["check"] == "UNKNOWN":
            raise HTTPException(status_code=409, detail="Unknown data state cannot be accepted: resolve stale sources first")

        path_id = m["pathId"]
        ver = m["version"]
        if res["check"] == "BLOCKED":
            zones = [_row_to_zone(r) for r in conn.execute("SELECT * FROM zones").fetchall()]
            active_zones = [z for z in zones if z["active"]]
            chosen = body.chosenPath
            if not chosen:
                for cand in ("B", "C"):
                    if cand != path_id and not any(path_intersects_zone(cand, True, z["rect"]) for z in active_zones):
                        chosen = cand
                        break
            if not chosen:
                raise HTTPException(status_code=422, detail="No prepared alternative: manual review")
            path_id = chosen
            ver += 1

        conn.execute("UPDATE missions SET path_id=?, version=?, accepted=1 WHERE id=?", (path_id, ver, mission_id))
        recheck = run_assessment_on_mission(conn, mission_id, int(time.time() * 1000))
        if recheck["check"] != "PASS":
            raise HTTPException(status_code=409, detail="Recheck still blocked")

        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            mission_id,
            "CONDITIONS_ACCEPTED",
            f"path {path_id}, alt {m['altitudeBand']}, v{ver}",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/verify")
def verify_urgency(mission_id: str, user: dict[str, Any] = Depends(require_roles("authority"))):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        op_count = conn.execute("SELECT COUNT(*) FROM missions WHERE owner=?", (m["owner"],)).fetchone()[0]
        p_score = compute_priority_score(m["urgency"], True, m["impact"], op_count)
        conn.execute("UPDATE missions SET verified=1, priority_score=? WHERE id=?", (p_score, mission_id))
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], mission_id, "URGENCY_VERIFIED", f"{mission_id} verified by authority", pol["version"])
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/reserve")
def reserve_mission(mission_id: str, user: dict[str, Any] = Depends(require_roles("authority"))):
    conn = get_db()
    defer_reason = ""
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        res = m.get("result")
        if m["status"] != "ACCEPTED_CONDITIONS" or not res or res["check"] != "PASS" or res["version"] != m["version"]:
            raise HTTPException(status_code=409, detail="Not accepted, or assessment is stale")

        q = _queue_ordered(conn)
        if not q or q[0]["id"] != mission_id:
            head = q[0]["id"] if q else "earlier request"
            raise HTTPException(status_code=409, detail=f"Waiting behind {head} (priority, then waiting time)")

        pol = _get_policy(conn)
        active_for_op = conn.execute(
            "SELECT COUNT(*) FROM missions WHERE owner=? AND status IN ('RESERVED','SIM_ACTIVE')",
            (m["owner"],),
        ).fetchone()[0]

        if active_for_op >= pol["perOperatorCap"]:
            conn.execute("UPDATE missions SET status='DEFERRED' WHERE id=?", (mission_id,))
            _append_audit(conn, user["uid"], mission_id, "DEFERRED", "FAIR_SHARE_CAP", pol["version"])
            defer_reason = f"Fair-share cap reached ({active_for_op}/{pol['perOperatorCap']} active for operator)"
        elif pol["reserved"] + pol["consumed"] + m["impact"] > pol["capacity"]:
            conn.execute("UPDATE missions SET status='DEFERRED' WHERE id=?", (mission_id,))
            _append_audit(conn, user["uid"], mission_id, "DEFERRED", "CAPACITY_FULL", pol["version"])
            defer_reason = f"Capacity full ({pol['reserved'] + pol['consumed']}/{pol['capacity']}); this {m['urgency']} request waits"
        else:
            conn.execute("UPDATE policies SET reserved=reserved+? WHERE id='active'", (m["impact"],))
            conn.execute("UPDATE missions SET reserved=1, status='RESERVED' WHERE id=?", (mission_id,))
            _append_audit(
                conn,
                user["uid"],
                mission_id,
                "DEMO_RESERVATION",
                f"Reserved {m['impact']} impact units for {mission_id}",
                pol["version"],
            )
    if defer_reason:
        raise HTTPException(status_code=409, detail=defer_reason)
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/start")
def start_mission(mission_id: str, user: dict[str, Any] = Depends(require_roles("operator"))):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        if m["status"] != "RESERVED":
            raise HTTPException(status_code=409, detail="Reserve first")
        px, py = interpolate_path(m["pathId"], 0.0)
        lat, lon = to_latlon((px, py))
        alt_m = float(int(m["altitudeBand"].replace("m", "")))
        ts_ms = int(time.time() * 1000)
        ts_iso = utc_iso_now()

        conn.execute("UPDATE missions SET status='SIM_ACTIVE', progress=0.0 WHERE id=?", (mission_id,))
        conn.execute(
            """INSERT INTO telemetry(drone_id, x, y, lat, lon, altitude_m, altitude_datum, accuracy_m, last_at_ms, seq, source)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(drone_id) DO UPDATE SET
                 x=excluded.x, y=excluded.y, lat=excluded.lat, lon=excluded.lon,
                 altitude_m=excluded.altitude_m, altitude_datum=excluded.altitude_datum,
                 accuracy_m=NULL, last_at_ms=excluded.last_at_ms, seq=0, source='SIMULATED'""",
            (m["droneId"], px, py, lat, lon, alt_m, "AGL_SIMULATED", None, ts_ms, 0, "SIMULATED"),
        )
        conn.execute(
            """INSERT INTO replay_frames(mission_id, seq, progress, x, y, lat, lon, altitude_m, timestamp, event)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (mission_id, 0, 0.0, px, py, lat, lon, alt_m, ts_iso, "SIM_STARTED"),
        )
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            mission_id,
            "SIM_STARTED",
            f"{mission_id} ({m['pathId']} @ {m['altitudeBand']})",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/missions/{mission_id}/cancel")
def cancel_mission(mission_id: str, user: dict[str, Any] = Depends(require_roles("operator", "authority"))):
    conn = get_db()
    with immediate_tx(conn):
        m = _get_mission_for_user(conn, mission_id, user)
        if m["status"] in ("COMPLETED", "CANCELLED"):
            raise HTTPException(status_code=409, detail="Already finished")
        if m["reserved"]:
            conn.execute("UPDATE policies SET reserved=MAX(0, reserved-?) WHERE id='active'", (m["impact"],))
        conn.execute("UPDATE missions SET reserved=0, status='CANCELLED' WHERE id=?", (mission_id,))
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], mission_id, "CANCELLED", "Reserved units released", pol["version"])
    return build_state_snapshot(conn, user)


# --- Community Governance & Airspace Zones ---
@app.post("/api/v1/preferences", status_code=201)
def submit_preference(body: PreferenceBody, user: dict[str, Any] = Depends(require_roles("resident"))):
    conn = get_db()
    with immediate_tx(conn):
        cnt = conn.execute("SELECT COUNT(*) FROM preferences").fetchone()[0] + 1
        pid = f"PREF-{cnt}"
        clean_note = body.note.strip() or "(policy preference submitted)"
        conn.execute(
            """INSERT INTO preferences(
                id, user_id, neighborhood_id, quiet_hours_pref, noise_tolerance, camera_rule, note, submitted_at
            ) VALUES(?,?,?,?,?,?,?,?)""",
            (
                pid,
                user["uid"],
                body.neighborhoodId,
                body.quietHoursPref,
                body.noiseTolerance,
                body.cameraRule,
                clean_note,
                utc_iso_now(),
            ),
        )
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], body.neighborhoodId, "PREFERENCE_SUBMITTED", clean_note, pol["version"])
    return build_state_snapshot(conn, user)


@app.put("/api/v1/neighborhoods/policy")
def update_policy(body: PolicyUpdateBody, user: dict[str, Any] = Depends(require_roles("authority"))):
    conn = get_db()
    with immediate_tx(conn):
        pol = _get_policy(conn)
        new_cap = body.capacity if body.capacity is not None else pol["capacity"]
        new_quiet = body.quiet.strip() if body.quiet and body.quiet.strip() else pol["quiet"]
        new_tol = body.noiseTolerance or pol["noiseTolerance"]
        new_cam = body.cameraPolicy or pol["cameraPolicy"]
        new_ver = pol["version"] + 1
        conn.execute(
            """UPDATE policies SET version=?, capacity=?, quiet=?, noise_tolerance=?, camera_policy=?, updated_at=?
               WHERE id='active'""",
            (new_ver, new_cap, new_quiet, new_tol, new_cam, utc_iso_now()),
        )
        _append_audit(
            conn,
            user["uid"],
            pol["neighborhoodId"],
            "POLICY_UPDATED",
            f"v{new_ver} · quiet {new_quiet} · {new_tol} · cap {new_cap}",
            new_ver,
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/zones/{zone_id}")
def toggle_zone(
    zone_id: str,
    body: ZoneToggleBody,
    user: dict[str, Any] = Depends(require_roles("authority", "presenter")),
):
    conn = get_db()
    with immediate_tx(conn):
        z_row = conn.execute("SELECT * FROM zones WHERE id=?", (zone_id,)).fetchone()
        if not z_row:
            raise HTTPException(status_code=404, detail="Zone not found")
        z = _row_to_zone(z_row)
        new_rev = z["revision"] + 1
        now_iso = utc_iso_now()
        valid_until = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat().replace("+00:00", "Z")
        conn.execute(
            "UPDATE zones SET active=?, revision=?, updated_at=?, valid_until=? WHERE id=?",
            (1 if body.active else 0, new_rev, now_iso, valid_until, zone_id),
        )
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            zone_id,
            "ZONE_ACTIVATED" if body.active else "ZONE_CLEARED",
            f"{zone_id} synthetic rev {new_rev}",
            pol["version"],
        )
        if body.active:
            rows = conn.execute(
                "SELECT * FROM missions WHERE status IN ('SUBMITTED','ELIGIBLE','ACCEPTED_CONDITIONS','RESERVED','SIM_ACTIVE')"
            ).fetchall()
            for r in rows:
                m = _row_to_mission(r)
                if path_intersects_zone(m["pathId"], True, z["rect"]):
                    flagged_res = {
                        "check": "BLOCKED",
                        "reasons": ["DEMO_ZONE_CONFLICT"],
                        "version": m["version"],
                        "zoneRevision": new_rev,
                        "policyVersion": pol["version"],
                        "assessedAt": now_iso,
                        "batteryFeasible": True,
                        "weatherStatus": "OK",
                    }
                    conn.execute(
                        "UPDATE missions SET result_json=?, status='REVIEW_REQUIRED' WHERE id=?",
                        (json.dumps(flagged_res), m["id"]),
                    )
                    _append_audit(conn, user["uid"], m["id"], "REVIEW_FLAGGED", f"{m['id']} intersects {zone_id}", pol["version"])
    return build_state_snapshot(conn, user)


# --- Complaints ---
@app.post("/api/v1/complaints", status_code=201)
def create_complaint(body: ComplaintCreateBody, user: dict[str, Any] = Depends(require_roles("resident"))):
    conn = get_db()
    with immediate_tx(conn):
        cnt = conn.execute("SELECT COUNT(*) FROM complaints").fetchone()[0] + 1
        cid = f"CMP-{cnt:03d}"
        cands = [
            r["id"]
            for r in conn.execute("SELECT id FROM missions WHERE status IN ('SIM_ACTIVE','COMPLETED','RESERVED')").fetchall()
        ]
        dupes = conn.execute(
            "SELECT id, duplicate_group_count FROM complaints WHERE neighborhood_id=? AND category=? AND status!='DISMISSED'",
            (body.neighborhoodId, body.category),
        ).fetchall()
        for d in dupes:
            conn.execute(
                "UPDATE complaints SET duplicate_group_count=? WHERE id=?",
                (d["duplicate_group_count"] + 1, d["id"]),
            )
        conn.execute(
            """INSERT INTO complaints(
                id, resident_id, neighborhood_id, category, occurred_at, area, description,
                status, candidate_missions_json, duplicate_group_count, resolution_note, reviewed_by, created_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cid,
                user["uid"],
                body.neighborhoodId,
                body.category,
                body.occurredAt.strip() or "Just now",
                body.area.strip(),
                body.description.strip(),
                "SUBMITTED",
                json.dumps(cands),
                len(dupes) + 1,
                "",
                None,
                utc_iso_now(),
            ),
        )
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], cid, "COMPLAINT_SUBMITTED", f"{body.category} in {body.area.strip()}", pol["version"])
    return build_state_snapshot(conn, user)


@app.patch("/api/v1/complaints/{complaint_id}")
def review_complaint(
    complaint_id: str,
    body: ComplaintReviewBody,
    user: dict[str, Any] = Depends(require_roles("authority")),
):
    conn = get_db()
    with immediate_tx(conn):
        row = conn.execute("SELECT 1 FROM complaints WHERE id=?", (complaint_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Complaint not found")
        conn.execute(
            "UPDATE complaints SET status=?, resolution_note=?, reviewed_by=? WHERE id=?",
            (body.status, body.resolutionNote.strip(), user["uid"], complaint_id),
        )
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], complaint_id, "COMPLAINT_REVIEWED", f"{complaint_id} -> {body.status}", pol["version"])
    return build_state_snapshot(conn, user)


# --- Consenting Mobile GPS Pairing ---
@app.post("/api/v1/drones/{drone_id}/pair", status_code=201)
def create_pairing(drone_id: str, user: dict[str, Any] = Depends(require_roles("operator"))):
    conn = get_db()
    with immediate_tx(conn):
        if not conn.execute("SELECT 1 FROM drones WHERE id=?", (drone_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Drone not found")
        pid = f"PAIR-{drone_id}-{secrets.token_hex(3).upper()}"
        now_ms = int(time.time() * 1000)
        conn.execute(
            """INSERT INTO pairings(
                id, drone_id, created_by, created_at_ms, expires_at_ms, revoked, consent_granted
            ) VALUES(?,?,?,?,?,?,?)""",
            (pid, drone_id, user["uid"], now_ms, now_ms + 5 * 60 * 1000, 0, 0),
        )
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], pid, "TRACKER_PAIRING_CREATED", f"Expires in 5m for {drone_id}", pol["version"])
    return {"pairingId": pid, "state": build_state_snapshot(conn, user)}


@app.post("/api/v1/tracker/{pairing_id}/consent")
def grant_tracker_consent(
    pairing_id: str,
    body: ConsentBody,
    user: dict[str, Any] | None = Depends(get_optional_user),
):
    conn = get_db()
    now_ms = int(time.time() * 1000)
    with immediate_tx(conn):
        row = conn.execute("SELECT * FROM pairings WHERE id=?", (pairing_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Pairing link not found or expired")
        if row["revoked"] or now_ms > row["expires_at_ms"]:
            raise HTTPException(status_code=403, detail="Pairing session expired or revoked")
        conn.execute("UPDATE pairings SET consent_granted=? WHERE id=?", (1 if body.granted else 0, pairing_id))
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"] if user else "tracker",
            pairing_id,
            "MOBILE_GPS_CONSENT_GRANTED" if body.granted else "MOBILE_GPS_SHARING_PAUSED",
            row["drone_id"],
            pol["version"],
        )
    return {"ok": True}


@app.post("/api/v1/tracker/{pairing_id}/location")
def push_tracker_location(pairing_id: str, body: TrackerLocationBody, request: Request):
    tracker_limiter.check(f"{client_ip(request)}:{pairing_id}")
    conn = get_db()
    now_ms = int(time.time() * 1000)
    with immediate_tx(conn):
        row = conn.execute("SELECT * FROM pairings WHERE id=?", (pairing_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Pairing link not found")
        if row["revoked"] or now_ms > row["expires_at_ms"]:
            raise HTTPException(status_code=403, detail="Pairing token expired or revoked")
        if not row["consent_granted"]:
            raise HTTPException(status_code=403, detail="Explicit location consent required")

        conn.execute(
            "UPDATE pairings SET last_lat=?, last_lon=?, last_accuracy_m=?, last_updated_at_ms=? WHERE id=?",
            (body.lat, body.lon, body.accuracyM, now_ms, pairing_id),
        )
        norm_x = max(5.0, min(95.0, 50.0 + (body.lon - BITM_CENTER["lon"]) / (0.000037 * 0.68)))
        norm_y = max(5.0, min(95.0, 50.0 - (body.lat - BITM_CENTER["lat"]) / (0.000036 * 0.56)))
        prev = conn.execute("SELECT seq FROM telemetry WHERE drone_id=?", (row["drone_id"],)).fetchone()
        next_seq = (prev["seq"] if prev else 0) + 1
        conn.execute(
            """INSERT INTO telemetry(drone_id, x, y, lat, lon, altitude_m, altitude_datum, accuracy_m, last_at_ms, seq, source)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(drone_id) DO UPDATE SET
                 x=excluded.x, y=excluded.y, lat=excluded.lat, lon=excluded.lon,
                 altitude_m=NULL, altitude_datum=NULL, accuracy_m=excluded.accuracy_m,
                 last_at_ms=excluded.last_at_ms, seq=excluded.seq, source='MOBILE_GPS'""",
            (
                row["drone_id"],
                norm_x,
                norm_y,
                round(body.lat, 5),
                round(body.lon, 5),
                None,  # TRD rule: smartphone altitude never treated as drone altitude
                None,
                body.accuracyM,
                now_ms,
                next_seq,
                "MOBILE_GPS",
            ),
        )
    return {"ok": True}


@app.post("/api/v1/pairings/{pairing_id}/revoke")
def revoke_pairing(pairing_id: str, user: dict[str, Any] = Depends(require_roles("operator", "authority"))):
    conn = get_db()
    with immediate_tx(conn):
        row = conn.execute("SELECT * FROM pairings WHERE id=?", (pairing_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Pairing not found")
        conn.execute("UPDATE pairings SET revoked=1, consent_granted=0 WHERE id=?", (pairing_id,))
        pol = _get_policy(conn)
        _append_audit(conn, user["uid"], pairing_id, "TRACKER_PAIRING_REVOKED", row["drone_id"], pol["version"])
    return build_state_snapshot(conn, user)


# --- Weather & Grounded Read-Only Copilot ---
@app.post("/api/v1/weather/refresh")
async def refresh_weather(user: dict[str, Any] | None = Depends(get_optional_user)):
    conn = get_db()
    weather = await fetch_bitm_weather(conn)
    return {"weather": weather, "state": build_state_snapshot(conn, user)}


@app.post("/api/v1/copilot/query")
async def copilot_query(
    body: CopilotQueryBody,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("resident", "operator", "authority", "presenter")),
):
    copilot_limiter.check(f"{client_ip(request)}:{user['uid']}")
    return await grounded_copilot_answer(get_db(), body.query)


# --- Presenter Demo Lab ---
def _ensure_demo_enabled() -> None:
    if not DEMO_MODE:
        raise HTTPException(status_code=403, detail="Demo endpoints disabled in non-demo deployment")


@app.post("/api/v1/demo/reset")
def demo_reset(user: dict[str, Any] = Depends(require_roles("presenter"))):
    _ensure_demo_enabled()
    conn = get_db()
    init_and_seed(conn, force_reset=True)
    return build_state_snapshot(conn, user)


@app.post("/api/v1/demo/conflict")
def demo_conflict(user: dict[str, Any] = Depends(require_roles("presenter"))):
    _ensure_demo_enabled()
    conn = get_db()
    with immediate_tx(conn):
        pol = _get_policy(conn)
        seq_row = conn.execute("SELECT value FROM sim_meta WHERE key='mission_seq'").fetchone()
        n = int(seq_row["value"]) if seq_row else 1
        conn.execute("INSERT OR REPLACE INTO sim_meta(key, value) VALUES('mission_seq', ?)", (str(n + 2),))
        now_iso = utc_iso_now()
        pass_res = json.dumps(
            {
                "check": "PASS",
                "reasons": [],
                "version": 1,
                "zoneRevision": 1,
                "policyVersion": pol["version"],
                "assessedAt": now_iso,
                "batteryFeasible": True,
                "weatherStatus": "OK",
            }
        )
        conn.executemany(
            """INSERT OR REPLACE INTO missions(
                id, seq, owner, purpose, drone_id, origin, destination, time_window,
                urgency, verified, evidence_ref, camera_required, payload, impact,
                version, path_id, altitude_band, status, accepted, reserved, progress,
                deviation_flagged, priority_score, result_json
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [
                (
                    "M-101",
                    n + 1,
                    "op1",
                    "Retail restock",
                    "UAV-001",
                    "BITM Admin Gate Pad",
                    "Porthole Hostel East",
                    "18:00–18:30",
                    "commercial",
                    0,
                    "",
                    0,
                    1.0,
                    2,
                    1,
                    "A",
                    "90m",
                    "ACCEPTED_CONDITIONS",
                    1,
                    0,
                    0.0,
                    0,
                    54.0,
                    pass_res,
                ),
                (
                    "M-102",
                    n + 2,
                    "op1",
                    "Medical samples",
                    "UAV-002",
                    "BITM Admin Gate Pad",
                    "Porthole Hostel East",
                    "18:00–18:30",
                    "medical",
                    1,
                    "HOSP-EMG-409",
                    0,
                    1.0,
                    2,
                    1,
                    "A",
                    "90m",
                    "ACCEPTED_CONDITIONS",
                    1,
                    0,
                    0.0,
                    0,
                    87.5,
                    pass_res,
                ),
            ],
        )
        _append_audit(conn, user["uid"], "M-102", "DEMO_CONFLICT_SEEDED", "M-101 vs M-102 competing for capacity", pol["version"])
    return build_state_snapshot(conn, user)


@app.post("/api/v1/demo/freeze")
def demo_freeze(body: DemoFlagBody, user: dict[str, Any] = Depends(require_roles("presenter"))):
    _ensure_demo_enabled()
    conn = get_db()
    with immediate_tx(conn):
        conn.execute("INSERT OR REPLACE INTO sim_meta(key, value) VALUES('frozen', ?)", ("1" if body.enabled else "0",))
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            "system",
            "TELEMETRY_FROZEN" if body.enabled else "TELEMETRY_RESUMED",
            "Presenter telemetry toggle",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/demo/expire-zone")
def demo_expire_zone(body: DemoFlagBody, user: dict[str, Any] = Depends(require_roles("presenter", "authority"))):
    _ensure_demo_enabled()
    conn = get_db()
    with immediate_tx(conn):
        z_row = conn.execute("SELECT * FROM zones WHERE id='Z-1'").fetchone()
        if not z_row:
            raise HTTPException(status_code=404, detail="Zone not found")
        delta = timedelta(hours=-1 if body.enabled else 12)
        valid_until = (datetime.now(timezone.utc) + delta).isoformat().replace("+00:00", "Z")
        new_rev = z_row["revision"] + 1
        conn.execute("UPDATE zones SET valid_until=?, revision=? WHERE id='Z-1'", (valid_until, new_rev))
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            "Z-1",
            "ZONE_SOURCE_EXPIRED" if body.enabled else "ZONE_SOURCE_REFRESHED",
            "Z-1 validity updated",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


@app.post("/api/v1/demo/deviation")
def demo_deviation(user: dict[str, Any] = Depends(require_roles("presenter", "authority"))):
    _ensure_demo_enabled()
    conn = get_db()
    with immediate_tx(conn):
        row = conn.execute(
            "SELECT id FROM missions WHERE status='SIM_ACTIVE' ORDER BY seq LIMIT 1"
        ).fetchone() or conn.execute("SELECT id FROM missions ORDER BY seq LIMIT 1").fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="No mission available")
        mid = row["id"]
        conn.execute("UPDATE missions SET deviation_flagged=1 WHERE id=?", (mid,))
        pol = _get_policy(conn)
        _append_audit(
            conn,
            user["uid"],
            mid,
            "NON_COMPLIANCE_DEVIATION_FLAGGED",
            f"{mid} reported outside accepted corridor (no aircraft control taken)",
            pol["version"],
        )
    return build_state_snapshot(conn, user)


# --- Authorized WebSocket Telemetry Stream ---
@app.websocket("/ws/telemetry")
async def ws_telemetry(websocket: WebSocket):
    token = websocket.cookies.get("sr_session") or websocket.query_params.get("token")
    user = decode_session_token(token) if token else None
    if not user or user["role"] not in ("operator", "authority", "presenter"):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    _ws_clients.add(websocket)
    try:
        conn = get_db()
        snap = build_state_snapshot(conn, user)
        await websocket.send_text(json.dumps({"type": "snapshot", "state": snap}))
        while True:
            # Keep connection alive; ignore client pings gracefully
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        _ws_clients.discard(websocket)


# --- Production Static Frontend Serving (Docker / Render unified deploy) ---
FRONTEND_DIST = (BASE_DIR.parent / "frontend" / "dist").resolve()
if (FRONTEND_DIST / "index.html").is_file():
    for _sub in ("assets", "cesium", "campus"):
        _sub_dir = FRONTEND_DIST / _sub
        if _sub_dir.is_dir():
            app.mount(f"/{_sub}", StaticFiles(directory=str(_sub_dir)), name=f"static-{_sub}")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("ws/"):
            raise HTTPException(status_code=404, detail="Endpoint not found")
        candidate = (FRONTEND_DIST / full_path).resolve()
        if full_path and candidate.is_relative_to(FRONTEND_DIST) and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"))
