"""Authoritative backend services: SQLite state assembly, mission lifecycle, weather & AI adapters."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Any

import httpx

from .config import BITM_CENTER, LLM_API_KEY, LLM_MODEL, WEATHER_ENABLED
from .database import immediate_tx
from .routing import (
    compute_priority_score,
    evaluate_route_candidates,
    interpolate_path,
    is_zone_expired,
    path_intersects_zone,
    to_latlon,
    utc_iso_now,
)


def _now_ms() -> int:
    return int(time.time() * 1000)


def _append_audit(
    conn: sqlite3.Connection, actor: str, entity_id: str, ev: str, reason: str, policy_version: int
) -> None:
    row = conn.execute("SELECT value FROM sim_meta WHERE key='audit_seq'").fetchone()
    seq = (int(row["value"]) if row else 1) + 1
    conn.execute("INSERT OR REPLACE INTO sim_meta(key, value) VALUES('audit_seq', ?)", (str(seq),))
    aid = f"AUD-{seq:03d}"
    conn.execute(
        "INSERT INTO audit_events(id, t, actor, entity_id, ev, reason, policy_version) VALUES(?,?,?,?,?,?,?)",
        (aid, utc_iso_now(), actor, entity_id, ev, reason, policy_version),
    )


def _get_policy(conn: sqlite3.Connection) -> dict[str, Any]:
    r = conn.execute("SELECT * FROM policies WHERE id='active'").fetchone()
    return {
        "version": r["version"],
        "neighborhoodId": r["neighborhood_id"],
        "capacity": r["capacity"],
        "reserved": r["reserved"],
        "consumed": r["consumed"],
        "quiet": r["quiet"],
        "noiseTolerance": r["noise_tolerance"],
        "cameraPolicy": r["camera_policy"],
        "maxSimultaneousDrones": r["max_simultaneous_drones"],
        "perOperatorCap": r["per_operator_cap"],
        "updatedAt": r["updated_at"],
    }


def _row_to_zone(r: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": r["id"],
        "name": r["name"],
        "type": r["zone_type"],
        "active": bool(r["active"]),
        "rect": json.loads(r["rect_json"]),
        "maxAltitudeM": r["max_altitude_m"],
        "source": r["source"],
        "updatedAt": r["updated_at"],
        "validUntil": r["valid_until"],
        "revision": r["revision"],
        "isDemo": bool(r["is_demo"]),
    }


def _row_to_mission(r: sqlite3.Row) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": r["id"],
        "seq": r["seq"],
        "owner": r["owner"],
        "purpose": r["purpose"],
        "droneId": r["drone_id"],
        "origin": r["origin"],
        "destination": r["destination"],
        "timeWindow": r["time_window"],
        "urgency": r["urgency"],
        "verified": bool(r["verified"]),
        "evidenceRef": r["evidence_ref"],
        "cameraRequired": bool(r["camera_required"]),
        "payload": r["payload"],
        "impact": r["impact"],
        "version": r["version"],
        "pathId": r["path_id"],
        "altitudeBand": r["altitude_band"],
        "status": r["status"],
        "accepted": bool(r["accepted"]),
        "reserved": bool(r["reserved"]),
        "progress": r["progress"],
        "deviationFlagged": bool(r["deviation_flagged"]),
        "priorityScore": r["priority_score"],
    }
    if r["result_json"]:
        out["result"] = json.loads(r["result_json"])
    return out


def build_state_snapshot(conn: sqlite3.Connection, user: dict[str, Any] | None) -> dict[str, Any]:
    """Assemble role-filtered AppState JSON matching the frontend contract."""
    role = user["role"] if user else None
    uid = user["uid"] if user else None

    neighborhoods = [
        {
            "id": r["id"],
            "name": r["name"],
            "district": r["district"],
            "noiseSensitivity": r["noise_sensitivity"],
            "activeResidents": r["active_residents"],
            "rect": json.loads(r["rect_json"]),
        }
        for r in conn.execute("SELECT * FROM neighborhoods").fetchall()
    ]

    policy = _get_policy(conn)
    zones = [_row_to_zone(r) for r in conn.execute("SELECT * FROM zones").fetchall()]
    z1_active = any(z["id"] == "Z-1" and z["active"] for z in zones)

    drones = [
        {
            "id": r["id"],
            "owner": r["owner"],
            "name": r["name"],
            "model": r["model"],
            "weightKg": r["weight_kg"],
            "payloadLimit": r["payload_limit"],
            "enduranceMin": r["endurance_min"],
            "batteryPct": r["battery_pct"],
            "source": r["source"],
        }
        for r in conn.execute("SELECT * FROM drones").fetchall()
    ]

    # Role-filtered missions (residents never see raw private operator mission feeds)
    all_missions = [_row_to_mission(r) for r in conn.execute("SELECT * FROM missions ORDER BY seq").fetchall()]
    if role == "operator":
        missions = [m for m in all_missions if m["owner"] == uid]
    elif role == "resident":
        missions = []
    else:
        missions = all_missions

    # Role-filtered telemetry (residents do not receive private telemetry)
    tele: dict[str, Any] = {}
    if role in ("operator", "authority", "presenter"):
        for r in conn.execute("SELECT * FROM telemetry").fetchall():
            tele[r["drone_id"]] = {
                "last": [r["x"], r["y"]],
                "lat": r["lat"],
                "lon": r["lon"],
                "altitudeM": r["altitude_m"],
                "altitudeDatum": r["altitude_datum"],
                "accuracyM": r["accuracy_m"],
                "lastAt": r["last_at_ms"],
                "seq": r["seq"],
                "source": r["source"],
            }

    replay_history: dict[str, list[dict[str, Any]]] = {}
    if role in ("operator", "authority", "presenter"):
        for r in conn.execute("SELECT * FROM replay_frames ORDER BY id DESC LIMIT 120").fetchall():
            mid = r["mission_id"]
            replay_history.setdefault(mid, []).insert(
                0,
                {
                    "missionId": mid,
                    "seq": r["seq"],
                    "progress": r["progress"],
                    "point": [r["x"], r["y"]],
                    "lat": r["lat"],
                    "lon": r["lon"],
                    "altitudeM": r["altitude_m"],
                    "timestamp": r["timestamp"],
                    **({"event": r["event"]} if r["event"] else {}),
                },
            )

    preferences = [
        {
            "id": r["id"],
            "userId": r["user_id"],
            "neighborhoodId": r["neighborhood_id"],
            "quietHoursPref": r["quiet_hours_pref"],
            "noiseTolerance": r["noise_tolerance"],
            "cameraRule": r["camera_rule"],
            "note": r["note"],
            "submittedAt": r["submitted_at"],
        }
        for r in conn.execute("SELECT * FROM preferences ORDER BY rowid DESC").fetchall()
    ]

    all_complaints = [
        {
            "id": r["id"],
            "residentId": r["resident_id"],
            "neighborhoodId": r["neighborhood_id"],
            "category": r["category"],
            "occurredAt": r["occurred_at"],
            "area": r["area"],
            "description": r["description"],
            "status": r["status"],
            "candidateMissionIds": json.loads(r["candidate_missions_json"]),
            "duplicateGroupCount": r["duplicate_group_count"],
            "resolutionNote": r["resolution_note"],
            **({"reviewedBy": r["reviewed_by"]} if r["reviewed_by"] else {}),
            "createdAt": r["created_at"],
        }
        for r in conn.execute("SELECT * FROM complaints ORDER BY rowid DESC").fetchall()
    ]
    if role == "resident":
        complaints = [c for c in all_complaints if c["residentId"] == uid]
    elif role == "authority":
        complaints = all_complaints
    else:
        complaints = []

    pairings = []
    if role in ("operator", "authority"):
        pairings = [
            {
                "id": r["id"],
                "droneId": r["drone_id"],
                "createdBy": r["created_by"],
                "createdAt": r["created_at_ms"],
                "expiresAt": r["expires_at_ms"],
                "revoked": bool(r["revoked"]),
                "consentGranted": bool(r["consent_granted"]),
                "lastAccuracyM": r["last_accuracy_m"],
                "lastLat": r["last_lat"],
                "lastLon": r["last_lon"],
                "lastUpdatedAt": r["last_updated_at_ms"],
            }
            for r in conn.execute("SELECT * FROM pairings ORDER BY rowid DESC").fetchall()
        ]

    audit_rows = conn.execute("SELECT * FROM audit_events ORDER BY seq DESC LIMIT 150").fetchall()
    audit = [
        {
            "id": r["id"],
            "t": r["t"],
            "actor": r["actor"],
            "entityId": r["entity_id"],
            "ev": r["ev"],
            "reason": r["reason"],
            "policyVersion": r["policy_version"],
        }
        for r in audit_rows
        if role != "operator" or r["actor"] in (uid, "system")
    ]

    meta_rows = {r["key"]: r["value"] for r in conn.execute("SELECT * FROM sim_meta").fetchall()}
    weather = json.loads(meta_rows.get("weather_json", "{}")) or {
        "status": "UNKNOWN",
        "windKmh": None,
        "condition": "Weather unavailable",
        "source": "UNKNOWN",
        "observedAt": utc_iso_now(),
    }

    return {
        "user": (
            {
                "id": user["uid"],
                "name": user["name"],
                "role": user["role"],
                "neighborhoodId": user["nb"],
            }
            if user
            else None
        ),
        "neighborhoods": neighborhoods,
        "drones": drones,
        "missions": missions,
        "zones": zones,
        "zone": z1_active,
        "policy": policy,
        "preferences": preferences,
        "complaints": complaints,
        "pairings": pairings,
        "audit": audit,
        "tele": tele,
        "replayHistory": replay_history,
        "weather": weather,
        "frozen": meta_rows.get("frozen", "0") == "1",
        "now": _now_ms(),
        "n": int(meta_rows.get("mission_seq", "1")),
    }


def run_assessment_on_mission(conn: sqlite3.Connection, mission_id: str, now_ms: int) -> dict[str, Any]:
    m_row = conn.execute("SELECT * FROM missions WHERE id=?", (mission_id,)).fetchone()
    if not m_row:
        raise KeyError("Mission not available")
    m = _row_to_mission(m_row)
    d_row = conn.execute("SELECT * FROM drones WHERE id=?", (m["droneId"],)).fetchone()
    policy = _get_policy(conn)
    zones = [_row_to_zone(r) for r in conn.execute("SELECT * FROM zones").fetchall()]
    meta = {r["key"]: r["value"] for r in conn.execute("SELECT * FROM sim_meta").fetchall()}
    weather = json.loads(meta.get("weather_json", '{"status":"UNKNOWN"}'))

    reasons: list[str] = []
    expired_zone = any(is_zone_expired(z["validUntil"], now_ms) for z in zones)
    hit_zones = [z for z in zones if z["active"] and path_intersects_zone(m["pathId"], True, z["rect"])]

    if expired_zone:
        reasons.append("ZONE_SOURCE_EXPIRED")
    if hit_zones:
        reasons.append("DEMO_ZONE_CONFLICT")
    if not d_row or d_row["battery_pct"] < 25:
        reasons.append("BATTERY_BELOW_RESERVE_THRESHOLD")
    if m["payload"] > (d_row["payload_limit"] if d_row else 0):
        reasons.append("PAYLOAD_EXCEEDS_LIMIT")
    if m["cameraRequired"] and policy["cameraPolicy"] == "No residential recording":
        reasons.append("COMMUNITY_CAMERA_POLICY_REVIEW")

    alt_m = int(m["altitudeBand"].replace("m", ""))
    alt_blocked = any(alt_m > z["maxAltitudeM"] for z in hit_zones)
    if alt_blocked:
        reasons.append("ALTITUDE_EXCEEDS_ZONE_CEILING")

    check = "PASS"
    if expired_zone or weather.get("status") == "UNKNOWN":
        check = "UNKNOWN"
    elif (
        hit_zones
        or not d_row
        or d_row["battery_pct"] < 25
        or m["payload"] > d_row["payload_limit"]
        or alt_blocked
    ):
        check = "BLOCKED"

    max_zone_rev = max((z["revision"] for z in zones), default=1)
    result = {
        "check": check,
        "reasons": reasons,
        "version": m["version"],
        "zoneRevision": max_zone_rev,
        "policyVersion": policy["version"],
        "assessedAt": utc_iso_now(),
        "batteryFeasible": bool(d_row and d_row["battery_pct"] >= 25),
        "weatherStatus": weather.get("status", "UNKNOWN"),
    }

    op_count = conn.execute("SELECT COUNT(*) FROM missions WHERE owner=?", (m["owner"],)).fetchone()[0]
    p_score = compute_priority_score(m["urgency"], m["verified"], m["impact"], op_count)

    if check != "PASS":
        new_status = "REVIEW_REQUIRED"
    elif m["reserved"]:
        new_status = "RESERVED"
    elif m["accepted"]:
        new_status = "ACCEPTED_CONDITIONS"
    else:
        new_status = "ELIGIBLE"

    conn.execute(
        "UPDATE missions SET result_json=?, priority_score=?, status=? WHERE id=?",
        (json.dumps(result), p_score, new_status, mission_id),
    )
    return result


def tick_simulation(conn: sqlite3.Connection, now_ms: int | None = None) -> list[dict[str, Any]]:
    """Advance active SIM_ACTIVE missions by 1 simulation step and record telemetry/replay."""
    ts_ms = now_ms if now_ms is not None else _now_ms()
    updates: list[dict[str, Any]] = []
    with immediate_tx(conn):
        frozen_row = conn.execute("SELECT value FROM sim_meta WHERE key='frozen'").fetchone()
        if frozen_row and frozen_row["value"] == "1":
            return []

        policy = _get_policy(conn)
        active = conn.execute("SELECT * FROM missions WHERE status='SIM_ACTIVE'").fetchall()
        for r in active:
            m = _row_to_mission(r)
            prog = min(1.0, round(m["progress"] + 0.08, 3))
            px, py = interpolate_path(m["pathId"], prog)
            lat, lon = to_latlon((px, py))
            alt_m = float(int(m["altitudeBand"].replace("m", "")))

            prev_t = conn.execute("SELECT seq FROM telemetry WHERE drone_id=?", (m["droneId"],)).fetchone()
            next_seq = (prev_t["seq"] if prev_t else 0) + 1
            conn.execute(
                """INSERT INTO telemetry(drone_id, x, y, lat, lon, altitude_m, altitude_datum, accuracy_m, last_at_ms, seq, source)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(drone_id) DO UPDATE SET
                     x=excluded.x, y=excluded.y, lat=excluded.lat, lon=excluded.lon,
                     altitude_m=excluded.altitude_m, altitude_datum=excluded.altitude_datum,
                     accuracy_m=NULL, last_at_ms=excluded.last_at_ms, seq=excluded.seq, source='SIMULATED'""",
                (m["droneId"], px, py, lat, lon, alt_m, "AGL_SIMULATED", None, ts_ms, next_seq, "SIMULATED"),
            )

            ts_iso = utc_iso_now()
            conn.execute(
                """INSERT INTO replay_frames(mission_id, seq, progress, x, y, lat, lon, altitude_m, timestamp, event)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (m["id"], next_seq, prog, px, py, lat, lon, alt_m, ts_iso, None),
            )

            updates.append(
                {
                    "type": "telemetry",
                    "drone_id": m["droneId"],
                    "mission_id": m["id"],
                    "sequence": next_seq,
                    "latitude": lat,
                    "longitude": lon,
                    "altitude_m": alt_m,
                    "altitude_datum": "AGL_SIMULATED",
                    "source": "SIMULATED",
                    "observed_at": ts_iso,
                }
            )

            if prog >= 1.0:
                conn.execute(
                    "UPDATE missions SET progress=1.0, status='COMPLETED', reserved=0 WHERE id=?",
                    (m["id"],),
                )
                conn.execute(
                    "UPDATE policies SET reserved=MAX(0, reserved - ?), consumed=consumed + ? WHERE id='active'",
                    (m["impact"], m["impact"]),
                )
                _append_audit(
                    conn,
                    "system",
                    m["id"],
                    "COMPLETED",
                    f"{m['id']} completed (impact moved to consumed)",
                    policy["version"],
                )
            else:
                conn.execute("UPDATE missions SET progress=? WHERE id=?", (prog, m["id"]))
    return updates


