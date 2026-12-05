// Authoritative FastAPI + SQLite client bridge with deterministic local-fixture fallback.
// The UI never decides eligibility; it invokes backend endpoints or fixture guards.
import { useSyncExternalStore } from 'react';
import {
  HttpApiError,
  apiFetch,
  buildWsUrl,
  type BackendMode,
  type WsSnapshotMsg,
  type WsTelemetryBatch,
} from './apiClient';
import {
  PATHS,
  computePriorityBreakdown,
  evaluateAltitudeProfiles,
  evaluateRouteCandidates,
  interpolatePath,
  isZoneExpired,
  pathIntersectsZone,
  toLatLon,
} from './routing';
import type {
  AltitudeBandId,
  AppState,
  Complaint,
  Mission,
  PathId,
  Role,
  TelemetryHealth,
  UrgencyKind,
  Zone,
} from './types';

export type {
  Role,
  Mission,
  AppState,
  TelemetryHealth,
  PathId,
  AltitudeBandId,
  UrgencyKind,
  Zone,
  Complaint,
  BackendMode,
};
export { PATHS, evaluateAltitudeProfiles, evaluateRouteCandidates, computePriorityBreakdown, toLatLon };

export class ApiError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message);
  }
}

export const ZONE = {
  name: 'Demo exclusion (synthetic)',
  rect: [38, 8, 62, 42] as [number, number, number, number],
};

export const pos = interpolatePath;

export const hits = (id: PathId, active: boolean): boolean => {
  if (!active) return false;
  const z: Zone = {
    id: 'Z-1',
    name: ZONE.name,
    type: 'TEMP_MEDICAL_CORRIDOR',
    active: true,
    rect: ZONE.rect,
    maxAltitudeM: 120,
    source: 'SYNTHETIC DEMO',
    updatedAt: '',
    validUntil: '',
    revision: 1,
    isDemo: true,
  };
  return pathIntersectsZone(id, z);
};

const mkMission = (
  o: Partial<Mission> & Pick<Mission, 'id' | 'seq'>
): Mission => {
  const base: Mission = {
    owner: 'op1',
    purpose: 'Parcel delivery',
    droneId: 'UAV-001',
    origin: 'BITM Admin Gate Pad',
    destination: 'Porthole Hostel East',
    timeWindow: '18:00–18:30',
    urgency: 'commercial',
    verified: false,
    evidenceRef: '',
    cameraRequired: false,
    payload: 1,
    impact: 2,
    version: 1,
    pathId: 'A',
    altitudeBand: '90m',
    status: 'SUBMITTED',
    accepted: false,
    reserved: false,
    progress: 0,
    deviationFlagged: false,
    priorityScore: 54.0,
    ...o,
  };
  base.priorityScore = computePriorityBreakdown(base, 1).score;
  return base;
};

function createSeed(): AppState {
  const now = Date.now();
  const futureIso = new Date(now + 12 * 3600 * 1000).toISOString();
  const nowIso = new Date(now).toISOString();

  return {
    user: null,
    neighborhoods: [
      {
        id: 'nb-bitm-core',
        name: 'BITM Academic & Admin Quad',
        district: 'Jnana Gangotri Campus, Ballari',
        noiseSensitivity: 'HIGH',
        activeResidents: 412,
        rect: [22, 34, 66, 86],
      },
      {
        id: 'nb-bitm-hostel',
        name: 'BITM Hostels & Sports Field',
        district: 'East Campus Boundary, Ballari',
        noiseSensitivity: 'MODERATE',
        activeResidents: 289,
        rect: [62, 18, 92, 76],
      },
    ],
    drones: [
      {
        id: 'UAV-001',
        owner: 'op1',
        name: 'Courier-1',
        model: 'Quad-L2 Civic',
        weightKg: 3.2,
        payloadLimit: 2,
        enduranceMin: 34,
        batteryPct: 92,
        source: 'SIMULATED',
      },
      {
        id: 'UAV-002',
        owner: 'op1',
        name: 'Medic-2',
        model: 'Hexa-Med Express',
        weightKg: 5.8,
        payloadLimit: 5,
        enduranceMin: 46,
        batteryPct: 96,
        source: 'SIMULATED',
      },
    ],
    missions: [
      mkMission({
        id: 'M-001',
        seq: 1,
        purpose: 'Parcel delivery',
        droneId: 'UAV-001',
        cameraRequired: false,
      }),
    ],
    zones: [
      {
        id: 'Z-1',
        name: 'North Academic Solar Roof Hold (Synthetic)',
        type: 'TEMP_MEDICAL_CORRIDOR',
        active: false,
        rect: ZONE.rect,
        maxAltitudeM: 120,
        source: 'SYNTHETIC DEMO · BITM Campus Feed',
        updatedAt: nowIso,
        validUntil: futureIso,
        revision: 1,
        isDemo: true,
      },
      {
        id: 'Z-2',
        name: 'Central Twin-Dome Courtyard Quiet Buffer',
        type: 'SCHOOL_QUIET_ZONE',
        active: false,
        rect: [28, 46, 46, 66],
        maxAltitudeM: 75,
        source: 'SYNTHETIC DEMO · Campus Charter',
        updatedAt: nowIso,
        validUntil: futureIso,
        revision: 1,
        isDemo: true,
      },
    ],
    zone: false,
    policy: {
      version: 1,
      neighborhoodId: 'nb-bitm-core',
      capacity: 3,
      reserved: 0,
      consumed: 0,
      quiet: '22:00-06:00',
      noiseTolerance: 'Balanced',
      cameraPolicy: 'Transit-only blur',
      maxSimultaneousDrones: 5,
      perOperatorCap: 4,
      updatedAt: nowIso,
    },
    preferences: [
      {
        id: 'PREF-1',
        userId: 'res-seed',
        neighborhoodId: 'nb-bitm-core',
        quietHoursPref: '22:00-06:00',
        noiseTolerance: 'Strict',
        cameraRule: 'Transit-only blur',
        note: 'Maintain higher altitude over BITM classrooms and central hostel wings.',
        submittedAt: nowIso,
      },
    ],
    complaints: [
      {
        id: 'CMP-001',
        residentId: 'res1',
        neighborhoodId: 'nb-bitm-core',
        category: 'Noise',
        occurredAt: 'Today 17:45',
        area: 'BITM Porthole Hostel & Sports Ground',
        description: 'Repeated hovering sound near hostel terrace during study hours.',
        status: 'UNDER_REVIEW',
        candidateMissionIds: ['M-001'],
        duplicateGroupCount: 1,
        resolutionNote: 'Pending authority telemetry cross-check (candidate match is not proof).',
        createdAt: nowIso,
      },
    ],
    pairings: [],
    audit: [
      {
        id: 'AUD-001',
        t: nowIso,
        actor: 'system',
        entityId: 'nb-bitm-core',
        ev: 'FIXTURES_SEEDED',
        reason: 'BITM Ballari 3D campus simulation initialized (15.1683 N, 76.8504 E, 473m ASL)',
        policyVersion: 1,
      },
    ],
    tele: {},
    replayHistory: {},
    weather: {
      status: 'OK',
      windKmh: 12,
      condition: 'Clear sky · BITM Ballari cached fixture (473m ASL)',
      source: 'LOCAL_CACHED_FIXTURE',
      observedAt: nowIso,
    },
    frozen: false,
    now,
    n: 1,
  };
}

