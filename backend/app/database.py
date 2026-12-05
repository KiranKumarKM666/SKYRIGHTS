"""SQLite persistence layer with WAL mode, foreign keys, and atomic BEGIN IMMEDIATE transactions."""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator

from .config import DB_PATH
from .security import hash_password

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    neighborhood_id TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS neighborhoods (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    district TEXT NOT NULL,
    noise_sensitivity TEXT NOT NULL,
    active_residents INTEGER NOT NULL,
    rect_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS policies (
    id TEXT PRIMARY KEY,
    neighborhood_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    capacity INTEGER NOT NULL,
    reserved INTEGER NOT NULL DEFAULT 0,
    consumed INTEGER NOT NULL DEFAULT 0,
    quiet TEXT NOT NULL,
    noise_tolerance TEXT NOT NULL,
    camera_policy TEXT NOT NULL,
    max_simultaneous_drones INTEGER NOT NULL,
    per_operator_cap INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS preferences (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    neighborhood_id TEXT NOT NULL,
    quiet_hours_pref TEXT NOT NULL,
    noise_tolerance TEXT NOT NULL,
    camera_rule TEXT NOT NULL,
    note TEXT NOT NULL,
    submitted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drones (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    model TEXT NOT NULL,
    weight_kg REAL NOT NULL,
    payload_limit REAL NOT NULL,
    endurance_min INTEGER NOT NULL,
    battery_pct INTEGER NOT NULL,
    source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS zones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    zone_type TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0,
    rect_json TEXT NOT NULL,
    max_altitude_m INTEGER NOT NULL,
    source TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    valid_until TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    is_demo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS missions (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    owner TEXT NOT NULL,
    purpose TEXT NOT NULL,
    drone_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    destination TEXT NOT NULL,
    time_window TEXT NOT NULL,
    urgency TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    evidence_ref TEXT NOT NULL DEFAULT '',
    camera_required INTEGER NOT NULL DEFAULT 0,
    payload REAL NOT NULL,
    impact INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    path_id TEXT NOT NULL DEFAULT 'A',
    altitude_band TEXT NOT NULL DEFAULT '90m',
    status TEXT NOT NULL DEFAULT 'SUBMITTED',
    accepted INTEGER NOT NULL DEFAULT 0,
    reserved INTEGER NOT NULL DEFAULT 0,
    progress REAL NOT NULL DEFAULT 0.0,
    deviation_flagged INTEGER NOT NULL DEFAULT 0,
    priority_score REAL NOT NULL DEFAULT 54.0,
    result_json TEXT,
    FOREIGN KEY(drone_id) REFERENCES drones(id)
);

CREATE TABLE IF NOT EXISTS telemetry (
    drone_id TEXT PRIMARY KEY,
    x REAL NOT NULL,
    y REAL NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    altitude_m REAL,
    altitude_datum TEXT,
    accuracy_m REAL,
    last_at_ms INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS replay_frames (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mission_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    progress REAL NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    altitude_m REAL NOT NULL,
    timestamp TEXT NOT NULL,
    event TEXT
);
CREATE INDEX IF NOT EXISTS idx_replay_mission ON replay_frames(mission_id, seq);

CREATE TABLE IF NOT EXISTS complaints (
    id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL,
    neighborhood_id TEXT NOT NULL,
    category TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    area TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL,
    candidate_missions_json TEXT NOT NULL,
    duplicate_group_count INTEGER NOT NULL DEFAULT 1,
    resolution_note TEXT NOT NULL DEFAULT '',
    reviewed_by TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pairings (
    id TEXT PRIMARY KEY,
    drone_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    consent_granted INTEGER NOT NULL DEFAULT 0,
    last_accuracy_m REAL,
    last_lat REAL,
    last_lon REAL,
    last_updated_at_ms INTEGER
);

CREATE TABLE IF NOT EXISTS audit_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL,
    t TEXT NOT NULL,
    actor TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    ev TEXT NOT NULL,
    reason TEXT NOT NULL,
    policy_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sim_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def _iso_now(offset_hours: int = 0) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=offset_hours)).isoformat().replace("+00:00", "Z")


def get_connection(db_path: Path | None = None) -> sqlite3.Connection:
    target = db_path or DB_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), timeout=15.0, check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


@contextmanager
def immediate_tx(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """Serialize writers atomically in SQLite (TRD Section 6 reservations rule)."""
    conn.execute("BEGIN IMMEDIATE;")
    try:
        yield conn
        conn.execute("COMMIT;")
    except Exception:
        conn.execute("ROLLBACK;")
        raise


def init_and_seed(conn: sqlite3.Connection, force_reset: bool = False) -> None:
    """Create tables if needed and seed deterministic BITM Ballari demo fixtures."""
    conn.executescript(SCHEMA_SQL)
    with immediate_tx(conn):
        if force_reset:
            for tbl in (
                "replay_frames",
                "telemetry",
                "missions",
                "drones",
                "zones",
                "preferences",
                "complaints",
                "pairings",
                "policies",
                "neighborhoods",
                "audit_events",
                "sim_meta",
            ):
                conn.execute(f"DELETE FROM {tbl};")

        existing_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if existing_users == 0:
            demo_pw = hash_password("skyrights-demo")
            users = [
                ("res1", "resident", "Ananya Rao (Resident)", demo_pw, "nb-bitm-core"),
                ("op1", "operator", "Vikram Nair (Fleet Operator)", demo_pw, "nb-bitm-core"),
                ("auth1", "authority", "Dr. Meera Iyer (Demo Authority)", demo_pw, "nb-bitm-core"),
                ("pres1", "presenter", "Demo Presenter", demo_pw, "nb-bitm-core"),
            ]
            conn.executemany(
                "INSERT INTO users(id, role, name, password_hash, neighborhood_id, active) VALUES(?,?,?,?,?,1)",
                users,
            )

        if conn.execute("SELECT COUNT(*) FROM neighborhoods").fetchone()[0] > 0:
            return

        now_iso = _iso_now(0)
        future_iso = _iso_now(12)

        conn.executemany(
            "INSERT INTO neighborhoods(id, name, district, noise_sensitivity, active_residents, rect_json) VALUES(?,?,?,?,?,?)",
            [
                (
                    "nb-bitm-core",
                    "BITM Academic & Admin Quad",
                    "Jnana Gangotri Campus, Ballari",
                    "HIGH",
                    412,
                    json.dumps([22, 34, 66, 86]),
                ),
                (
                    "nb-bitm-hostel",
                    "BITM Hostels & Sports Field",
                    "East Campus Boundary, Ballari",
                    "MODERATE",
                    289,
                    json.dumps([62, 18, 92, 76]),
                ),
            ],
        )

        conn.execute(
            """INSERT INTO policies(
                id, neighborhood_id, version, capacity, reserved, consumed,
                quiet, noise_tolerance, camera_policy, max_simultaneous_drones, per_operator_cap, updated_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                "active",
                "nb-bitm-core",
                1,
                3,
                0,
                0,
                "22:00-06:00",
                "Balanced",
                "Transit-only blur",
                5,
                4,
                now_iso,
            ),
        )

        conn.execute(
            """INSERT INTO preferences(
                id, user_id, neighborhood_id, quiet_hours_pref, noise_tolerance, camera_rule, note, submitted_at
            ) VALUES(?,?,?,?,?,?,?,?)""",
            (
                "PREF-1",
                "res-seed",
                "nb-bitm-core",
                "22:00-06:00",
                "Strict",
                "Transit-only blur",
                "Maintain higher altitude over BITM classrooms and central hostel wings.",
                now_iso,
            ),
        )

        conn.executemany(
            """INSERT INTO drones(
                id, owner, name, model, weight_kg, payload_limit, endurance_min, battery_pct, source
            ) VALUES(?,?,?,?,?,?,?,?,?)""",
            [
                ("UAV-001", "op1", "Courier-1", "Quad-L2 Civic", 3.2, 2.0, 34, 92, "SIMULATED"),
                ("UAV-002", "op1", "Medic-2", "Hexa-Med Express", 5.8, 5.0, 46, 96, "SIMULATED"),
            ],
        )

        conn.executemany(
            """INSERT INTO zones(
                id, name, zone_type, active, rect_json, max_altitude_m, source, updated_at, valid_until, revision, is_demo
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
            [
                (
                    "Z-1",
                    "North Academic Solar Roof Hold (Synthetic)",
                    "TEMP_MEDICAL_CORRIDOR",
                    0,
                    json.dumps([38, 8, 62, 42]),
                    120,
                    "SYNTHETIC DEMO · BITM Campus Feed",
                    now_iso,
                    future_iso,
                    1,
                    1,
                ),
                (
                    "Z-2",
                    "Central Twin-Dome Courtyard Quiet Buffer",
                    "SCHOOL_QUIET_ZONE",
                    0,
                    json.dumps([28, 46, 46, 66]),
                    75,
                    "SYNTHETIC DEMO · Campus Charter",
                    now_iso,
                    future_iso,
                    1,
                    1,
                ),
            ],
        )

        conn.execute(
            """INSERT INTO missions(
                id, seq, owner, purpose, drone_id, origin, destination, time_window,
                urgency, verified, evidence_ref, camera_required, payload, impact,
                version, path_id, altitude_band, status, accepted, reserved, progress,
                deviation_flagged, priority_score, result_json
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                "M-001",
                1,
                "op1",
                "Parcel delivery",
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
                "SUBMITTED",
                0,
                0,
                0.0,
                0,
                54.0,
                None,
            ),
        )

        conn.execute(
            """INSERT INTO complaints(
                id, resident_id, neighborhood_id, category, occurred_at, area,
                description, status, candidate_missions_json, duplicate_group_count,
                resolution_note, reviewed_by, created_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                "CMP-001",
                "res1",
                "nb-bitm-core",
                "Noise",
                "Today 17:45",
                "BITM Porthole Hostel & Sports Ground",
                "Repeated hovering sound near hostel terrace during study hours.",
                "UNDER_REVIEW",
                json.dumps(["M-001"]),
                1,
                "Pending authority telemetry cross-check (candidate match is not proof).",
                None,
                now_iso,
            ),
        )

        conn.execute(
            "INSERT INTO audit_events(id, t, actor, entity_id, ev, reason, policy_version) VALUES(?,?,?,?,?,?,?)",
            (
                "AUD-001",
                now_iso,
                "system",
                "nb-bitm-core",
                "FIXTURES_SEEDED",
                "BITM Ballari 3D campus SQLite backend initialized (15.1683 N, 76.8504 E, 473m ASL)",
                1,
            ),
        )

        conn.executemany(
            "INSERT INTO sim_meta(key, value) VALUES(?,?)",
            [
                ("mission_seq", "1"),
                ("audit_seq", "1"),
                ("frozen", "0"),
                (
                    "weather_json",
                    json.dumps(
                        {
                            "status": "OK",
                            "windKmh": 12,
                            "condition": "Clear sky · BITM Ballari cached fixture (473m ASL)",
                            "source": "LOCAL_CACHED_FIXTURE",
                            "observedAt": now_iso,
                        }
                    ),
                ),
                ("now_ms", str(int(time.time() * 1000))),
            ],
        )