async def fetch_bitm_weather(conn: sqlite3.Connection) -> dict[str, Any]:
    """Fetch Open-Meteo surface wind for BITM Ballari (3.5s timeout + deterministic fallback)."""
    fallback = {
        "status": "OK",
        "windKmh": 12,
        "condition": "Cached BITM Ballari weather (live feed unreachable)",
        "source": "LOCAL_CACHED_FIXTURE",
        "observedAt": utc_iso_now(),
    }
    if not WEATHER_ENABLED:
        fallback["condition"] = "Offline cached weather fixture (473m ASL)"
        weather = fallback
    else:
        url = (
            f"https://api.open-meteo.com/v1/forecast?"
            f"latitude={BITM_CENTER['lat']}&longitude={BITM_CENTER['lon']}&current=wind_speed_10m,weather_code"
        )
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(3.5)) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                cur = resp.json().get("current", {})
                wind = cur.get("wind_speed_10m")
                if isinstance(wind, (int, float)):
                    weather = {
                        "status": "ADVISORY" if wind > 28 else "OK",
                        "windKmh": round(float(wind), 1),
                        "condition": "High wind advisory (BITM Ballari)" if wind > 28 else "Live Open-Meteo surface wind (BITM Ballari)",
                        "source": "OPEN_METEO_LIVE",
                        "observedAt": utc_iso_now(),
                    }
                else:
                    weather = fallback
        except Exception:
            weather = fallback

    with immediate_tx(conn):
        conn.execute(
            "INSERT OR REPLACE INTO sim_meta(key, value) VALUES('weather_json', ?)",
            (json.dumps(weather),),
        )
    return weather