let s: AppState = createSeed();
const listeners = new Set<() => void>();
const modeListeners = new Set<() => void>();
let auditSeq = 2;
let backendMode: BackendMode = import.meta.env.VITEST ? 'offline' : 'checking';
let sessionToken: string | null = null;
let wsConn: WebSocket | null = null;

const notifyAll = (): void => {
  listeners.forEach((l) => l());
};

const setBackendMode = (next: BackendMode): void => {
  if (backendMode === next) return;
  backendMode = next;
  modeListeners.forEach((l) => l());
};

const applyRemoteState = (next: AppState): void => {
  s = next;
  notifyAll();
};

const closeTelemetryWs = (): void => {
  if (wsConn) {
    wsConn.close();
    wsConn = null;
  }
};

const ensureTelemetryWs = (): void => {
  if (
    backendMode !== 'live' ||
    typeof WebSocket === 'undefined' ||
    !s.user ||
    !['operator', 'authority', 'presenter'].includes(s.user.role)
  ) {
    closeTelemetryWs();
    return;
  }
  if (wsConn && (wsConn.readyState === WebSocket.OPEN || wsConn.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    const ws = new WebSocket(buildWsUrl(sessionToken));
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsSnapshotMsg | WsTelemetryBatch;
        if (msg.type === 'snapshot' && msg.state) {
          applyRemoteState(msg.state);
        } else if (msg.type === 'telemetry_batch' && Array.isArray(msg.updates)) {
          const draft = structuredClone(s);
          draft.now = msg.now || Date.now();
          let needRefresh = false;
          for (const u of msg.updates) {
            const normX = Math.max(5, Math.min(95, 50 + (u.longitude - 76.8504) / (0.000037 * 0.68)));
            const normY = Math.max(5, Math.min(95, 50 - (u.latitude - 15.1683) / (0.000036 * 0.56)));
            draft.tele[u.drone_id] = {
              last: [normX, normY],
              lat: u.latitude,
              lon: u.longitude,
              altitudeM: u.altitude_m,
              altitudeDatum: u.altitude_datum,
              accuracyM: null,
              lastAt: draft.now,
              seq: u.sequence,
              source: 'SIMULATED',
            };
            const m = draft.missions.find((x) => x.id === u.mission_id);
            if (m && m.status === 'SIM_ACTIVE') {
              m.progress = Math.min(1, Number((m.progress + 0.08).toFixed(3)));
              if (m.progress >= 1) needRefresh = true;
            }
          }
          s = draft;
          notifyAll();
          if (needRefresh) {
            void apiFetch<AppState>('/api/v1/state', { token: sessionToken })
              .then(applyRemoteState)
              .catch(() => undefined);
          }
        }
      } catch {
        // Ignore malformed WS message
      }
    };
    ws.onclose = () => {
      if (wsConn === ws) wsConn = null;
    };
    wsConn = ws;
  } catch {
    wsConn = null;
  }
};

let bridgePromise: Promise<void> | null = null;

export function initBackendBridge(): Promise<void> {
  if (import.meta.env.VITEST) return Promise.resolve();
  if (bridgePromise) return bridgePromise;
  bridgePromise = (async () => {
    try {
      await apiFetch('/api/v1/health', { timeoutMs: 2500 });
      setBackendMode('live');
      const st = await apiFetch<AppState>('/api/v1/state', { token: sessionToken, timeoutMs: 4000 });
      applyRemoteState(st);
      ensureTelemetryWs();
    } catch {
      setBackendMode('offline');
      closeTelemetryWs();
    }
  })();
  return bridgePromise;
}

async function ensureBridgeReady(): Promise<void> {
  if (backendMode === 'checking') {
    await initBackendBridge();
  }
}

async function remoteStateCall(path: string, method: string, body?: unknown): Promise<void> {
  try {
    const st = await apiFetch<AppState>(path, { method, body, token: sessionToken });
    applyRemoteState(st);
    ensureTelemetryWs();
  } catch (e) {
    if (e instanceof HttpApiError) throw new ApiError(e.code, e.message);
    throw e;
  }
}

const mut = (fn: (draft: AppState) => void): void => {
  const draft = structuredClone(s);
  fn(draft);
  s = draft;
  notifyAll();
};

const log = (d: AppState, ev: string, reason = '', entityId = 'system'): void => {
  auditSeq += 1;
  d.audit.unshift({
    id: `AUD-${String(auditSeq).padStart(3, '0')}`,
    t: new Date(d.now || Date.now()).toISOString(),
    actor: d.user?.id ?? 'system',
    entityId,
    ev,
    reason,
    policyVersion: d.policy.version,
  });
};

const need = (...roles: Role[]): void => {
  if (!s.user || !roles.includes(s.user.role)) {
    throw new ApiError(403, 'Role not permitted');
  }
};

const findMission = (d: AppState, id: string): Mission => {
  const m = d.missions.find((x) => x.id === id);
  if (!m) throw new ApiError(404, 'Mission not available');
  if (d.user?.role === 'operator' && m.owner !== d.user.id) {
    throw new ApiError(404, 'Mission not available');
  }
  return m;
};

