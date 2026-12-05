import { gridToWorld, worldToLatLon } from './bitmCampus';
import type {
  AltitudeBandId,
  AltitudeComparison,
  Mission,
  Neighborhood,
  PathId,
  Point2D,
  RouteCandidateResult,
  Zone,
} from './types';

// Pre-authored deterministic BITM Ballari simulation corridors (0..100 normalized campus grid)
export const PATHS: Record<PathId, Point2D[]> = {
  A: [
    [18, 84],
    [48, 28],
    [76, 70],
  ],
  B: [
    [18, 84],
    [52, 88],
    [76, 70],
  ],
  C: [
    [18, 84],
    [34, 58],
    [62, 56],
    [76, 70],
  ],
};

export function toLatLon(p: Point2D): { lat: number; lon: number } {
  const [wx, wz] = gridToWorld(p[0], p[1]);
  return worldToLatLon(wx, wz);
}

export function interpolatePath(id: PathId, progress: number): Point2D {
  const pts = PATHS[id];
  const clamped = Math.max(0, Math.min(1, progress));
  const segCount = pts.length - 1;
  const scaled = clamped * segCount;
  const idx = Math.min(segCount - 1, Math.floor(scaled));
  const t = scaled - idx;
  const a = pts[idx];
  const b = pts[idx + 1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function isZoneExpired(z: Zone, nowMs: number): boolean {
  const validMs = Date.parse(z.validUntil);
  return Number.isNaN(validMs) || nowMs > validMs;
}

export function pathIntersectsZone(pathId: PathId, zone: Zone): boolean {
  if (!zone.active) return false;
  const [x1, y1, x2, y2] = zone.rect;
  const samples = 48;
  for (let i = 0; i <= samples; i++) {
    const [x, y] = interpolatePath(pathId, i / samples);
    if (x >= x1 && x <= x2 && y >= y1 && y <= y2) {
      return true;
    }
  }
  return false;
}

// Deterministic graph search (A* & Dijkstra) over a 7-node simulated urban waypoint network
interface GraphNode {
  id: string;
  p: Point2D;
}
interface GraphEdge {
  to: string;
  cost: number;
}

const GRAPH_NODES: Record<string, GraphNode> = {
  HUB_W: { id: 'HUB_W', p: [8, 80] },
  N_NORTH: { id: 'N_NORTH', p: [50, 20] },
  N_MID_W: { id: 'N_MID_W', p: [34, 54] },
  N_MID_E: { id: 'N_MID_E', p: [68, 52] },
  N_SOUTH: { id: 'N_SOUTH', p: [50, 88] },
  HUB_E: { id: 'HUB_E', p: [92, 70] },
};

const GRAPH_ADJ: Record<string, GraphEdge[]> = {
  HUB_W: [
    { to: 'N_NORTH', cost: 4.1 },
    { to: 'N_MID_W', cost: 2.3 },
    { to: 'N_SOUTH', cost: 3.4 },
  ],
  N_NORTH: [{ to: 'HUB_E', cost: 4.2 }],
  N_MID_W: [{ to: 'N_MID_E', cost: 2.2 }],
  N_MID_E: [{ to: 'HUB_E', cost: 2.1 }],
  N_SOUTH: [{ to: 'HUB_E', cost: 3.5 }],
  HUB_E: [],
};

const CORRIDOR_META: Record<
  PathId,
  { label: string; nodes: string[]; baseDistKm: number; baseMin: number; baseImpact: number }
> = {
  A: {
    label: 'North Direct Corridor (Path A)',
    nodes: ['HUB_W', 'N_NORTH', 'HUB_E'],
    baseDistKm: 4.8,
    baseMin: 7,
    baseImpact: 3,
  },
  B: {
    label: 'South Bypass Corridor (Path B)',
    nodes: ['HUB_W', 'N_SOUTH', 'HUB_E'],
    baseDistKm: 5.6,
    baseMin: 9,
    baseImpact: 2,
  },
  C: {
    label: 'Midtown Green Buffer (Path C)',
    nodes: ['HUB_W', 'N_MID_W', 'N_MID_E', 'HUB_E'],
    baseDistKm: 5.2,
    baseMin: 8,
    baseImpact: 1,
  },
};

function runGraphSearch(
  algo: 'A*' | 'Dijkstra',
  blockedZones: Zone[]
): { exploredCount: number; computeMs: number } {
  const t0 = performance.now();
  const goal = GRAPH_NODES.HUB_E.p;
  const dist = new Map<string, number>([['HUB_W', 0]]);
  const visited = new Set<string>();
  const frontier = new Set<string>(['HUB_W']);

  const heuristic = (nodeId: string): number => {
    if (algo === 'Dijkstra') return 0;
    const p = GRAPH_NODES[nodeId].p;
    return Math.hypot(goal[0] - p[0], goal[1] - p[1]) / 18;
  };

  while (frontier.size > 0) {
    let best = '';
    let bestF = Infinity;
    for (const id of frontier) {
      const f = (dist.get(id) ?? Infinity) + heuristic(id);
      if (f < bestF) {
        bestF = f;
        best = id;
      }
    }
    if (!best) break;
    frontier.delete(best);
    visited.add(best);
    if (best === 'HUB_E') break;

    for (const edge of GRAPH_ADJ[best] ?? []) {
      const targetPt = GRAPH_NODES[edge.to].p;
      const penalized = blockedZones.some(
        (z) =>
          z.active &&
          targetPt[0] >= z.rect[0] &&
          targetPt[0] <= z.rect[2] &&
          targetPt[1] >= z.rect[1] &&
          targetPt[1] <= z.rect[3]
      );
      const edgeCost = edge.cost + (penalized ? 1000 : 0);
      const cand = (dist.get(best) ?? Infinity) + edgeCost;
      if (cand < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, cand);
        if (!visited.has(edge.to)) frontier.add(edge.to);
      }
    }
  }
  const computeMs = Math.max(0.1, Number((performance.now() - t0).toFixed(2)));
  return { exploredCount: visited.size, computeMs };
}

export function evaluateRouteCandidates(
  zones: Zone[],
  algorithm: 'A*' | 'Dijkstra' = 'A*'
): RouteCandidateResult[] {
  const activeZones = zones.filter((z) => z.active);
  const searchStats = runGraphSearch(algorithm, activeZones);

  return (['A', 'B', 'C'] as PathId[]).map((pathId) => {
    const meta = CORRIDOR_META[pathId];
    const hitZones = activeZones.filter((z) => pathIntersectsZone(pathId, z));
    const blockedByZone = hitZones.length > 0;
    const graphCost = Number((meta.baseDistKm + meta.baseImpact * 0.6).toFixed(2));
    return {
      pathId,
      label: meta.label,
      algorithm,
      waypoints: PATHS[pathId],
      distanceKm: meta.baseDistKm,
      durationMin: meta.baseMin,
      graphCost: blockedByZone ? graphCost + 999 : graphCost,
      exploredNodes:
        algorithm === 'A*' ? Math.max(3, searchStats.exploredCount - (pathId === 'A' ? 1 : 0)) : 6,
      computeMs: searchStats.computeMs,
      communityImpact: meta.baseImpact,
      blockedByZone,
      blockingReasons: hitZones.map((z) => `DEMO_ZONE_CONFLICT:${z.id}`),
    };
  });
}

export function evaluateAltitudeProfiles(
  pathId: PathId,
  zones: Zone[],
  neighborhoods: Neighborhood[]
): AltitudeComparison[] {
  const pts = PATHS[pathId];
  const touchesHighResidential = neighborhoods.some((nb) => {
    if (nb.noiseSensitivity !== 'HIGH') return false;
    const [x1, y1, x2, y2] = nb.rect;
    return pts.some(([x, y]) => x >= x1 && x <= x2 && y >= y1 && y <= y2);
  });

  const activeMaxCap = zones
    .filter((z) => z.active && pathIntersectsZone(pathId, z))
    .reduce((min, z) => Math.min(min, z.maxAltitudeM), 120);

  const profiles: { band: AltitudeBandId; meters: number; baseScore: number }[] = [
    { band: '60m', meters: 60, baseScore: touchesHighResidential ? 82 : 48 },
    { band: '90m', meters: 90, baseScore: touchesHighResidential ? 54 : 34 },
    { band: '110m', meters: 110, baseScore: touchesHighResidential ? 38 : 26 },
  ];

  return profiles.map((p) => {
    const permitted = p.meters <= activeMaxCap;
    const label =
      p.baseScore >= 70
        ? 'HIGH_PROXY'
        : p.baseScore >= 45
          ? 'MODERATE_PROXY'
          : 'LOW_PROXY';
    return {
      band: p.band,
      meters: p.meters,
      estimatedImpactLabel: label,
      impactScore: p.baseScore,
      permitted,
      note: !permitted
        ? `Exceeds active demo zone ceiling (${activeMaxCap}m)`
        : touchesHighResidential && p.meters >= 90
          ? 'Illustrative proxy: higher corridor may reduce perceived residential noise (not measured dB)'
          : 'Illustrative baseline transit profile over configured land-use zones',
    };
  });
}

// Proposed prototype priority weights from PRD Section 7 Pillar 2:
// 40% verified urgency + 25% public benefit + 20% fair-share + 15% low community impact
export function computePriorityBreakdown(m: Pick<Mission, 'urgency' | 'verified' | 'impact'>, operatorMissionCount: number) {
  const verifiedUrgency = m.urgency === 'medical' && m.verified ? 95 : m.urgency === 'medical' ? 45 : 35;
  const publicBenefit = m.urgency === 'medical' ? 92 : m.urgency === 'inspection' ? 70 : 48;
  const fairShare = Math.max(25, 100 - Math.max(0, operatorMissionCount - 1) * 18);
  const lowImpact = Math.max(20, 100 - m.impact * 15);

  const score = Number(
    (
      verifiedUrgency * 0.4 +
      publicBenefit * 0.25 +
      fairShare * 0.2 +
      lowImpact * 0.15
    ).toFixed(1)
  );

  return {
    score,
    weights: {
      verifiedUrgency: { weight: 40, value: verifiedUrgency },
      publicBenefit: { weight: 25, value: publicBenefit },
      fairShare: { weight: 20, value: fairShare },
      lowImpact: { weight: 15, value: lowImpact },
    },
  };
}
