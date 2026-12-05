"""Integration and security tests for SkyRights 3.0 FastAPI backend (T01-T18)."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

# Point DB to an isolated temporary file before importing app
_TMP_DIR = tempfile.TemporaryDirectory()
os.environ["SKYRIGHTS_DB_PATH"] = str(Path(_TMP_DIR.name) / "test_skyrights.db")
os.environ["SKYRIGHTS_WEATHER_ENABLED"] = "false"

from app.main import app, get_db  # noqa: E402
from app.database import init_and_seed  # noqa: E402
from app.services import tick_simulation  # noqa: E402


class SkyRightsApiTests(unittest.TestCase):
    @classmethod
    def tearDownClass(cls) -> None:
        from app import main as app_main

        if app_main._db is not None:
            app_main._db.close()
            app_main._db = None
        _TMP_DIR.cleanup()

    def setUp(self) -> None:
        self.client = TestClient(app)
        conn = get_db()
        init_and_seed(conn, force_reset=True)

    def _login(self, role: str) -> str:
        r = self.client.post("/api/v1/auth/login", json={"role": role})
        self.assertEqual(r.status_code, 200)
        return r.json()["token"]

    def test_health_and_security_headers(self) -> None:
        r = self.client.get("/api/v1/health")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "ok")
        self.assertEqual(r.json()["location"]["lat"], 15.1683)
        self.assertEqual(r.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(r.headers.get("X-Frame-Options"), "DENY")
        self.assertEqual(r.headers.get("Cache-Control"), "no-store")

    def test_rbac_fail_closed_and_error_envelope(self) -> None:
        # Unauthenticated mutation rejected with 401 + structured envelope
        r = self.client.post("/api/v1/missions/M-001/assess")
        self.assertEqual(r.status_code, 401)
        body = r.json()
        self.assertEqual(body["code"], 401)
        self.assertIn("request_id", body)

        # Operator cannot reserve own mission (authority only -> 403)
        self._login("operator")
        r2 = self.client.post("/api/v1/missions/M-001/reserve")
        self.assertEqual(r2.status_code, 403)

        # Resident cannot view private operator missions or telemetry
        self._login("resident")
        st = self.client.get("/api/v1/state").json()
        self.assertEqual(st["missions"], [])
        self.assertEqual(st["tele"], {})

    def test_zone_block_reroute_and_atomic_reservation(self) -> None:
        self._login("presenter")
        r_z = self.client.post("/api/v1/zones/Z-1", json={"active": True})
        self.assertEqual(r_z.status_code, 200)

        self._login("operator")
        r_a = self.client.post("/api/v1/missions/M-001/assess")
        self.assertEqual(r_a.status_code, 200)
        m001 = next(m for m in r_a.json()["missions"] if m["id"] == "M-001")
        self.assertEqual(m001["result"]["check"], "BLOCKED")

        r_acc = self.client.post("/api/v1/missions/M-001/accept", json={})
        self.assertEqual(r_acc.status_code, 200)
        m001 = next(m for m in r_acc.json()["missions"] if m["id"] == "M-001")
        self.assertEqual(m001["result"]["check"], "PASS")
        self.assertEqual(m001["pathId"], "B")
        self.assertEqual(m001["version"], 2)

        self._login("authority")
        r_res = self.client.post("/api/v1/missions/M-001/reserve")
        self.assertEqual(r_res.status_code, 200)
        m001 = next(m for m in r_res.json()["missions"] if m["id"] == "M-001")
        self.assertEqual(m001["status"], "RESERVED")

        # Start and advance simulation to completion
        self._login("operator")
        r_st = self.client.post("/api/v1/missions/M-001/start")
        self.assertEqual(r_st.status_code, 200)
        conn = get_db()
        for _ in range(14):
            tick_simulation(conn)
        done_state = self.client.get("/api/v1/state").json()
        m001_done = next(m for m in done_state["missions"] if m["id"] == "M-001")
        self.assertEqual(m001_done["status"], "COMPLETED")
        self.assertEqual(done_state["policy"]["reserved"], 0)
        self.assertEqual(done_state["policy"]["consumed"], 2)

    def test_expired_zone_unknown_and_version_invalidation(self) -> None:
        self._login("presenter")
        self.client.post("/api/v1/demo/expire-zone", json={"enabled": True})
        self._login("operator")
        r_a = self.client.post("/api/v1/missions/M-001/assess")
        m001 = next(m for m in r_a.json()["missions"] if m["id"] == "M-001")
        self.assertEqual(m001["result"]["check"], "UNKNOWN")
        r_acc = self.client.post("/api/v1/missions/M-001/accept", json={})
        self.assertEqual(r_acc.status_code, 409)

        # Path modification increments version and invalidates prior assessment
        self._login("presenter")
        self.client.post("/api/v1/demo/expire-zone", json={"enabled": False})
        self._login("operator")
        self.client.post("/api/v1/missions/M-001/assess")
        r_p = self.client.post("/api/v1/missions/M-001/path", json={"pathId": "C"})
        m001_v2 = next(m for m in r_p.json()["missions"] if m["id"] == "M-001")
        self.assertEqual(m001_v2["version"], 2)
        self.assertIsNone(m001_v2.get("result"))

    def test_priority_queue_and_capacity_conflict_409(self) -> None:
        self._login("presenter")
        self.client.post("/api/v1/demo/conflict")
        self._login("authority")
        # Commercial M-101 must wait behind verified medical M-102
        r_fail_q = self.client.post("/api/v1/missions/M-101/reserve")
        self.assertEqual(r_fail_q.status_code, 409)
        self.assertIn("M-102", r_fail_q.json()["message"])

        r_ok = self.client.post("/api/v1/missions/M-102/reserve")
        self.assertEqual(r_ok.status_code, 200)

        # Remaining capacity is 1/3, so M-101 (impact 2) is deferred with 409
        r_full = self.client.post("/api/v1/missions/M-101/reserve")
        self.assertEqual(r_full.status_code, 409)
        st = self.client.get("/api/v1/state").json()
        m101 = next(m for m in st["missions"] if m["id"] == "M-101")
        self.assertEqual(m101["status"], "DEFERRED")

    def test_mobile_gps_consent_revocation_complaints_and_copilot(self) -> None:
        self._login("operator")
        r_pair = self.client.post("/api/v1/drones/UAV-001/pair")
        self.assertEqual(r_pair.status_code, 201)
        pid = r_pair.json()["pairingId"]

        # Without consent -> 403
        r_no = self.client.post(f"/api/v1/tracker/{pid}/location", json={"lat": 15.168, "lon": 76.850, "accuracyM": 8})
        self.assertEqual(r_no.status_code, 403)

        self.client.post(f"/api/v1/tracker/{pid}/consent", json={"granted": True})
        r_ok = self.client.post(f"/api/v1/tracker/{pid}/location", json={"lat": 15.168, "lon": 76.850, "accuracyM": 8})
        self.assertEqual(r_ok.status_code, 200)

        st = self.client.get("/api/v1/state").json()
        self.assertEqual(st["tele"]["UAV-001"]["source"], "MOBILE_GPS")
        self.assertIsNone(st["tele"]["UAV-001"]["altitudeM"])

        self.client.post(f"/api/v1/pairings/{pid}/revoke")
        r_rev = self.client.post(f"/api/v1/tracker/{pid}/location", json={"lat": 15.168, "lon": 76.850, "accuracyM": 8})
        self.assertEqual(r_rev.status_code, 403)

        # Resident complaint + grounded copilot
        self._login("resident")
        r_cmp = self.client.post(
            "/api/v1/complaints",
            json={
                "neighborhoodId": "nb-bitm-core",
                "category": "Noise",
                "occurredAt": "18:20",
                "area": "BITM Hostel",
                "description": "Low pass near study block",
            },
        )
        self.assertEqual(r_cmp.status_code, 201)
        r_cop = self.client.post("/api/v1/copilot/query", json={"query": "Check community budget"})
        self.assertEqual(r_cop.status_code, 200)
        self.assertIn("policy v1", r_cop.json()["summary"])

    def test_static_spa_serving_and_path_traversal_guard(self) -> None:
        r_root = self.client.get("/")
        self.assertEqual(r_root.status_code, 200)
        self.assertIn("SkyRights 3.0", r_root.text)
        # Traversal attempt must never expose files outside frontend/dist
        r_trav = self.client.get("/../../backend/app/config.py")
        self.assertNotIn("SESSION_SECRET", r_trav.text)
        r_api_404 = self.client.get("/api/v1/nonexistent")
        self.assertEqual(r_api_404.status_code, 404)


if __name__ == "__main__":
    unittest.main()
