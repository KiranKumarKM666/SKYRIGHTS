"""Deterministic BITM Ballari route evaluation, GeoFence intersection, altitude proxy, and priority ranking."""

from __future__ import annotations

import math
import time
from datetime import datetime, timezone
from typing import Any

from .config import BITM_CENTER

PATHS: dict[str, list[tuple[float, float]]] = {
    "A": [(18.0, 84.0), (48.0, 28.0), (76.0, 70.0)],
    "B": [(18.0, 84.0), (52.0, 88.0), (76.0, 70.0)],
    "C": [(18.0, 84.0), (34.0, 58.0), (62.0, 56.0), (76.0, 70.0)],
}


def grid_to_world(gx: float, gy: float) -> tuple[float, float]:
    return (gx - 50.0) * 0.68, (gy - 50.0) * 0.56


def world_to_latlon(wx: float, wz: float) -> tuple[float, float]:
    lat = round(BITM_CENTER["lat"] - wz * 0.000036, 6)
    lon = round(BITM_CENTER["lon"] + wx * 0.000037, 6)
    return lat, lon


def to_latlon(pt: tuple[float, float]) -> tuple[float, float]:
    wx, wz = grid_to_world(pt[0], pt[1])
    return world_to_latlon(wx, wz)


def interpolate_path(path_id: str, progress: float) -> tuple[float, float]:
    pts = PATHS[path_id]
    clamped = max(0.0, min(1.0, progress))
    seg_count = len(pts) - 1
    scaled = clamped * seg_count
    idx = min(seg_count - 1, int(math.floor(scaled)))
    t = scaled - idx
    a = pts[idx]
    b = pts[idx + 1]
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def is_zone_expired(valid_until_iso: str, now_ms: int) -> bool:
    try:
        dt = datetime.fromisoformat(valid_until_iso.replace("Z", "+00:00"))
        return now_ms > int(dt.timestamp() * 1000)
    except Exception:
        return True


def path_intersects_zone(path_id: str, active: bool, rect: list[float]) -> bool:
    if not active or len(rect) != 4:
        return False
    x1, y1, x2, y2 = rect
    samples = 48
    for i in range(samples + 1):
        x, y = interpolate_path(path_id, i / samples)
        if x1 <= x <= x2 and y1 <= y <= y2:
            return True
    return False


GRAPH_NODES: dict[str, tuple[float, float]] = {
    "HUB_W": (18.0, 84.0),
    "N_NORTH": (48.0, 28.0),
    "N_MID_W": (34.0, 58.0),
    "N_MID_E": (62.0, 56.0),
    "N_SOUTH": (52.0, 88.0),
    "HUB_E": (76.0, 70.0),
}

GRAPH_ADJ: dict[str, list[tuple[str, float]]] = {
    "HUB_W": [("N_NORTH", 4.1), ("N_MID_W", 2.3), ("N_SOUTH", 3.4)],
    "N_NORTH": [("HUB_E", 4.2)],
    "N_MID_W": [("N_MID_E", 2.2)],
    "N_MID_E": [("HUB_E", 2.1)],
    "N_SOUTH": [("HUB_E", 3.5)],
    "HUB_E": [],
}

CORRIDOR_META: dict[str, dict[str, Any]] = {
    "A": {"label": "North Direct Corridor (Path A)", "dist_km": 4.8, "min": 7, "impact": 3},
    "B": {"label": "South Bypass Corridor (Path B)", "dist_km": 5.6, "min": 9, "impact": 2},
    "C": {"label": "Midtown Green Buffer (Path C)", "dist_km": 5.2, "min": 8, "impact": 1},
}


def run_graph_search(algo: str, active_zones: list[dict[str, Any]]) -> tuple[int, float]:
    t0 = time.perf_counter()
    goal = GRAPH_NODES["HUB_E"]
    dist: dict[str, float] = {"HUB_W": 0.0}
    visited: set[str] = set()
    frontier: set[str] = {"HUB_W"}

    def heuristic(nid: str) -> float:
        if algo == "Dijkstra":
            return 0.0
        p = GRAPH_NODES[nid]
        return math.hypot(goal[0] - p[0], goal[1] - p[1]) / 18.0

    while frontier:
        best = min(frontier, key=lambda nid: dist.get(nid, math.inf) + heuristic(nid))
        frontier.remove(best)
        visited.add(best)
        if best == "HUB_E":
            break
        for to_id, base_cost in GRAPH_ADJ.get(best, []):
            tx, ty = GRAPH_NODES[to_id]
            penalized = any(
                z["active"]
                and z["rect"][0] <= tx <= z["rect"][2]
                and z["rect"][1] <= ty <= z["rect"][3]
                for z in active_zones
            )
            cand = dist.get(best, math.inf) + base_cost + (1000.0 if penalized else 0.0)
            if cand < dist.get(to_id, math.inf):
                dist[to_id] = cand
                if to_id not in visited:
                    frontier.add(to_id)

    ms = max(0.1, round((time.perf_counter() - t0) * 1000.0, 2))
    return len(visited), ms


def evaluate_route_candidates(zones: list[dict[str, Any]], algo: str = "A*") -> list[dict[str, Any]]:
    active_zones = [z for z in zones if z["active"]]
    explored, ms = run_graph_search(algo, active_zones)
    out = []
    for pid in ("A", "B", "C"):
        meta = CORRIDOR_META[pid]
        hits = [z for z in active_zones if path_intersects_zone(pid, True, z["rect"])]
        blocked = len(hits) > 0
        cost = round(meta["dist_km"] + meta["impact"] * 0.6, 2)
        out.append(
            {
                "pathId": pid,
                "label": meta["label"],
                "algorithm": algo,
                "waypoints": PATHS[pid],
                "distanceKm": meta["dist_km"],
                "durationMin": meta["min"],
                "graphCost": round(cost + 999.0, 2) if blocked else cost,
                "exploredNodes": max(3, explored - (1 if pid == "A" else 0)) if algo == "A*" else 6,
                "computeMs": ms,
                "communityImpact": meta["impact"],
                "blockedByZone": blocked,
                "blockingReasons": [f"DEMO_ZONE_CONFLICT:{z['id']}" for z in hits],
            }
        )
    return out


def compute_priority_score(urgency: str, verified: bool, impact: int, operator_mission_count: int) -> float:
    ver_u = 95 if (urgency == "medical" and verified) else 45 if urgency == "medical" else 35
    pub_b = 92 if urgency == "medical" else 70 if urgency == "inspection" else 48
    fair = max(25, 100 - max(0, operator_mission_count - 1) * 18)
    low_imp = max(20, 100 - impact * 15)
    return round(ver_u * 0.40 + pub_b * 0.25 + fair * 0.20 + low_imp * 0.15, 1)


def utc_iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
