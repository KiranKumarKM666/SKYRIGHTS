import { beforeEach, describe, expect, it } from 'vitest';
import {
  BITM_BUILDINGS,
  CAMPUS_BOUNDS,
  buildCampusGeoJSON,
  buildGazeboWorldFile,
  trainDroneAvoidance3D,
} from './bitmCampus';
import {
  api,
  evaluateAltitudeProfiles,
  evaluateRouteCandidates,
  getState,
  health,
  queryCopilot,
} from './store';

const as = (r: Parameters<typeof api.login>[0]) => api.login(r);
const m = (id = 'M-001') => getState().missions.find((x) => x.id === id)!;

beforeEach(() => {
  as('presenter');
  api.demo.reset();
});

describe('SkyRights 3.0 deterministic fixture service', () => {
  it('zone blocks; alternative accepted; reserve is authority-only (T01, T02, T13)', () => {
    as('presenter');
    api.setZone(true);
    as('operator');
    api.assess('M-001');
    expect(m().result?.check).toBe('BLOCKED');
    api.accept('M-001');
    expect(m().result?.check).toBe('PASS');
    expect(m().pathId).toBe('B');
    expect(m().version).toBe(2);
    expect(() => api.reserve('M-001')).toThrow(/permitted/);
    as('authority');
    api.reserve('M-001');
    expect(m().status).toBe('RESERVED');
  });

  it('expired restriction source returns UNKNOWN and prevents clearance (T03)', () => {
    as('presenter');
    api.demo.expireZone(true);
    as('operator');
    api.assess('M-001');
    expect(m().result?.check).toBe('UNKNOWN');
    expect(m().result?.reasons).toContain('ZONE_SOURCE_EXPIRED');
    expect(() => api.accept('M-001')).toThrow(/Unknown data state/);
  });

  it('changed mission version invalidates previous assessment (T07)', () => {
    as('operator');
    api.assess('M-001');
    expect(m().result?.check).toBe('PASS');
    api.selectPath('M-001', 'C');
    expect(m().version).toBe(2);
    expect(m().result).toBeUndefined();
    expect(() => api.accept('M-001')).toThrow(/Assessment stale/);
  });

  it('priority then capacity: second request is deferred (T06, T09)', () => {
    as('presenter');
    api.demo.conflict();
    as('authority');
    expect(() => api.reserve('M-101')).toThrow(/behind M-102/);
    api.reserve('M-102');
    expect(() => api.reserve('M-101')).toThrow(/Capacity full/);
    expect(m('M-101').status).toBe('DEFERRED');
  });

  it('frozen telemetry goes stale, never fabricated (T11)', () => {
    as('operator');
    api.assess('M-001');
    api.accept('M-001');
    as('authority');
    api.reserve('M-001');
    as('operator');
    api.start('M-001');
    const t0 = Date.now();
    api.tick(t0 + 1000);
    expect(health(getState(), 'UAV-001')).toBe('ONLINE');
    as('presenter');
    api.demo.freeze(true);
    api.tick(t0 + 9000);
    expect(health(getState(), 'UAV-001')).toBe('STALE');
  });

  it('validates drones and duplicate/overweight missions', () => {
    as('operator');
    expect(() => api.addDrone('UAV-001', 'x', 1)).toThrow(/Duplicate/);
    expect(() =>
      api.createMission({ purpose: 'x', droneId: 'UAV-001', urgency: 'commercial', payload: 9 })
    ).toThrow(/exceeds/);
    expect(() =>
      api.createMission({
        purpose: 'Parcel delivery',
        droneId: 'UAV-001',
        urgency: 'commercial',
        payload: 1,
      })
    ).toThrow(/Duplicate/);
  });

  it('evaluates A* vs Dijkstra candidates and altitude profiles (T05)', () => {
    as('presenter');
    api.setZone(true, 'Z-2');
    const astar = evaluateRouteCandidates(getState().zones, 'A*');
    const dijkstra = evaluateRouteCandidates(getState().zones, 'Dijkstra');
    expect(astar).toHaveLength(3);
    expect(dijkstra).toHaveLength(3);
    expect(astar.find((c) => c.pathId === 'C')?.blockedByZone).toBe(true);
    const alts = evaluateAltitudeProfiles('C', getState().zones, getState().neighborhoods);
    const high = alts.find((a) => a.band === '110m');
    expect(high?.permitted).toBe(false);
  });

  it('enforces Mobile GPS consent and revocation (T16)', async () => {
    as('operator');
    const pid = await api.createPairing('UAV-001');
    expect(() =>
      api.pushTrackerLocation(pid, { lat: 12.95, lon: 77.62, accuracyM: 12 })
    ).toThrow(/consent/);
    await api.grantTrackerConsent(pid, true);
    await api.pushTrackerLocation(pid, { lat: 12.95, lon: 77.62, accuracyM: 12 });
    expect(getState().tele['UAV-001']?.source).toBe('MOBILE_GPS');
    expect(getState().tele['UAV-001']?.altitudeM).toBeNull();
    await api.revokePairing(pid);
    expect(() =>
      api.pushTrackerLocation(pid, { lat: 12.95, lon: 77.62, accuracyM: 12 })
    ).toThrow(/expired or revoked/);
  });

  it('supports complaints with candidate correlation and grounded copilot (T14, T17)', () => {
    as('resident');
    api.submitComplaint({
      neighborhoodId: 'nb-bitm-core',
      category: 'Noise',
      occurredAt: '18:15',
      area: 'BITM Sports Ground',
      description: 'Loud buzz overhead',
    });
    expect(getState().complaints[0].area).toBe('BITM Sports Ground');
    const reply = queryCopilot('Check community budget');
    expect(reply.summary).toContain('policy v1');
  });

  it('trains 3D A* obstacle-avoidance strictly inside BITM campus bounds and exports Gazebo world', () => {
    const res = trainDroneAvoidance3D(getState().zones, true, 'HOSTELS');
    expect(res.bounded100Pct).toBe(true);
    expect(res.rerouted).toBe(true);
    expect(res.waypoints.length).toBeGreaterThanOrEqual(2);
    for (const [x, y, z] of res.waypoints) {
      expect(x).toBeGreaterThanOrEqual(CAMPUS_BOUNDS.minX);
      expect(x).toBeLessThanOrEqual(CAMPUS_BOUNDS.maxX);
      expect(y).toBeGreaterThanOrEqual(CAMPUS_BOUNDS.minY);
      expect(y).toBeLessThanOrEqual(CAMPUS_BOUNDS.maxY);
      expect(z).toBeGreaterThanOrEqual(CAMPUS_BOUNDS.minZ);
      expect(z).toBeLessThanOrEqual(CAMPUS_BOUNDS.maxZ);
    }
    const sdf = buildGazeboWorldFile();
    expect(sdf).toContain('<latitude_deg>15.1683</latitude_deg>');
    const geo = JSON.parse(buildCampusGeoJSON()) as { features: unknown[] };
    expect(geo.features).toHaveLength(BITM_BUILDINGS.length);
  });
});
