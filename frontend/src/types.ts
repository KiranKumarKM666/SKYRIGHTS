export type Role = 'resident' | 'operator' | 'authority' | 'presenter';

export type Point2D = [number, number];
export type PathId = 'A' | 'B' | 'C';
export type AltitudeBandId = '60m' | '90m' | '110m';
export type TelemetrySource = 'SIMULATED' | 'MOBILE_GPS' | 'FUTURE_DEVICE';
export type TelemetryHealth = 'ONLINE' | 'STALE' | 'UNKNOWN';
export type CheckResult = 'PASS' | 'BLOCKED' | 'UNKNOWN';

export type MissionStatus =
  | 'SUBMITTED'
  | 'REVIEW_REQUIRED'
  | 'ELIGIBLE'
  | 'DEFERRED'
  | 'ACCEPTED_CONDITIONS'
  | 'RESERVED'
  | 'SIM_ACTIVE'
  | 'COMPLETED'
  | 'CANCELLED';

export type UrgencyKind = 'commercial' | 'medical' | 'survey' | 'inspection';

export interface UserSession {
  id: string;
  name: string;
  role: Role;
  neighborhoodId: string;
}

export interface Neighborhood {
  id: string;
  name: string;
  district: string;
  noiseSensitivity: 'HIGH' | 'MODERATE' | 'LOW';
  activeResidents: number;
  rect: [number, number, number, number];
}

export interface Policy {
  version: number;
  neighborhoodId: string;
  capacity: number;
  reserved: number;
  consumed: number;
  quiet: string;
  noiseTolerance: 'Strict' | 'Balanced' | 'Permissive';
  cameraPolicy: 'Transit-only blur' | 'No residential recording' | 'Authorized audit only';
  maxSimultaneousDrones: number;
  perOperatorCap: number;
  updatedAt: string;
}

export interface ResidentPreference {
  id: string;
  userId: string;
  neighborhoodId: string;
  quietHoursPref: string;
  noiseTolerance: 'Strict' | 'Balanced' | 'Permissive';
  cameraRule: string;
  note: string;
  submittedAt: string;
}

export interface Drone {
  id: string;
  owner: string;
  name: string;
  model: string;
  weightKg: number;
  payloadLimit: number;
  enduranceMin: number;
  batteryPct: number;
  source: TelemetrySource;
}

export interface Assessment {
  check: CheckResult;
  reasons: string[];
  version: number;
  zoneRevision: number;
  policyVersion: number;
  assessedAt: string;
  batteryFeasible: boolean;
  weatherStatus: 'OK' | 'ADVISORY' | 'UNKNOWN';
}

export interface Mission {
  id: string;
  seq: number;
  owner: string;
  purpose: string;
  droneId: string;
  origin: string;
  destination: string;
  timeWindow: string;
  urgency: UrgencyKind;
  verified: boolean;
  evidenceRef: string;
  cameraRequired: boolean;
  payload: number;
  impact: number;
  version: number;
  pathId: PathId;
  altitudeBand: AltitudeBandId;
  status: MissionStatus;
  accepted: boolean;
  reserved: boolean;
  progress: number;
  deviationFlagged: boolean;
  priorityScore: number;
  result?: Assessment;
}

export interface Zone {
  id: string;
  name: string;
  type: 'TEMP_MEDICAL_CORRIDOR' | 'SUBSTATION_BUFFER' | 'SCHOOL_QUIET_ZONE';
  active: boolean;
  rect: [number, number, number, number];
  maxAltitudeM: number;
  source: string;
  updatedAt: string;
  validUntil: string;
  revision: number;
  isDemo: boolean;
}

export interface TelemetryPoint {
  last: Point2D;
  lat: number;
  lon: number;
  altitudeM: number | null;
  altitudeDatum: 'AGL_SIMULATED' | null;
  accuracyM: number | null;
  lastAt: number;
  seq: number;
  source: TelemetrySource;
}

export interface ReplayFrame {
  missionId: string;
  seq: number;
  progress: number;
  point: Point2D;
  lat: number;
  lon: number;
  altitudeM: number;
  timestamp: string;
  event?: string;
}

export interface Complaint {
  id: string;
  residentId: string;
  neighborhoodId: string;
  category: 'Noise' | 'Privacy / Camera' | 'Low Altitude' | 'Safety / Deviation';
  occurredAt: string;
  area: string;
  description: string;
  status: 'SUBMITTED' | 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED';
  candidateMissionIds: string[];
  duplicateGroupCount: number;
  resolutionNote: string;
  reviewedBy?: string;
  createdAt: string;
}

export interface PairingSession {
  id: string;
  droneId: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
  consentGranted: boolean;
  lastAccuracyM: number | null;
  lastLat: number | null;
  lastLon: number | null;
  lastUpdatedAt: number | null;
}

export interface AuditEvent {
  id: string;
  t: string;
  actor: string;
  entityId: string;
  ev: string;
  reason: string;
  policyVersion: number;
}

export interface WeatherSnapshot {
  status: 'OK' | 'ADVISORY' | 'UNKNOWN';
  windKmh: number | null;
  condition: string;
  source: string;
  observedAt: string;
}

export interface RouteCandidateResult {
  pathId: PathId;
  label: string;
  algorithm: 'A*' | 'Dijkstra';
  waypoints: Point2D[];
  distanceKm: number;
  durationMin: number;
  graphCost: number;
  exploredNodes: number;
  computeMs: number;
  communityImpact: number;
  blockedByZone: boolean;
  blockingReasons: string[];
}

export interface AltitudeComparison {
  band: AltitudeBandId;
  meters: number;
  estimatedImpactLabel: 'LOW_PROXY' | 'MODERATE_PROXY' | 'HIGH_PROXY' | 'UNKNOWN';
  impactScore: number;
  permitted: boolean;
  note: string;
}

export interface AppState {
  user: UserSession | null;
  neighborhoods: Neighborhood[];
  drones: Drone[];
  missions: Mission[];
  zones: Zone[];
  zone: boolean;
  policy: Policy;
  preferences: ResidentPreference[];
  complaints: Complaint[];
  pairings: PairingSession[];
  audit: AuditEvent[];
  tele: Record<string, TelemetryPoint>;
  replayHistory: Record<string, ReplayFrame[]>;
  weather: WeatherSnapshot;
  frozen: boolean;
  now: number;
  n: number;
}