async def grounded_copilot_answer(conn: sqlite3.Connection, prompt_text: str) -> dict[str, Any]:
    """Deterministic grounded Copilot with optional bounded LLM phrasing (cannot mutate policy/missions)."""
    q = prompt_text.strip().lower()
    policy = _get_policy(conn)
    zones = [_row_to_zone(r) for r in conn.execute("SELECT * FROM zones").fetchall()]
    active_zones = [z for z in zones if z["active"]]
    missions = [_row_to_mission(r) for r in conn.execute("SELECT * FROM missions").fetchall()]
    complaints = conn.execute("SELECT id, category, area, status, candidate_missions_json FROM complaints").fetchall()
    pref_count = conn.execute("SELECT COUNT(*) FROM preferences").fetchone()[0]
    drone_count = conn.execute("SELECT COUNT(*) FROM drones").fetchone()[0]
    audit_count = conn.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0]

    review_m = [m for m in missions if m["status"] == "REVIEW_REQUIRED"]
    deferred_m = [m for m in missions if m["status"] == "DEFERRED"]

    if "budget" in q or "capacity" in q or "quiet" in q or "community" in q:
        result = {
            "summary": (
                f"Neighborhood policy v{policy['version']} allows {policy['capacity']} impact units "
                f"({policy['reserved']} reserved, {policy['consumed']} consumed). Quiet hours: {policy['quiet']}."
            ),
            "facts": [
                f"Noise tolerance: {policy['noiseTolerance']}",
                f"Camera policy: {policy['cameraPolicy']}",
                f"Submitted resident preferences: {pref_count}",
            ],
            "suggestedRoute": {"label": "Open Community Portal", "to": "/community"},
        }
    elif "delay" in q or "conflict" in q or "why" in q or "zone" in q:
        facts = [
            f"Active synthetic zones: {', '.join(z['id'] for z in active_zones)}"
            if active_zones
            else "No synthetic GeoFence zones are currently active."
        ]
        if review_m:
            facts.append(
                "Missions needing review: "
                + "; ".join(f"{m['id']} ({', '.join(m.get('result', {}).get('reasons', ['REVIEW_REQUIRED']))})" for m in review_m)
            )
        if deferred_m:
            facts.append("Deferred for capacity/fairness: " + ", ".join(m["id"] for m in deferred_m))
        result = {
            "summary": (
                f"Found {len(review_m)} review-flagged and {len(deferred_m)} deferred mission(s) based on recorded assessments."
                if (review_m or deferred_m)
                else "All current missions are free of recorded zone conflicts or deferrals."
            ),
            "facts": facts,
            "suggestedRoute": (
                {"label": f"Inspect {review_m[0]['id']}", "to": f"/missions/{review_m[0]['id']}"}
                if review_m
                else {"label": "Open Mission Control", "to": "/missions"}
            ),
        }
    elif "complaint" in q or "noise" in q or "privacy" in q:
        result = {
            "summary": f"There are {len(complaints)} recorded complaint(s). Candidate mission matches require authority review.",
            "facts": [
                f"{c['id']}: {c['category']} in {c['area']} · status {c['status']} · candidates {json.loads(c['candidate_missions_json'])}"
                for c in complaints[:3]
            ],
            "suggestedRoute": {"label": "Open Complaint Centre", "to": "/complaints"},
        }
    elif "route" in q or "altitude" in q or "algorithm" in q or "a*" in q:
        cands = evaluate_route_candidates(zones, "A*")
        clear_cnt = sum(1 for c in cands if not c["blockedByZone"])
        result = {
            "summary": f"Deterministic A* evaluated {len(cands)} BITM corridors. {clear_cnt} corridor(s) clear active zones.",
            "facts": [
                f"Path {c['pathId']}: {c['distanceKm']} km, {c['durationMin']} min, impact {c['communityImpact']} ({'BLOCKED' if c['blockedByZone'] else 'CLEAR'})"
                for c in cands
            ],
            "suggestedRoute": {"label": "View Airspace & Routes", "to": "/airspace"},
        }
    else:
        result = {
            "summary": f"System snapshot: {drone_count} drone(s), {len(missions)} mission(s), {len(active_zones)} active zone(s), {audit_count} audit event(s).",
            "facts": [f"Active policy version: v{policy['version']} (BITM Ballari 473m ASL)"],
            "suggestedRoute": {"label": "Open Audit Timeline", "to": "/audit"},
        }

    # Optional LLM phrasing pass (strict timeout, read-only, validated output; falls back cleanly)
    if LLM_API_KEY:
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(4.0)) as client:
                resp = await client.post(
                    "https://api.anthropic.com/v1/messages",
                    headers={
                        "x-api-key": LLM_API_KEY,
                        "anthropic-version": "2023-06-01",
                        "content-type": "application/json",
                    },
                    json={
                        "model": LLM_MODEL,
                        "max_tokens": 180,
                        "system": "Rephrase these verified facts concisely in 1-2 sentences without adding new claims or statuses.",
                        "messages": [
                            {
                                "role": "user",
                                "content": f"Question: {prompt_text[:200]}\nVerified summary: {result['summary']}\nFacts: {result['facts']}",
                            }
                        ],
                    },
                )
                if resp.status_code == 200:
                    blocks = resp.json().get("content", [])
                    text = "".join(b.get("text", "") for b in blocks if isinstance(b, dict)).strip()
                    if text and len(text) < 500:
                        result["summary"] = text
        except Exception:
            pass  # Deterministic grounded fallback already populated

    return result