const runAssessment = (d: AppState, m: Mission): void => {
  const reasons: string[] = [];
  const drone = d.drones.find((dr) => dr.id === m.droneId);
  const expiredZone = d.zones.some((z) => isZoneExpired(z, d.now));
  const hitZones = d.zones.filter((z) => z.active && pathIntersectsZone(m.pathId, z));
  const hitPrimaryFlag = hits(m.pathId, d.zone);

  if (expiredZone) {
    reasons.push('ZONE_SOURCE_EXPIRED');
  }
  if (hitZones.length > 0 || hitPrimaryFlag) {
    reasons.push('DEMO_ZONE_CONFLICT');
  }
  if (!drone || drone.batteryPct < 25) {
    reasons.push('BATTERY_BELOW_RESERVE_THRESHOLD');
  }
  if (m.payload > (drone?.payloadLimit ?? 0)) {
    reasons.push('PAYLOAD_EXCEEDS_LIMIT');
  }
  if (m.cameraRequired && d.policy.cameraPolicy === 'No residential recording') {
    reasons.push('COMMUNITY_CAMERA_POLICY_REVIEW');
  }
  const altMeters = Number(m.altitudeBand.replace('m', ''));
  const altCeilingBlocked = hitZones.some((z) => altMeters > z.maxAltitudeM);
  if (altCeilingBlocked) {
    reasons.push('ALTITUDE_EXCEEDS_ZONE_CEILING');
  }

  let check: 'PASS' | 'BLOCKED' | 'UNKNOWN' = 'PASS';
  if (expiredZone || d.weather.status === 'UNKNOWN') {
    check = 'UNKNOWN';
  } else if (
    hitZones.length > 0 ||
    hitPrimaryFlag ||
    !drone ||
    drone.batteryPct < 25 ||
    m.payload > drone.payloadLimit ||
    altCeilingBlocked
  ) {
    check = 'BLOCKED';
  }

  const maxZoneRev = d.zones.reduce((mx, z) => Math.max(mx, z.revision), 1);
  m.result = {
    check,
    reasons,
    version: m.version,
    zoneRevision: maxZoneRev,
    policyVersion: d.policy.version,
    assessedAt: new Date(d.now).toISOString(),
    batteryFeasible: Boolean(drone && drone.batteryPct >= 25),
    weatherStatus: d.weather.status,
  };

  const opMissions = d.missions.filter((x) => x.owner === m.owner).length;
  m.priorityScore = computePriorityBreakdown(m, opMissions).score;

  if (check !== 'PASS') {
    m.status = 'REVIEW_REQUIRED';
  } else if (m.reserved) {
    m.status = 'RESERVED';
  } else if (m.accepted) {
    m.status = 'ACCEPTED_CONDITIONS';
  } else {
    m.status = 'ELIGIBLE';
  }
};

export const proposalFor = (m: Mission, zoneActive: boolean, zones?: Zone[]): PathId | null => {
  if (m.result?.check !== 'BLOCKED') return null;
  const activeZones = (zones ?? []).filter((z) => z.active);
  const candidates: PathId[] = ['B', 'C'];
  for (const cand of candidates) {
    if (cand === m.pathId) continue;
    const hitLegacy = cand === 'B' ? hits('B', zoneActive) : false;
    const hitList = activeZones.some((z) => pathIntersectsZone(cand, z));
    if (!hitLegacy && !hitList) return cand;
  }
  return null;
};

const rank = (m: Mission): number =>
  (m.urgency === 'medical' && m.verified ? 0 : 1) * 1e6 + m.seq;

export const queue = (d: AppState): Mission[] =>
  d.missions
    .filter((m) => m.status === 'ACCEPTED_CONDITIONS')
    .sort((a, b) => rank(a) - rank(b));

export const health = (d: AppState, id: string): TelemetryHealth => {
  const t = d.tele[id];
  if (!t) return 'UNKNOWN';
  return d.now - t.lastAt > 5000 ? 'STALE' : 'ONLINE';
};

