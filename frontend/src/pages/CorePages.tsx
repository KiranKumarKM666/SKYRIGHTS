import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  CloudSun,
  Compass,
  Copy,
  FileWarning,
  Link2,
  MapPin,
  Plane,
  Plus,
  Search,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  api,
  computePriorityBreakdown,
  evaluateAltitudeProfiles,
  evaluateRouteCandidates,
  health,
  proposalFor,
  queue,
  useS,
  type AltitudeBandId,
  type PathId,
  type UrgencyKind,
} from '../store';
import { Btn, Card, Chip, EmptyState, Schematic, guard, inp, pushToast } from '../ui';

export function Overview() {
  const s = useS();
  const p = s.policy;
  const used = p.reserved + p.consumed;
  const pct = p.capacity > 0 ? Math.min(100, Math.round((used / p.capacity) * 100)) : 0;
  const flagged = s.missions.filter((m) => m.status === 'REVIEW_REQUIRED' || m.deviationFlagged);
  const activeCount = s.missions.filter((m) => m.status === 'SIM_ACTIVE').length;

  return (
    <div className="space-y-6 sr-enter">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card t="Community Impact Budget" subtitle={`Policy v${p.version} · Planning proxy`}>
          <p className="font-mono-data text-3xl font-bold text-slate-900">
            {used} <span className="text-base font-normal text-slate-400">/ {p.capacity}</span>
          </p>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-sky-600'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Reserved: <b>{p.reserved}</b> · Consumed: <b>{p.consumed}</b> units
          </p>
        </Card>

        <Card t="Active Simulation" subtitle="1 Hz deterministic loop">
          <p className="font-mono-data text-3xl font-bold text-slate-900">{activeCount}</p>
          <p className="mt-2 text-xs text-slate-500">
            Registered fleet: <b>{s.drones.length}</b> · Telemetry:{' '}
            <Chip v={s.frozen ? 'STALE' : 'ONLINE'} />
          </p>
        </Card>

        <Card t="Airspace & Zones" subtitle="Synthetic GeoFence state">
          <div className="flex items-center gap-2">
            <Chip v={s.zones.some((z) => z.active) ? 'BLOCKED' : 'PASS'} />
            <span className="text-xs font-medium text-slate-700">
              {s.zones.filter((z) => z.active).length} active exclusion(s)
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Quiet hours: <span className="font-mono-data">{p.quiet}</span> · {p.noiseTolerance}
          </p>
        </Card>

        <Card
          t="Weather & Service"
          subtitle={s.weather.source}
          action={
            <Btn compact variant="outline" onClick={() => void api.refreshWeather()}>
              Refresh
            </Btn>
          }
        >
          <div className="flex items-center gap-2">
            <CloudSun className="h-5 w-5 text-sky-600" />
            <span className="font-mono-data text-lg font-bold text-slate-900">
              {s.weather.windKmh !== null ? `${s.weather.windKmh} km/h` : 'Unknown'}
            </span>
            <Chip v={s.weather.status} />
          </div>
          <p className="mt-1.5 text-xs text-slate-500">{s.weather.condition}</p>
        </Card>
      </div>

      {/* Main 2/3 + 1/3 Dashboard Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card
          t="Mission Pipeline"
          subtitle="Live lifecycle breakdown across simulated requests"
          className="lg:col-span-2"
        >
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {(
              [
                'SUBMITTED',
                'REVIEW_REQUIRED',
                'ELIGIBLE',
                'ACCEPTED_CONDITIONS',
                'RESERVED',
                'SIM_ACTIVE',
                'DEFERRED',
                'COMPLETED',
              ] as const
            ).map((st) => {
              const count = s.missions.filter((m) => m.status === st).length;
              return (
                <div
                  key={st}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5"
                >
                  <Chip v={st} />
                  <span className="font-mono-data text-base font-bold text-slate-900">{count}</span>
                </div>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <span>Local fixtures · No external API required for core validation</span>
            <Link to="/missions" className="font-semibold text-sky-700 hover:underline">
              Open Mission Control →
            </Link>
          </div>
        </Card>

        <Card t="Active Alerts" subtitle="GeoFence conflicts & deviations">
          {flagged.length ? (
            <ul className="space-y-2.5">
              {flagged.map((m) => (
                <li
                  key={m.id}
                  className="flex items-start justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs"
                >
                  <div>
                    <Link className="font-mono-data font-bold text-rose-900 underline" to={`/missions/${m.id}`}>
                      {m.id}
                    </Link>
                    <p className="mt-0.5 text-rose-800">
                      {m.deviationFlagged
                        ? 'Route deviation flagged (non-compliance)'
                        : m.result?.reasons.join(', ') || 'Needs manual review'}
                    </p>
                  </div>
                  <Chip v="REVIEW_REQUIRED" />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}
              title="No active conflicts"
              description="All assessed missions currently clear active synthetic GeoFences."
            />
          )}
        </Card>
      </div>
    </div>
  );
}

export function Community() {
  const s = useS();
  const role = s.user!.role;
  const [nbId, setNbId] = useState(s.neighborhoods[0].id);
  const [quietPref, setQuietPref] = useState(s.policy.quiet);
  const [noisePref, setNoisePref] = useState<'Strict' | 'Balanced' | 'Permissive'>('Strict');
  const [cameraPref, setCameraPref] = useState('Transit-only blur');
  const [note, setNote] = useState('');

  const [cap, setCap] = useState(String(s.policy.capacity));
  const [quietEdit, setQuietEdit] = useState(s.policy.quiet);
  const [tolEdit, setTolEdit] = useState(s.policy.noiseTolerance);
  const [camEdit, setCamEdit] = useState(s.policy.cameraPolicy);
  const [err, setErr] = useState('');

  const selectedNb = s.neighborhoods.find((n) => n.id === nbId) ?? s.neighborhoods[0];

  return (
    <div className="space-y-5 sr-enter">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card
          t="Active Neighborhood Policy"
          subtitle="Aggregated civic governance (no resident addresses exposed)"
          className="lg:col-span-2"
        >
          <div className="mb-4 flex flex-wrap gap-2">
            {s.neighborhoods.map((nb) => (
              <Btn
                key={nb.id}
                compact
                variant={nb.id === nbId ? 'primary' : 'outline'}
                onClick={() => setNbId(nb.id)}
              >
                <MapPin className="h-3.5 w-3.5" />
                {nb.name}
              </Btn>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <p className="font-tech text-[11px] font-semibold uppercase text-slate-500">
                Policy Version
              </p>
              <p className="mt-1 font-mono-data text-xl font-bold text-slate-900">
                v{s.policy.version}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">Sensitivity: {selectedNb.noiseSensitivity}</p>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <p className="font-tech text-[11px] font-semibold uppercase text-slate-500">
                Quiet Hours &amp; Tolerance
              </p>
              <p className="mt-1 font-mono-data text-base font-bold text-slate-900">
                {s.policy.quiet}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">{s.policy.noiseTolerance} profile</p>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <p className="font-tech text-[11px] font-semibold uppercase text-slate-500">
                Impact Budget Usage
              </p>
              <p className="mt-1 font-mono-data text-xl font-bold text-slate-900">
                {s.policy.reserved + s.policy.consumed}/{s.policy.capacity}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">Policy: {s.policy.cameraPolicy}</p>
            </div>
          </div>

          <p className="mt-4 text-xs text-slate-500">
            Governance rule: Resident preferences inform authority-reviewed neighborhood policies
            and never override mandatory legal or safety restrictions.
          </p>
        </Card>

        {role === 'resident' && (
          <Card t="Submit Resident Preference" subtitle="Contributes to next policy review">
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Preferred Quiet Hours
                </label>
                <input
                  className={inp}
                  value={quietPref}
                  onChange={(e) => setQuietPref(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Noise Tolerance
                </label>
                <select
                  className={inp}
                  value={noisePref}
                  onChange={(e) => setNoisePref(e.target.value as 'Strict' | 'Balanced' | 'Permissive')}
                >
                  <option value="Strict">Strict (prefer elevated transit)</option>
                  <option value="Balanced">Balanced</option>
                  <option value="Permissive">Permissive</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Camera Privacy Expectation
                </label>
                <select
                  className={inp}
                  value={cameraPref}
                  onChange={(e) => setCameraPref(e.target.value)}
                >
                  <option value="Transit-only blur">Transit-only blur</option>
                  <option value="No residential recording">No residential recording</option>
                  <option value="Authorized audit only">Authorized audit only</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Additional Note
                </label>
                <input
                  className={inp}
                  placeholder="e.g. Fewer evening deliveries near Block 4"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <Btn
                className="w-full"
                onClick={() =>
                  guard(
                    setErr,
                    () => {
                      api.preference(note, {
                        neighborhoodId: nbId,
                        quietHoursPref: quietPref,
                        noiseTolerance: noisePref,
                        cameraRule: cameraPref,
                      });
                      setNote('');
                    },
                    'Resident preference recorded for policy review'
                  )
                }
              >
                Submit Preference
              </Btn>
              {err && <p className="text-xs text-rose-600">{err}</p>}
            </div>
          </Card>
        )}

        {role === 'authority' && (
          <Card t="Publish Policy Version" subtitle="Updates future mission assessments">
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Impact Capacity Units
                </label>
                <input
                  className={inp}
                  type="number"
                  min={0}
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Quiet Hours Window
                </label>
                <input
                  className={inp}
                  value={quietEdit}
                  onChange={(e) => setQuietEdit(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Noise Tolerance
                </label>
                <select
                  className={inp}
                  value={tolEdit}
                  onChange={(e) =>
                    setTolEdit(e.target.value as 'Strict' | 'Balanced' | 'Permissive')
                  }
                >
                  <option value="Strict">Strict</option>
                  <option value="Balanced">Balanced</option>
                  <option value="Permissive">Permissive</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Camera Privacy Rule
                </label>
                <select
                  className={inp}
                  value={camEdit}
                  onChange={(e) =>
                    setCamEdit(
                      e.target.value as
                        | 'Transit-only blur'
                        | 'No residential recording'
                        | 'Authorized audit only'
                    )
                  }
                >
                  <option value="Transit-only blur">Transit-only blur</option>
                  <option value="No residential recording">No residential recording</option>
                  <option value="Authorized audit only">Authorized audit only</option>
                </select>
              </div>
              <Btn
                className="w-full"
                onClick={() =>
                  guard(
                    setErr,
                    () =>
                      api.updatePolicy({
                        capacity: Number(cap),
                        quiet: quietEdit,
                        noiseTolerance: tolEdit,
                        cameraPolicy: camEdit,
                      }),
                    'Published new community policy version'
                  )
                }
              >
                Publish New Version
              </Btn>
              {err && <p className="text-xs text-rose-600">{err}</p>}
            </div>
          </Card>
        )}
      </div>

      <Card t="Aggregated Resident Feedback Log" subtitle="Anonymized community submissions">
        {s.preferences.length ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {s.preferences.map((pr) => (
              <div
                key={pr.id}
                className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono-data font-semibold text-slate-900">{pr.id}</span>
                  <Chip v={pr.noiseTolerance === 'Strict' ? 'REVIEW' : 'PASS'} />
                </div>
                <p className="mt-1.5 text-slate-700">{pr.note}</p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Quiet: {pr.quietHoursPref} · Camera: {pr.cameraRule}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<Shield className="h-5 w-5" />}
            title="No preferences recorded"
            description="Resident preferences appear here once submitted."
          />
        )}
      </Card>
    </div>
  );
}

export function Fleet() {
  const s = useS();
  const [f, setF] = useState({
    id: '',
    name: '',
    model: 'Civic Quad-X',
    limit: '3',
    endurance: '38',
  });
  const [err, setErr] = useState('');

  const createPairLink = (droneId: string) => {
    guard(
      setErr,
      () => api.createPairing(droneId),
      `Created 5-minute consenting Mobile GPS pairing for ${droneId}`
    );
  };

  const copyLink = (pairingId: string) => {
    const url = `${window.location.origin}${window.location.pathname}#/track/${pairingId}`;
    navigator.clipboard?.writeText(url).catch(() => undefined);
    pushToast('info', 'Tracking URL copied to clipboard');
  };

  return (
    <div className="space-y-5 sr-enter">
      <Card t="Register Simulated Drone" subtitle="Validates unique ID and positive payload limits">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input
            className={inp}
            placeholder="Drone ID (UAV-003)"
            value={f.id}
            onChange={(e) => setF((prev) => ({ ...prev, id: e.target.value }))}
          />
          <input
            className={inp}
            placeholder="Callsign (Survey-3)"
            value={f.name}
            onChange={(e) => setF((prev) => ({ ...prev, name: e.target.value }))}
          />
          <input
            className={inp}
            placeholder="Airframe model"
            value={f.model}
            onChange={(e) => setF((prev) => ({ ...prev, model: e.target.value }))}
          />
          <input
            className={inp}
            type="number"
            min={0.5}
            step={0.5}
            placeholder="Max payload (kg)"
            value={f.limit}
            onChange={(e) => setF((prev) => ({ ...prev, limit: e.target.value }))}
          />
          <Btn
            onClick={() =>
              guard(
                setErr,
                () => {
                  api.addDrone(f.id, f.name, Number(f.limit), {
                    model: f.model,
                    enduranceMin: Number(f.endurance),
                  });
                  setF({ ...f, id: '', name: '' });
                },
                `Registered ${f.id}`
              )
            }
          >
            <Plus className="h-4 w-4" />
            Add Drone
          </Btn>
        </div>
        {err && (
          <p className="mt-2 text-xs font-medium text-rose-600" role="alert">
            {err}
          </p>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {s.drones.map((d) => {
          const st = health(s, d.id);
          const tp = s.tele[d.id];
          return (
            <Card
              key={d.id}
              t={`${d.id} · ${d.name}`}
              subtitle={`${d.model} · Source: ${tp?.source ?? d.source}`}
              action={<Chip v={st} />}
            >
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-xl bg-slate-50 p-2.5">
                  <p className="text-[11px] text-slate-500">Payload Cap</p>
                  <p className="font-mono-data font-bold text-slate-900">{d.payloadLimit} kg</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-2.5">
                  <p className="text-[11px] text-slate-500">Endurance</p>
                  <p className="font-mono-data font-bold text-slate-900">{d.enduranceMin} min</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-2.5">
                  <p className="text-[11px] text-slate-500">Battery</p>
                  <p className="flex items-center gap-1 font-mono-data font-bold text-emerald-700">
                    <BatteryCharging className="h-3.5 w-3.5" />
                    {d.batteryPct}%
                  </p>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <span className="text-[11px] text-slate-500">
                  Optional P1: pair a consenting teammate phone GPS
                </span>
                <Btn compact variant="outline" onClick={() => createPairLink(d.id)}>
                  <Smartphone className="h-3.5 w-3.5" />
                  Create GPS Pair Link
                </Btn>
              </div>
            </Card>
          );
        })}
      </div>

      {s.pairings.length > 0 && (
        <Card
          t="Active Mobile GPS Pairing Links"
          subtitle="Short-lived 5m consent tokens (labelled MOBILE_GPS, never drone altitude)"
        >
          <div className="space-y-2.5">
            {s.pairings.map((pr) => {
              const expired = pr.revoked || s.now > pr.expiresAt;
              return (
                <div
                  key={pr.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs"
                >
                  <div>
                    <p className="font-mono-data font-semibold text-slate-900">
                      {pr.id} · {pr.droneId}
                    </p>
                    <p className="text-slate-500">
                      Consent: {pr.consentGranted ? 'Granted' : 'Pending'} ·{' '}
                      {pr.lastLat !== null
                        ? `Last MOBILE_GPS: ${pr.lastLat}, ${pr.lastLon} (±${Math.round(pr.lastAccuracyM ?? 0)}m)`
                        : 'No fix pushed yet'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip v={expired ? 'BLOCKED' : pr.consentGranted ? 'MOBILE_GPS' : 'REVIEW'} />
                    {!expired && (
                      <>
                        <Link to={`/track/${pr.id}`}>
                          <Btn compact variant="secondary">
                            <Link2 className="h-3.5 w-3.5" />
                            Open Tracker
                          </Btn>
                        </Link>
                        <Btn compact variant="outline" onClick={() => copyLink(pr.id)}>
                          <Copy className="h-3.5 w-3.5" />
                          Copy URL
                        </Btn>
                        <Btn
                          compact
                          variant="danger"
                          onClick={() =>
                            guard(setErr, () => api.revokePairing(pr.id), 'Pairing revoked')
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Revoke
                        </Btn>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}

export function Missions() {
  const s = useS();
  const u = s.user!;
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [f, setF] = useState({
    purpose: '',
    droneId: s.drones[0]?.id ?? 'UAV-001',
    urgency: 'commercial' as UrgencyKind,
    payload: '1',
    origin: 'Koramangala Hub W',
    destination: 'Indiranagar Depot E',
    timeWindow: '18:00–18:30',
    evidenceRef: '',
    cameraRequired: false,
    altitudeBand: '90m' as AltitudeBandId,
  });
  const [err, setErr] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return s.missions.filter((m) => {
      if (u.role === 'operator' && m.owner !== u.id) return false;
      if (statusFilter !== 'ALL' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        m.purpose.toLowerCase().includes(q) ||
        m.droneId.toLowerCase().includes(q)
      );
    });
  }, [s.missions, u.role, u.id, search, statusFilter]);

  return (
    <div className="space-y-5 sr-enter">
      {u.role === 'operator' && (
        <Card
          t="Submit New Mission Request"
          subtitle="Urgency claims remain unverified until reviewed by the demo authority"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              className={inp}
              placeholder="Mission purpose (e.g. Clinic vaccine run)"
              value={f.purpose}
              onChange={(e) => setF({ ...f, purpose: e.target.value })}
            />
            <select
              className={inp}
              value={f.droneId}
              onChange={(e) => setF({ ...f, droneId: e.target.value })}
            >
              {s.drones.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id} ({d.payloadLimit} kg max)
                </option>
              ))}
            </select>
            <select
              className={inp}
              value={f.urgency}
              onChange={(e) => setF({ ...f, urgency: e.target.value as UrgencyKind })}
            >
              <option value="commercial">Commercial delivery</option>
              <option value="medical">Medical urgency</option>
              <option value="inspection">Infrastructure inspection</option>
              <option value="survey">Civic survey</option>
            </select>
            <input
              className={inp}
              type="number"
              min={0.1}
              step={0.5}
              placeholder="Payload (kg)"
              value={f.payload}
              onChange={(e) => setF({ ...f, payload: e.target.value })}
            />
            <input
              className={inp}
              placeholder="Origin"
              value={f.origin}
              onChange={(e) => setF({ ...f, origin: e.target.value })}
            />
            <input
              className={inp}
              placeholder="Destination"
              value={f.destination}
              onChange={(e) => setF({ ...f, destination: e.target.value })}
            />
            <input
              className={inp}
              placeholder="Supporting evidence ref (if medical)"
              value={f.evidenceRef}
              onChange={(e) => setF({ ...f, evidenceRef: e.target.value })}
            />
            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={f.cameraRequired}
                  onChange={(e) => setF({ ...f, cameraRequired: e.target.checked })}
                />
                Camera recording
              </label>
              <Btn
                compact
                onClick={() =>
                  guard(
                    setErr,
                    () => {
                      api.createMission({
                        purpose: f.purpose,
                        droneId: f.droneId,
                        urgency: f.urgency,
                        payload: Number(f.payload),
                        origin: f.origin,
                        destination: f.destination,
                        timeWindow: f.timeWindow,
                        evidenceRef: f.evidenceRef,
                        cameraRequired: f.cameraRequired,
                        altitudeBand: f.altitudeBand,
                      });
                      setF({ ...f, purpose: '', evidenceRef: '' });
                    },
                    'Mission submitted for constraint assessment'
                  )
                }
              >
                Submit
              </Btn>
            </div>
          </div>
          {err && (
            <p className="mt-2 text-xs font-medium text-rose-600" role="alert">
              {err}
            </p>
          )}
        </Card>
      )}

      <Card
        t="Mission Control Registry"
        subtitle="Click any mission to inspect constraints, A* routes, and altitude profiles"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                className={`${inp} min-h-9 w-48 pl-9 py-1.5 text-xs`}
                placeholder="Search ID or purpose..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className={`${inp} min-h-9 w-40 py-1.5 text-xs`}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">All statuses</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="REVIEW_REQUIRED">Review required</option>
              <option value="ACCEPTED_CONDITIONS">Accepted</option>
              <option value="RESERVED">Reserved</option>
              <option value="SIM_ACTIVE">Sim active</option>
              <option value="DEFERRED">Deferred</option>
              <option value="COMPLETED">Completed</option>
            </select>
          </div>
        }
      >
        {filtered.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 font-tech uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 pr-3">ID</th>
                  <th className="py-2.5 pr-3">Mission &amp; Route</th>
                  <th className="py-2.5 pr-3">Drone</th>
                  <th className="py-2.5 pr-3">Urgency</th>
                  <th className="py-2.5 pr-3">Priority</th>
                  <th className="py-2.5 pr-3">Status</th>
                  <th className="py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((m, idx) => (
                  <tr key={m.id} className={idx % 2 === 1 ? 'bg-slate-50/60' : ''}>
                    <td className="py-3 pr-3 font-mono-data font-bold text-slate-900">
                      <Link className="text-sky-700 hover:underline" to={`/missions/${m.id}`}>
                        {m.id}
                      </Link>
                    </td>
                    <td className="py-3 pr-3">
                      <p className="font-semibold text-slate-900">{m.purpose}</p>
                      <p className="text-[11px] text-slate-500">
                        Path {m.pathId} · {m.altitudeBand} · v{m.version}
                      </p>
                    </td>
                    <td className="py-3 pr-3 font-mono-data text-slate-700">{m.droneId}</td>
                    <td className="py-3 pr-3">
                      <span className="capitalize text-slate-800">{m.urgency}</span>
                      {m.urgency === 'medical' && (
                        <span className="ml-1.5 text-[11px] text-slate-500">
                          ({m.verified ? 'verified' : 'unverified'})
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3 font-mono-data font-semibold text-slate-800">
                      {m.priorityScore}
                    </td>
                    <td className="py-3 pr-3">
                      <Chip v={m.status} />
                    </td>
                    <td className="py-3 text-right">
                      <Link to={`/missions/${m.id}`}>
                        <Btn compact variant="outline">
                          Inspect
                        </Btn>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={<Plane className="h-5 w-5" />}
            title="No matching missions"
            description="Submit a new mission request above or clear your search filters."
          />
        )}
      </Card>

      {u.role === 'authority' && (
        <Card
          t="Authority Reservation Queue"
          subtitle="Ordered by verified emergency priority, then waiting time (FIFO)"
        >
          {queue(s).length ? (
            <div className="space-y-2">
              {queue(s).map((m, idx) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs"
                >
                  <div>
                    <span className="font-mono-data font-bold text-slate-900">
                      #{idx + 1} · {m.id}
                    </span>{' '}
                    <span className="text-slate-700">
                      {m.purpose} ({m.urgency}
                      {m.verified ? ' · verified' : ''})
                    </span>
                  </div>
                  <Link to={`/missions/${m.id}`}>
                    <Btn compact>Review &amp; Reserve</Btn>
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Queue empty. Missions appear here after operators accept assessed conditions.
            </p>
          )}
        </Card>
      )}
    </div>
  );
}

export function MissionDetail() {
  const { id } = useParams();
  const s = useS();
  const [err, setErr] = useState('');
  const [algo, setAlgo] = useState<'A*' | 'Dijkstra'>('A*');
  const role = s.user!.role;

  const m = s.missions.find(
    (x) => x.id === id && (role !== 'operator' || x.owner === s.user!.id)
  );
  if (!m) {
    return (
      <EmptyState
        icon={<FileWarning className="h-5 w-5 text-rose-600" />}
        title="Mission not available (404)"
        description="This mission does not exist or belongs to another operator."
        action={
          <Link to="/missions">
            <Btn variant="outline">Back to Missions</Btn>
          </Link>
        }
      />
    );
  }

  const drone = s.drones.find((d) => d.id === m.droneId);
  const alt = proposalFor(m, s.zone, s.zones);
  const candidates = evaluateRouteCandidates(s.zones, algo);
  const altProfiles = evaluateAltitudeProfiles(m.pathId, s.zones, s.neighborhoods);
  const opCount = s.missions.filter((x) => x.owner === m.owner).length;
  const priority = computePriorityBreakdown(m, opCount);

  const go = (fn: () => void, msg?: string) => guard(setErr, fn, msg);

  return (
    <div className="space-y-5 sr-enter">
      {m.deviationFlagged && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
          <div>
            <p className="font-bold">Simulated Non-Compliance Alert: Route Deviation Recorded</p>
            <p className="mt-0.5">
              SkyRights records deviations for authority review and never physically intercepts or
              commands the aircraft.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left 7 columns: Tactical Map + Controls + Priority */}
        <div className="space-y-5 lg:col-span-7">
          <Card
            t={`${m.id} · ${m.purpose}`}
            subtitle={`${m.origin} → ${m.destination} · ${m.timeWindow} · v${m.version}`}
            action={<Chip v={m.status} />}
          >
            <Schematic
              zones={s.zones}
              neighborhoods={s.neighborhoods}
              paths={['A', 'B', 'C']}
              activePath={m.pathId}
              marks={
                s.tele[m.droneId]
                  ? [
                      {
                        id: m.droneId,
                        p: health(s, m.droneId) === 'ONLINE' ? s.tele[m.droneId].last : null,
                        last: s.tele[m.droneId].last,
                        stale: health(s, m.droneId) !== 'ONLINE',
                        source: s.tele[m.droneId].source,
                      },
                    ]
                  : []
              }
            />

            <div className="mt-4 flex flex-wrap gap-2">
              {role === 'operator' && (
                <>
                  <Btn onClick={() => go(() => api.assess(m.id), 'Constraint check completed')}>
                    Check constraints
                  </Btn>
                  <Btn
                    variant="secondary"
                    onClick={() =>
                      go(
                        () => api.accept(m.id),
                        'Conditions accepted & re-verified'
                      )
                    }
                  >
                    Accept conditions
                  </Btn>
                  <Btn
                    variant="outline"
                    onClick={() =>
                      go(() => api.start(m.id), `Simulation started for ${m.id}`)
                    }
                  >
                    Start simulation
                  </Btn>
                </>
              )}
              {role === 'authority' && (
                <>
                  <Btn
                    variant="outline"
                    disabled={m.verified}
                    onClick={() =>
                      go(() => api.verifyUrgency(m.id), 'Urgency claim verified')
                    }
                  >
                    Verify urgency
                  </Btn>
                  <Btn
                    variant="secondary"
                    onClick={() =>
                      go(() => api.reserve(m.id), `Demo reservation confirmed for ${m.id}`)
                    }
                  >
                    Confirm demo reservation
                  </Btn>
                </>
              )}
              <Btn
                variant="danger"
                onClick={() => go(() => api.cancel(m.id), 'Mission cancelled')}
              >
                Cancel
              </Btn>
            </div>

            {err && (
              <p className="mt-3 text-xs font-semibold text-rose-600" role="alert">
                {err}
              </p>
            )}
          </Card>

          {/* Interactive Priority & Feasibility Card */}
          <Card
            t="Allocation Priority & Safety Feasibility"
            subtitle="Proposed prototype weights — high score never overrides failed mandatory checks"
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-tech text-xs font-bold uppercase text-slate-600">
                    Composite Score
                  </span>
                  <span className="font-mono-data text-2xl font-bold text-slate-900">
                    {priority.score} <span className="text-xs font-normal text-slate-400">/ 100</span>
                  </span>
                </div>
                <ul className="mt-2.5 space-y-1 text-[11px] text-slate-600">
                  <li>
                    Verified urgency (40%):{' '}
                    <b className="font-mono-data">{priority.weights.verifiedUrgency.value}</b>
                  </li>
                  <li>
                    Public benefit (25%):{' '}
                    <b className="font-mono-data">{priority.weights.publicBenefit.value}</b>
                  </li>
                  <li>
                    Fair-share eligibility (20%):{' '}
                    <b className="font-mono-data">{priority.weights.fairShare.value}</b>
                  </li>
                  <li>
                    Low community impact (15%):{' '}
                    <b className="font-mono-data">{priority.weights.lowImpact.value}</b>
                  </li>
                </ul>
              </div>

              <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-xs">
                <p className="font-tech text-xs font-bold uppercase text-slate-600">
                  Battery, Payload &amp; Weather Gate
                </p>
                <p className="flex items-center justify-between">
                  <span>Declared Payload</span>
                  <span className="font-mono-data font-semibold">
                    {m.payload} / {drone?.payloadLimit ?? '?'} kg
                  </span>
                </p>
                <p className="flex items-center justify-between">
                  <span>Drone Battery</span>
                  <span className="font-mono-data font-semibold text-emerald-700">
                    {drone?.batteryPct ?? '?'}% (min 25%)
                  </span>
                </p>
                <p className="flex items-center justify-between">
                  <span>Weather ({s.weather.source})</span>
                  <Chip v={s.weather.status} />
                </p>
              </div>
            </div>
          </Card>
        </div>

        {/* Right 5 columns: Constraint Check + Route Advisor + Altitude Advisor */}
        <div className="space-y-5 lg:col-span-5">
          <Card t="Mandatory Constraint Check" subtitle="Deterministic policy & GeoFence gate">
            {m.result ? (
              <div className="space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip v={m.result.check} />
                  <span className="font-mono-data text-slate-500">
                    Assessed v{m.result.version}
                    {m.result.version !== m.version ? ' (STALE — recheck required)' : ''}
                  </span>
                </div>
                <p className="text-slate-700">
                  {m.result.reasons.length
                    ? `Reason codes: ${m.result.reasons.join(', ')}`
                    : 'All mandatory GeoFence, payload, battery, and policy gates passed.'}
                </p>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <Chip v="UNKNOWN" />
                <span>Not assessed yet. Unknown never counts as clearance.</span>
              </div>
            )}
          </Card>

          <Card
            t="Route Advisor (A* vs Dijkstra)"
            subtitle="Prepared deterministic corridor evaluation"
            action={
              <div className="flex gap-1">
                {(['A*', 'Dijkstra'] as const).map((a) => (
                  <Btn
                    key={a}
                    compact
                    variant={algo === a ? 'primary' : 'outline'}
                    onClick={() => setAlgo(a)}
                  >
                    {a}
                  </Btn>
                ))}
              </div>
            }
          >
            {alt && (
              <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                Conflict detected on Path {m.pathId}. Prepared alternative <b>Path {alt}</b> clears
                active demo zones. Operator acceptance &amp; recheck required.
              </div>
            )}

            <div className="space-y-2">
              {candidates.map((c) => {
                const isSelected = m.pathId === c.pathId;
                return (
                  <div
                    key={c.pathId}
                    className={`rounded-xl border p-3 text-xs transition ${
                      isSelected
                        ? 'border-sky-300 bg-sky-50/70'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{c.label}</span>
                      <Chip v={c.blockedByZone ? 'BLOCKED' : 'PASS'} />
                    </div>
                    <p className="mt-1 font-mono-data text-[11px] text-slate-500">
                      {c.distanceKm} km · {c.durationMin} min · cost {c.graphCost} · {c.algorithm}{' '}
                      explored {c.exploredNodes} nodes ({c.computeMs} ms)
                    </p>
                    {role === 'operator' && !isSelected && !c.blockedByZone && (
                      <Btn
                        compact
                        variant="outline"
                        className="mt-2"
                        onClick={() =>
                          go(
                            () => api.selectPath(m.id, c.pathId),
                            `Switched to Path ${c.pathId} (version bumped — run check)`
                          )
                        }
                      >
                        <Compass className="h-3.5 w-3.5" />
                        Select Path {c.pathId}
                      </Btn>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          <Card
            t="Adaptive Altitude & Noise Advisor"
            subtitle="Illustrative residential sensitivity proxy — not measured dB"
          >
            <div className="space-y-2">
              {altProfiles.map((ap) => {
                const active = m.altitudeBand === ap.band;
                return (
                  <div
                    key={ap.band}
                    className={`rounded-xl border p-3 text-xs ${
                      active ? 'border-sky-300 bg-sky-50/70' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-data font-bold text-slate-900">
                        {ap.band} AGL (Simulated)
                      </span>
                      <Chip v={ap.permitted ? ap.estimatedImpactLabel : 'BLOCKED'} />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600">{ap.note}</p>
                    {role === 'operator' && ap.permitted && !active && (
                      <Btn
                        compact
                        variant="outline"
                        className="mt-2"
                        onClick={() =>
                          go(
                            () => api.selectAltitude(m.id, ap.band),
                            `Updated altitude profile to ${ap.band} (recheck required)`
                          )
                        }
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        Propose {ap.band}
                      </Btn>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