export const api = {
  login(role: Role): void | Promise<void> {
    if (import.meta.env.VITEST) {
      const names: Record<Role, { id: string; name: string }> = {
        resident: { id: 'res1', name: 'Ananya Rao (Resident)' },
        operator: { id: 'op1', name: 'Vikram Nair (Fleet Operator)' },
        authority: { id: 'auth1', name: 'Dr. Meera Iyer (Demo Authority)' },
        presenter: { id: 'pres1', name: 'Demo Presenter' },
      };
      mut((d) => {
        d.user = {
          id: names[role].id,
          name: names[role].name,
          role,
          neighborhoodId: 'nb-bitm-core',
        };
        log(d, 'SESSION_STARTED', `Signed in as ${role}`, names[role].id);
      });
      return;
    }
    return ensureBridgeReady().then(() => {
      if (backendMode === 'live') {
        return apiFetch<{ token: string; state: AppState }>('/api/v1/auth/login', {
          method: 'POST',
          body: { role },
        }).then((res) => {
          sessionToken = res.token;
          applyRemoteState(res.state);
          ensureTelemetryWs();
        });
      }
      const names: Record<Role, { id: string; name: string }> = {
        resident: { id: 'res1', name: 'Ananya Rao (Resident)' },
        operator: { id: 'op1', name: 'Vikram Nair (Fleet Operator)' },
        authority: { id: 'auth1', name: 'Dr. Meera Iyer (Demo Authority)' },
        presenter: { id: 'pres1', name: 'Demo Presenter' },
      };
      mut((d) => {
        d.user = {
          id: names[role].id,
          name: names[role].name,
          role,
          neighborhoodId: 'nb-bitm-core',
        };
        log(d, 'SESSION_STARTED', `Signed in as ${role}`, names[role].id);
      });
    });
  },

  logout(): void | Promise<void> {
    if (backendMode === 'live') {
      const tok = sessionToken;
      sessionToken = null;
      closeTelemetryWs();
      return apiFetch<{ state: AppState }>('/api/v1/auth/logout', {
        method: 'POST',
        token: tok,
      }).then((res) => applyRemoteState(res.state));
    }
    mut((d) => {
      if (d.user) log(d, 'SESSION_ENDED', d.user.role, d.user.id);
      d.user = null;
    });
  },

  addDrone(
    id: string,
    name: string,
    limit: number,
    opts?: { model?: string; weightKg?: number; enduranceMin?: number }
  ): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall('/api/v1/drones', 'POST', { id, name, limit, ...opts });
    }
    need('operator');
    mut((d) => {
      const cleanId = id.trim();
      if (!cleanId || !(limit > 0)) {
        throw new ApiError(422, 'ID and positive payload limit required');
      }
      if (d.drones.some((x) => x.id === cleanId)) {
        throw new ApiError(409, 'Duplicate drone ID');
      }
      d.drones.push({
        id: cleanId,
        owner: d.user!.id,
        name: name.trim() || cleanId,
        model: opts?.model?.trim() || 'Civic Multi-Rotor',
        weightKg: opts?.weightKg && opts.weightKg > 0 ? opts.weightKg : 3.5,
        payloadLimit: limit,
        enduranceMin: opts?.enduranceMin && opts.enduranceMin > 0 ? opts.enduranceMin : 35,
        batteryPct: 95,
        source: 'SIMULATED',
      });
      log(d, 'DRONE_REGISTERED', `${cleanId} (limit ${limit} kg)`, cleanId);
    });
  },

  createMission(i: {
    purpose: string;
    droneId: string;
    urgency: UrgencyKind;
    payload: number;
    origin?: string;
    destination?: string;
    timeWindow?: string;
    evidenceRef?: string;
    cameraRequired?: boolean;
    altitudeBand?: AltitudeBandId;
  }): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall('/api/v1/missions', 'POST', i);
    }
    need('operator');
    mut((d) => {
      const dr = d.drones.find((x) => x.id === i.droneId);
      if (!i.purpose.trim() || !dr) {
        throw new ApiError(422, 'Purpose and a registered drone are required');
      }
      if (i.payload < 0 || i.payload > dr.payloadLimit) {
        throw new ApiError(422, `Payload exceeds declared limit (${dr.payloadLimit} kg)`);
      }
      if (
        d.missions.some(
          (m) =>
            m.owner === d.user!.id &&
            m.purpose === i.purpose.trim() &&
            m.droneId === i.droneId &&
            m.status !== 'CANCELLED'
        )
      ) {
        throw new ApiError(409, 'Duplicate submission');
      }
      d.n += 1;
      const newId = `M-${String(d.n).padStart(3, '0')}`;
      const mission = mkMission({
        id: newId,
        seq: d.n,
        owner: d.user!.id,
        purpose: i.purpose.trim(),
        droneId: i.droneId,
        urgency: i.urgency,
        payload: i.payload,
        origin: i.origin?.trim() || 'BITM Admin Gate Pad',
        destination: i.destination?.trim() || 'Porthole Hostel East',
        timeWindow: i.timeWindow?.trim() || '18:00–18:30',
        evidenceRef: i.evidenceRef?.trim() || '',
        cameraRequired: Boolean(i.cameraRequired),
        altitudeBand: i.altitudeBand || '90m',
        impact: i.urgency === 'medical' ? 2 : 2,
      });
      d.missions.push(mission);
      log(d, 'MISSION_SUBMITTED', `${i.urgency} (urgency unverified)`, newId);
    });
  },

  assess(id: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/assess`, 'POST');
    }
    need('operator', 'authority');
    mut((d) => {
      const m = findMission(d, id);
      if (['RESERVED', 'SIM_ACTIVE', 'COMPLETED', 'CANCELLED'].includes(m.status)) {
        throw new ApiError(409, 'Mission no longer assessable');
      }
      runAssessment(d, m);
      log(
        d,
        'ASSESSED',
        `${m.result!.check} ${m.result!.reasons.join(',') || 'CLEAR'}`,
        m.id
      );
    });
  },

  selectPath(id: string, pathId: PathId): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/path`, 'POST', { pathId });
    }
    need('operator');
    mut((d) => {
      const m = findMission(d, id);
      if (['RESERVED', 'SIM_ACTIVE', 'COMPLETED', 'CANCELLED'].includes(m.status)) {
        throw new ApiError(409, 'Cannot change path after reservation');
      }
      m.pathId = pathId;
      m.version += 1;
      m.accepted = false;
      m.result = undefined;
      m.status = 'REVIEW_REQUIRED';
      log(d, 'MISSION_PATH_CHANGED', `path ${pathId}, v${m.version} (re-assessment required)`, m.id);
    });
  },

  selectAltitude(id: string, band: AltitudeBandId): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/altitude`, 'POST', {
        altitudeBand: band,
      });
    }
    need('operator');
    mut((d) => {
      const m = findMission(d, id);
      if (['RESERVED', 'SIM_ACTIVE', 'COMPLETED', 'CANCELLED'].includes(m.status)) {
        throw new ApiError(409, 'Cannot change altitude profile after reservation');
      }
      m.altitudeBand = band;
      m.version += 1;
      m.accepted = false;
      m.result = undefined;
      m.status = 'REVIEW_REQUIRED';
      log(
        d,
        'ALTITUDE_PROFILE_CHANGED',
        `profile ${band}, v${m.version} (re-assessment required)`,
        m.id
      );
    });
  },

  accept(id: string, chosenPath?: PathId): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/accept`, 'POST', {
        chosenPath: chosenPath ?? null,
      });
    }
    need('operator');
    mut((d) => {
      const m = findMission(d, id);
      if (!m.result || m.result.version !== m.version) {
        throw new ApiError(409, 'Assessment stale: run checks again');
      }
      if (m.result.check === 'UNKNOWN') {
        throw new ApiError(409, 'Unknown data state cannot be accepted: resolve stale sources first');
      }
      if (m.result.check === 'BLOCKED') {
        const alt = chosenPath ?? proposalFor(m, d.zone, d.zones);
        if (!alt) {
          throw new ApiError(422, 'No prepared alternative: manual review');
        }
        m.pathId = alt;
        m.version += 1;
      }
      m.accepted = true;
      runAssessment(d, m);
      if (m.result!.check !== 'PASS') {
        throw new ApiError(409, 'Recheck still blocked');
      }
      log(d, 'CONDITIONS_ACCEPTED', `path ${m.pathId}, alt ${m.altitudeBand}, v${m.version}`, m.id);
    });
  },

  verifyUrgency(id: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/verify`, 'POST');
    }
    need('authority');
    mut((d) => {
      const m = findMission(d, id);
      m.verified = true;
      const opCount = d.missions.filter((x) => x.owner === m.owner).length;
      m.priorityScore = computePriorityBreakdown(m, opCount).score;
      log(d, 'URGENCY_VERIFIED', `${m.id} verified by authority`, m.id);
    });
  },

  reserve(id: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/reserve`, 'POST');
    }
    need('authority');
    let fail = '';
    mut((d) => {
      const m = findMission(d, id);
      const q = queue(d);
      if (
        m.status !== 'ACCEPTED_CONDITIONS' ||
        m.result?.check !== 'PASS' ||
        m.result.version !== m.version
      ) {
        throw new ApiError(409, 'Not accepted, or assessment is stale');
      }
      if (q[0]?.id !== m.id) {
        throw new ApiError(
          409,
          `Waiting behind ${q[0]?.id ?? 'earlier request'} (priority, then waiting time)`
        );
      }
      const activeForOp = d.missions.filter(
        (x) => x.owner === m.owner && (x.status === 'RESERVED' || x.status === 'SIM_ACTIVE')
      ).length;
      if (activeForOp >= d.policy.perOperatorCap) {
        m.status = 'DEFERRED';
        fail = `Fair-share cap reached (${activeForOp}/${d.policy.perOperatorCap} active for operator)`;
        log(d, 'DEFERRED', 'FAIR_SHARE_CAP', m.id);
        return;
      }
      if (d.policy.reserved + d.policy.consumed + m.impact > d.policy.capacity) {
        m.status = 'DEFERRED';
        log(d, 'DEFERRED', 'CAPACITY_FULL', m.id);
        fail = `Capacity full (${d.policy.reserved + d.policy.consumed}/${d.policy.capacity}); this ${m.urgency} request waits`;
        return;
      }
      d.policy.reserved += m.impact;
      m.reserved = true;
      m.status = 'RESERVED';
      log(d, 'DEMO_RESERVATION', `Reserved ${m.impact} impact units for ${m.id}`, m.id);
    });
    if (fail) throw new ApiError(409, fail);
  },

  start(id: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/start`, 'POST');
    }
    need('operator');
    mut((d) => {
      const m = findMission(d, id);
      if (m.status !== 'RESERVED') throw new ApiError(409, 'Reserve first');
      m.status = 'SIM_ACTIVE';
      m.progress = 0;
      const pt = pos(m.pathId, 0);
      const { lat, lon } = toLatLon(pt);
      const altM = Number(m.altitudeBand.replace('m', ''));
      const ts = new Date(d.now).toISOString();
      d.tele[m.droneId] = {
        last: pt,
        lat,
        lon,
        altitudeM: altM,
        altitudeDatum: 'AGL_SIMULATED',
        accuracyM: null,
        lastAt: d.now,
        seq: 0,
        source: 'SIMULATED',
      };
      d.replayHistory[m.id] = [
        {
          missionId: m.id,
          seq: 0,
          progress: 0,
          point: pt,
          lat,
          lon,
          altitudeM: altM,
          timestamp: ts,
          event: 'SIM_STARTED',
        },
      ];
      log(d, 'SIM_STARTED', `${m.id} (${m.pathId} @ ${m.altitudeBand})`, m.id);
    });
  },

  cancel(id: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/missions/${encodeURIComponent(id)}/cancel`, 'POST');
    }
    need('operator', 'authority');
    mut((d) => {
      const m = findMission(d, id);
      if (['COMPLETED', 'CANCELLED'].includes(m.status)) {
        throw new ApiError(409, 'Already finished');
      }
      if (m.reserved) {
        d.policy.reserved = Math.max(0, d.policy.reserved - m.impact);
        m.reserved = false;
      }
      m.status = 'CANCELLED';
      log(d, 'CANCELLED', 'Reserved units released', m.id);
    });
  },

  setCapacity(n: number): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall('/api/v1/neighborhoods/policy', 'PUT', { capacity: n });
    }
    need('authority');
    mut((d) => {
      if (!(n >= 0) || !Number.isFinite(n)) throw new ApiError(422, 'Invalid capacity');
      d.policy.capacity = Math.round(n);
      d.policy.version += 1;
      d.policy.updatedAt = new Date(d.now).toISOString();
      log(d, 'POLICY_UPDATED', `v${d.policy.version} capacity ${d.policy.capacity}`, d.policy.neighborhoodId);
    });
  },

  updatePolicy(updates: {
    capacity?: number;
    quiet?: string;
    noiseTolerance?: 'Strict' | 'Balanced' | 'Permissive';
    cameraPolicy?: 'Transit-only blur' | 'No residential recording' | 'Authorized audit only';
  }): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall('/api/v1/neighborhoods/policy', 'PUT', updates);
    }
    need('authority');
    mut((d) => {
      if (updates.capacity !== undefined) {
        if (!(updates.capacity >= 0)) throw new ApiError(422, 'Invalid capacity');
        d.policy.capacity = Math.round(updates.capacity);
      }
      if (updates.quiet !== undefined && updates.quiet.trim()) {
        d.policy.quiet = updates.quiet.trim();
      }
      if (updates.noiseTolerance) {
        d.policy.noiseTolerance = updates.noiseTolerance;
      }
      if (updates.cameraPolicy) {
        d.policy.cameraPolicy = updates.cameraPolicy;
      }
      d.policy.version += 1;
      d.policy.updatedAt = new Date(d.now).toISOString();
      log(
        d,
        'POLICY_UPDATED',
        `v${d.policy.version} · quiet ${d.policy.quiet} · ${d.policy.noiseTolerance}`,
        d.policy.neighborhoodId
      );
    });
  },

  preference(
    note: string,
    opts?: {
      neighborhoodId?: string;
      quietHoursPref?: string;
      noiseTolerance?: 'Strict' | 'Balanced' | 'Permissive';
      cameraRule?: string;
    }
  ): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall('/api/v1/preferences', 'POST', { note, ...opts });
    }
    need('resident');
    mut((d) => {
      const clean = note.trim();
      d.preferences.unshift({
        id: `PREF-${d.preferences.length + 1}`,
        userId: d.user!.id,
        neighborhoodId: opts?.neighborhoodId || 'nb-kora',
        quietHoursPref: opts?.quietHoursPref || d.policy.quiet,
        noiseTolerance: opts?.noiseTolerance || 'Strict',
        cameraRule: opts?.cameraRule || 'Transit-only blur',
        note: clean || '(policy preference submitted)',
        submittedAt: new Date(d.now).toISOString(),
      });
      log(d, 'PREFERENCE_SUBMITTED', clean || '(none)', opts?.neighborhoodId || 'nb-kora');
    });
  },

  setZone(on: boolean, zoneId = 'Z-1'): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/zones/${encodeURIComponent(zoneId)}`, 'POST', { active: on });
    }
    need('authority', 'presenter');
    mut((d) => {
      const target = d.zones.find((z) => z.id === zoneId) ?? d.zones[0];
      if (target) {
        target.active = on;
        target.revision += 1;
        target.updatedAt = new Date(d.now).toISOString();
        target.validUntil = new Date(d.now + 12 * 3600 * 1000).toISOString();
      }
      d.zone = d.zones.some((z) => z.id === 'Z-1' && z.active);
      log(
        d,
        on ? 'ZONE_ACTIVATED' : 'ZONE_CLEARED',
        `${target?.id ?? zoneId} synthetic rev ${target?.revision ?? 1}`,
        target?.id ?? zoneId
      );

      if (on && target) {
        d.missions.forEach((m) => {
          if (
            ['SUBMITTED', 'ELIGIBLE', 'ACCEPTED_CONDITIONS', 'RESERVED', 'SIM_ACTIVE'].includes(
              m.status
            ) &&
            pathIntersectsZone(m.pathId, target)
          ) {
            m.result = {
              check: 'BLOCKED',
              reasons: ['DEMO_ZONE_CONFLICT'],
              version: m.version,
              zoneRevision: target.revision,
              policyVersion: d.policy.version,
              assessedAt: new Date(d.now).toISOString(),
              batteryFeasible: true,
              weatherStatus: d.weather.status,
            };
            m.status = 'REVIEW_REQUIRED';
            log(d, 'REVIEW_FLAGGED', `${m.id} intersects ${target.id}`, m.id);
          }
        });
      }
    });
  },

  submitComplaint(input: {
    neighborhoodId: string;
    category: Complaint['category'];
    occurredAt: string;
    area: string;
    description: string;
  }): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall('/api/v1/complaints', 'POST', input);
    }
    need('resident');
    mut((d) => {
      if (!input.area.trim() || !input.description.trim()) {
        throw new ApiError(422, 'Area and description are required to file a complaint');
      }
      const candidates = d.missions
        .filter((m) => ['SIM_ACTIVE', 'COMPLETED', 'RESERVED'].includes(m.status))
        .map((m) => m.id);
      const dupes = d.complaints.filter(
        (c) =>
          c.neighborhoodId === input.neighborhoodId &&
          c.category === input.category &&
          c.status !== 'DISMISSED'
      );
      dupes.forEach((c) => {
        c.duplicateGroupCount += 1;
      });
      const id = `CMP-${String(d.complaints.length + 1).padStart(3, '0')}`;
      d.complaints.unshift({
        id,
        residentId: d.user!.id,
        neighborhoodId: input.neighborhoodId,
        category: input.category,
        occurredAt: input.occurredAt.trim() || 'Just now',
        area: input.area.trim(),
        description: input.description.trim(),
        status: 'SUBMITTED',
        candidateMissionIds: candidates,
        duplicateGroupCount: dupes.length + 1,
        resolutionNote: '',
        createdAt: new Date(d.now).toISOString(),
      });
      log(d, 'COMPLAINT_SUBMITTED', `${input.category} in ${input.area.trim()}`, id);
    });
  },

  reviewComplaint(id: string, status: Complaint['status'], resolutionNote: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/complaints/${encodeURIComponent(id)}`, 'PATCH', {
        status,
        resolutionNote,
      });
    }
    need('authority');
    mut((d) => {
      const c = d.complaints.find((x) => x.id === id);
      if (!c) throw new ApiError(404, 'Complaint not found');
      if (!resolutionNote.trim()) throw new ApiError(422, 'Resolution note is required');
      c.status = status;
      c.resolutionNote = resolutionNote.trim();
      c.reviewedBy = d.user!.id;
      log(d, 'COMPLAINT_REVIEWED', `${id} -> ${status}`, id);
    });
  },

  createPairing(droneId: string): string | Promise<string> {
    if (backendMode === 'live') {
      return apiFetch<{ pairingId: string; state: AppState }>(
        `/api/v1/drones/${encodeURIComponent(droneId)}/pair`,
        { method: 'POST', token: sessionToken }
      ).then((res) => {
        applyRemoteState(res.state);
        return res.pairingId;
      });
    }
    need('operator');
    let pairingId = '';
    mut((d) => {
      const dr = d.drones.find((x) => x.id === droneId);
      if (!dr) throw new ApiError(404, 'Drone not found');
      const token = Math.random().toString(36).slice(2, 8).toUpperCase();
      pairingId = `PAIR-${droneId}-${token}`;
      d.pairings.unshift({
        id: pairingId,
        droneId,
        createdBy: d.user!.id,
        createdAt: d.now,
        expiresAt: d.now + 5 * 60 * 1000,
        revoked: false,
        consentGranted: false,
        lastAccuracyM: null,
        lastLat: null,
        lastLon: null,
        lastUpdatedAt: null,
      });
      log(d, 'TRACKER_PAIRING_CREATED', `Expires in 5m for ${droneId}`, pairingId);
    });
    return pairingId;
  },

  grantTrackerConsent(pairingId: string, granted: boolean): void | Promise<void> {
    if (backendMode === 'live') {
      return apiFetch(`/api/v1/tracker/${encodeURIComponent(pairingId)}/consent`, {
        method: 'POST',
        body: { granted },
        token: sessionToken,
      }).then(() => undefined);
    }
    mut((d) => {
      const p = d.pairings.find((x) => x.id === pairingId);
      if (!p) throw new ApiError(404, 'Pairing link not found or expired');
      if (p.revoked || d.now > p.expiresAt) {
        throw new ApiError(403, 'Pairing session expired or revoked');
      }
      p.consentGranted = granted;
      log(
        d,
        granted ? 'MOBILE_GPS_CONSENT_GRANTED' : 'MOBILE_GPS_SHARING_PAUSED',
        p.droneId,
        pairingId
      );
    });
  },

  pushTrackerLocation(
    pairingId: string,
    coords: { lat: number; lon: number; accuracyM: number | null }
  ): void | Promise<void> {
    if (backendMode === 'live') {
      return apiFetch(`/api/v1/tracker/${encodeURIComponent(pairingId)}/location`, {
        method: 'POST',
        body: coords,
      }).then(() => undefined);
    }
    mut((d) => {
      const p = d.pairings.find((x) => x.id === pairingId);
      if (!p) throw new ApiError(404, 'Pairing link not found');
      if (p.revoked || d.now > p.expiresAt) {
        throw new ApiError(403, 'Pairing token expired or revoked');
      }
      if (!p.consentGranted) {
        throw new ApiError(403, 'Explicit location consent required');
      }
      p.lastLat = coords.lat;
      p.lastLon = coords.lon;
      p.lastAccuracyM = coords.accuracyM;
      p.lastUpdatedAt = d.now;

      // Map coordinates gently onto normalized schematic center offset for demo visibility
      const normX = Math.max(5, Math.min(95, 50 + (coords.lon - 76.8504) / (0.000037 * 0.68)));
      const normY = Math.max(5, Math.min(95, 50 - (coords.lat - 15.1683) / (0.000036 * 0.56)));
      const prev = d.tele[p.droneId];
      d.tele[p.droneId] = {
        last: [normX, normY],
        lat: Number(coords.lat.toFixed(5)),
        lon: Number(coords.lon.toFixed(5)),
        altitudeM: null, // TRD Rule: never claim smartphone altitude represents drone altitude
        altitudeDatum: null,
        accuracyM: coords.accuracyM,
        lastAt: d.now,
        seq: (prev?.seq ?? 0) + 1,
        source: 'MOBILE_GPS',
      };
    });
  },

  revokePairing(pairingId: string): void | Promise<void> {
    if (backendMode === 'live') {
      return remoteStateCall(`/api/v1/pairings/${encodeURIComponent(pairingId)}/revoke`, 'POST');
    }
    need('operator', 'authority');
    mut((d) => {
      const p = d.pairings.find((x) => x.id === pairingId);
      if (!p) throw new ApiError(404, 'Pairing not found');
      p.revoked = true;
      p.consentGranted = false;
      log(d, 'TRACKER_PAIRING_REVOKED', p.droneId, pairingId);
    });
  },

  async refreshWeather(): Promise<void> {
    if (backendMode === 'live') {
      try {
        const res = await apiFetch<{ state: AppState }>('/api/v1/weather/refresh', {
          method: 'POST',
          token: sessionToken,
        });
        applyRemoteState(res.state);
        return;
      } catch {
        // Fallback to direct keyless Open-Meteo or cached weather below
      }
    }
    if (import.meta.env.VITE_WEATHER_ENABLED === 'false') {
      mut((d) => {
        d.weather = {
          status: 'OK',
          windKmh: 11,
          condition: 'Offline cached weather fixture',
          source: 'LOCAL_CACHED_FIXTURE',
          observedAt: new Date().toISOString(),
        };
      });
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const res = await fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=15.1683&longitude=76.8504&current=wind_speed_10m,weather_code',
        { signal: ctrl.signal }
      );
      if (!res.ok) throw new Error('Weather API HTTP error');
      const data = (await res.json()) as {
        current?: { wind_speed_10m?: number; weather_code?: number };
      };
      const wind = typeof data.current?.wind_speed_10m === 'number' ? data.current.wind_speed_10m : null;
      mut((d) => {
        d.weather = {
          status: wind === null ? 'UNKNOWN' : wind > 28 ? 'ADVISORY' : 'OK',
          windKmh: wind,
          condition: wind !== null && wind > 28 ? 'High wind advisory' : 'Live Open-Meteo surface wind',
          source: 'OPEN_METEO_LIVE',
          observedAt: new Date().toISOString(),
        };
      });
    } catch {
      mut((d) => {
        d.weather = {
          status: 'OK',
          windKmh: 11,
          condition: 'Cached demo weather (live feed unreachable)',
          source: 'LOCAL_CACHED_FIXTURE',
          observedAt: new Date().toISOString(),
        };
      });
    } finally {
      clearTimeout(timer);
    }
  },

  tick(now = Date.now()) {
    if (backendMode === 'live') {
      mut((d) => {
        d.now = now;
      });
      return;
    }
    mut((d) => {
      d.now = now;
      if (d.frozen) return;
      d.missions
        .filter((m) => m.status === 'SIM_ACTIVE')
        .forEach((m) => {
          m.progress = Math.min(1, Number((m.progress + 0.08).toFixed(3)));
          const pt = pos(m.pathId, m.progress);
          const { lat, lon } = toLatLon(pt);
          const altM = Number(m.altitudeBand.replace('m', ''));
          const prev = d.tele[m.droneId];
          const nextSeq = (prev?.seq ?? 0) + 1;
          d.tele[m.droneId] = {
            last: pt,
            lat,
            lon,
            altitudeM: altM,
            altitudeDatum: 'AGL_SIMULATED',
            accuracyM: null,
            lastAt: now,
            seq: nextSeq,
            source: 'SIMULATED',
          };
          const frames = d.replayHistory[m.id] ?? [];
          frames.push({
            missionId: m.id,
            seq: nextSeq,
            progress: m.progress,
            point: pt,
            lat,
            lon,
            altitudeM: altM,
            timestamp: new Date(now).toISOString(),
          });
          d.replayHistory[m.id] = frames.slice(-60);

          if (m.progress >= 1) {
            m.status = 'COMPLETED';
            m.reserved = false;
            d.policy.reserved = Math.max(0, d.policy.reserved - m.impact);
            d.policy.consumed += m.impact;
            log(d, 'COMPLETED', `${m.id} completed (impact moved to consumed)`, m.id);
          }
        });
    });
  },

  demo: {
    reset(): void | Promise<void> {
      if (backendMode === 'live') {
        return remoteStateCall('/api/v1/demo/reset', 'POST');
      }
      need('presenter');
      const u = s.user;
      s = createSeed();
      s.user = u;
      notifyAll();
    },
    conflict(): void | Promise<void> {
      if (backendMode === 'live') {
        return remoteStateCall('/api/v1/demo/conflict', 'POST');
      }
      need('presenter');
      mut((d) => {
        d.n += 2;
        const m1 = mkMission({
          id: 'M-101',
          seq: d.n - 1,
          purpose: 'Retail restock',
          droneId: 'UAV-001',
          status: 'ACCEPTED_CONDITIONS',
          accepted: true,
          result: {
            check: 'PASS',
            reasons: [],
            version: 1,
            zoneRevision: 1,
            policyVersion: d.policy.version,
            assessedAt: new Date(d.now).toISOString(),
            batteryFeasible: true,
            weatherStatus: d.weather.status,
          },
        });
        const m2 = mkMission({
          id: 'M-102',
          seq: d.n,
          purpose: 'Medical samples',
          urgency: 'medical',
          verified: true,
          evidenceRef: 'HOSP-EMG-409',
          droneId: 'UAV-002',
          status: 'ACCEPTED_CONDITIONS',
          accepted: true,
          result: {
            check: 'PASS',
            reasons: [],
            version: 1,
            zoneRevision: 1,
            policyVersion: d.policy.version,
            assessedAt: new Date(d.now).toISOString(),
            batteryFeasible: true,
            weatherStatus: d.weather.status,
          },
        });
        d.missions.push(m1, m2);
        log(d, 'DEMO_CONFLICT_SEEDED', 'M-101 vs M-102 competing for capacity', 'M-102');
      });
    },
    freeze(on: boolean): void | Promise<void> {
      if (backendMode === 'live') {
        return remoteStateCall('/api/v1/demo/freeze', 'POST', { enabled: on });
      }
      need('presenter');
      mut((d) => {
        d.frozen = on;
        log(d, on ? 'TELEMETRY_FROZEN' : 'TELEMETRY_RESUMED', 'Presenter telemetry toggle');
      });
    },
    expireZone(expired: boolean): void | Promise<void> {
      if (backendMode === 'live') {
        return remoteStateCall('/api/v1/demo/expire-zone', 'POST', { enabled: expired });
      }
      need('presenter', 'authority');
      mut((d) => {
        const z = d.zones[0];
        if (!z) return;
        z.validUntil = new Date(
          expired ? d.now - 3600 * 1000 : d.now + 12 * 3600 * 1000
        ).toISOString();
        z.revision += 1;
        log(
          d,
          expired ? 'ZONE_SOURCE_EXPIRED' : 'ZONE_SOURCE_REFRESHED',
          `${z.id} validity updated`,
          z.id
        );
      });
    },
    triggerDeviation(): void | Promise<void> {
      if (backendMode === 'live') {
        return remoteStateCall('/api/v1/demo/deviation', 'POST');
      }
      need('presenter', 'authority');
      mut((d) => {
        const active =
          d.missions.find((m) => m.status === 'SIM_ACTIVE') ?? d.missions[0];
        if (!active) throw new ApiError(404, 'No mission available');
        active.deviationFlagged = true;
        log(
          d,
          'NON_COMPLIANCE_DEVIATION_FLAGGED',
          `${active.id} reported outside accepted corridor (no aircraft control taken)`,
          active.id
        );
      });
    },
  },
};

// Grounded read-only Copilot helper (TRD Section 6: reads actual state, never invents status or alters policy)
export function queryCopilot(promptText: string): {
  summary: string;
  facts: string[];
  suggestedRoute?: { label: string; to: string };
} {
  const q = promptText.trim().toLowerCase();
  const state = s;
  const activeZones = state.zones.filter((z) => z.active);
  const reviewMissions = state.missions.filter((m) => m.status === 'REVIEW_REQUIRED');
  const deferredMissions = state.missions.filter((m) => m.status === 'DEFERRED');

  if (!q) {
    return {
      summary: 'Ask about mission delays, community impact budgets, GeoFence conflicts, or complaints.',
      facts: [
        `Active policy v${state.policy.version}: ${state.policy.reserved + state.policy.consumed}/${state.policy.capacity} impact units used.`,
      ],
    };
  }

  if (q.includes('budget') || q.includes('capacity') || q.includes('quiet') || q.includes('community')) {
    return {
      summary: `Neighborhood policy v${state.policy.version} allows ${state.policy.capacity} impact units (${state.policy.reserved} reserved, ${state.policy.consumed} consumed). Quiet hours: ${state.policy.quiet}.`,
      facts: [
        `Noise tolerance: ${state.policy.noiseTolerance}`,
        `Camera policy: ${state.policy.cameraPolicy}`,
        `Submitted resident preferences: ${state.preferences.length}`,
      ],
      suggestedRoute: { label: 'Open Community Portal', to: '/community' },
    };
  }

  if (q.includes('delay') || q.includes('conflict') || q.includes('why') || q.includes('zone')) {
    const facts: string[] = [];
    if (activeZones.length) {
      facts.push(`Active synthetic zones: ${activeZones.map((z) => `${z.id} (${z.name})`).join(', ')}`);
    } else {
      facts.push('No synthetic GeoFence zones are currently active.');
    }
    if (reviewMissions.length) {
      facts.push(
        `Missions needing review: ${reviewMissions
          .map((m) => `${m.id} (${m.result?.reasons.join(', ') || 'REVIEW_REQUIRED'})`)
          .join('; ')}`
      );
    }
    if (deferredMissions.length) {
      facts.push(`Deferred for capacity/fairness: ${deferredMissions.map((m) => m.id).join(', ')}`);
    }
    return {
      summary:
        reviewMissions.length || deferredMissions.length
          ? `Found ${reviewMissions.length} review-flagged and ${deferredMissions.length} deferred mission(s) based on recorded assessments.`
          : 'All current missions are free of recorded zone conflicts or deferrals.',
      facts,
      suggestedRoute: reviewMissions[0]
        ? { label: `Inspect ${reviewMissions[0].id}`, to: `/missions/${reviewMissions[0].id}` }
        : { label: 'Open Mission Control', to: '/missions' },
    };
  }

  if (q.includes('complaint') || q.includes('noise') || q.includes('privacy')) {
    return {
      summary: `There are ${state.complaints.length} recorded complaint(s). Candidate mission matches require authority review and are never automatic proof.`,
      facts: state.complaints
        .slice(0, 3)
        .map(
          (c) =>
            `${c.id}: ${c.category} in ${c.area} · status ${c.status} · candidates [${c.candidateMissionIds.join(', ') || 'none'}]`
        ),
      suggestedRoute: { label: 'Open Complaint Centre', to: '/complaints' },
    };
  }

  if (q.includes('route') || q.includes('altitude') || q.includes('algorithm') || q.includes('a*')) {
    const cands = evaluateRouteCandidates(state.zones, 'A*');
    return {
      summary: `Deterministic A* evaluated ${cands.length} pre-authored corridors. ${cands.filter((c) => !c.blockedByZone).length} corridor(s) clear active demo zones.`,
      facts: cands.map(
        (c) =>
          `Path ${c.pathId}: ${c.distanceKm} km, ${c.durationMin} min, impact ${c.communityImpact} (${c.blockedByZone ? 'BLOCKED' : 'CLEAR'})`
      ),
      suggestedRoute: { label: 'View Airspace & Routes', to: '/airspace' },
    };
  }

  return {
    summary: `System snapshot: ${state.drones.length} drone(s), ${state.missions.length} mission(s), ${activeZones.length} active zone(s), ${state.audit.length} audit event(s).`,
    facts: [
      `Telemetry mode: ${state.frozen ? 'FROZEN (will go STALE after 5s)' : 'Active 1 Hz simulation loop'}`,
      `Latest audit event: ${state.audit[0]?.ev ?? 'None'} (${state.audit[0]?.entityId ?? ''})`,
    ],
    suggestedRoute: { label: 'Open Audit Timeline', to: '/audit' },
  };
}

export async function queryCopilotAsync(promptText: string): Promise<{
  summary: string;
  facts: string[];
  suggestedRoute?: { label: string; to: string };
}> {
  if (backendMode === 'live' && sessionToken) {
    try {
      return await apiFetch<{
        summary: string;
        facts: string[];
        suggestedRoute?: { label: string; to: string };
      }>('/api/v1/copilot/query', {
        method: 'POST',
        body: { query: promptText },
        token: sessionToken,
      });
    } catch {
      // Deterministic grounded fallback per TRD T14
    }
  }
  return queryCopilot(promptText);
}

export const getState = (): AppState => s;

export const useBackendMode = (): BackendMode =>
  useSyncExternalStore(
    (fn) => {
      modeListeners.add(fn);
      return () => {
        modeListeners.delete(fn);
      };
    },
    () => backendMode
  );

export const useS = (): AppState =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => s
  );
