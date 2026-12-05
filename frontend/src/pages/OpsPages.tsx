import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Box,
  Download,
  Globe,
  History,
  Layers,
  MapPin,
  MessageSquareWarning,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import { BITM_CENTER, buildCampusGeoJSON, buildGazeboWorldFile } from '../bitmCampus';
import { CesiumGlobe } from '../components/CesiumGlobe';
import { MediaPanel } from '../components/MediaPanel';
import { Scene3D } from '../components/Scene3D';
import { isZoneExpired } from '../routing';
import { api, health, useS, type Complaint } from '../store';
import {
  Btn,
  Card,
  Chip,
  EmptyState,
  PanelErrorBoundary,
  Schematic,
  guard,
  inp,
  pushToast,
} from '../ui';

export function Airspace() {
  const s = useS();
  const role = s.user!.role;
  const [err, setErr] = useState('');

  const downloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    pushToast('success', `Downloaded ${filename}`);
  };

  return (
    <div className="space-y-5 sr-enter">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card
          t="BITM Ballari Airspace & Land-Use Overlay"
          subtitle={`${BITM_CENTER.campus} (${BITM_CENTER.lat}°N, ${BITM_CENTER.lon}°E · ${BITM_CENTER.elevationM}m ASL)`}
          className="lg:col-span-7"
          action={
            <div className="flex flex-wrap gap-1.5">
              <Btn
                compact
                variant="outline"
                onClick={() =>
                  downloadFile(
                    'bitm_ballari_campus.world',
                    buildGazeboWorldFile(),
                    'application/xml'
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export Gazebo .world
              </Btn>
              <Btn
                compact
                variant="outline"
                onClick={() =>
                  downloadFile(
                    'bitm_ballari_buildings.geojson',
                    buildCampusGeoJSON(),
                    'application/geo+json'
                  )
                }
              >
                <Download className="h-3.5 w-3.5" />
                Export GeoJSON
              </Btn>
            </div>
          }
        >
          <Schematic
            zones={s.zones}
            neighborhoods={s.neighborhoods}
            paths={['A', 'B', 'C']}
          />
        </Card>

        <div className="space-y-4 lg:col-span-5">
          <Card t="GeoFence Layers & Freshness" subtitle="Expired sources default to UNKNOWN">
            <div className="space-y-3">
              {s.zones.map((z) => {
                const expired = isZoneExpired(z, s.now);
                return (
                  <div
                    key={z.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {z.id} · {z.name}
                      </span>
                      <Chip v={expired ? 'UNKNOWN' : z.active ? 'BLOCKED' : 'PASS'} />
                    </div>
                    <p className="mt-1 font-mono-data text-[11px] text-slate-500">
                      Ceiling: {z.maxAltitudeM}m · Rev {z.revision} · Source: {z.source}
                    </p>
                    <p className="mt-0.5 font-mono-data text-[11px] text-slate-500">
                      Valid until: {z.validUntil.slice(0, 19).replace('T', ' ')} UTC{' '}
                      {expired ? '(EXPIRED)' : ''}
                    </p>
                    {(role === 'authority' || role === 'presenter') && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <Btn
                          compact
                          variant={z.active ? 'outline' : 'danger'}
                          onClick={() =>
                            guard(
                              setErr,
                              () => api.setZone(!z.active, z.id),
                              `${z.id} ${z.active ? 'cleared' : 'activated'}`
                            )
                          }
                        >
                          {z.active ? 'Clear zone' : 'Activate zone'}
                        </Btn>
                        {z.id === 'Z-1' && (
                          <Btn
                            compact
                            variant="outline"
                            onClick={() =>
                              guard(
                                setErr,
                                () => api.demo.expireZone(!expired),
                                expired ? 'Zone source refreshed' : 'Zone source marked expired'
                              )
                            }
                          >
                            {expired ? 'Refresh validity' : 'Simulate expired source'}
                          </Btn>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {err && <p className="mt-2 text-xs text-rose-600">{err}</p>}
          </Card>

          <Card t="Residential Sensitivity Zones" subtitle="Drives Altitude Advisor proxy checks">
            <div className="space-y-2 text-xs">
              {s.neighborhoods.map((nb) => (
                <div
                  key={nb.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5"
                >
                  <div>
                    <p className="font-semibold text-slate-900">{nb.name}</p>
                    <p className="text-[11px] text-slate-500">{nb.district}</p>
                  </div>
                  <Chip v={nb.noiseSensitivity === 'HIGH' ? 'REVIEW' : 'PASS'} />
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

type CommandViewport = 'three-twin' | 'cesium' | 'schematic' | 'reconstruction';

export function Command() {
  const s = useS();
  const [sel, setSel] = useState(s.drones[0]?.id ?? 'UAV-001');
  const [viewport, setViewport] = useState<CommandViewport>('three-twin');
  const [fleetQuery, setFleetQuery] = useState('');
  const [replayIdx, setReplayIdx] = useState(0);
  const [replaying, setReplaying] = useState(false);

  const t = s.tele[sel];
  const h = health(s, sel);
  const activeMission = s.missions.find(
    (x) =>
      x.droneId === sel &&
      ['SIM_ACTIVE', 'RESERVED', 'REVIEW_REQUIRED', 'COMPLETED'].includes(x.status)
  );
  const frames = activeMission ? (s.replayHistory[activeMission.id] ?? []) : [];
  const replayFrame = frames.length ? frames[Math.min(replayIdx, frames.length - 1)] : undefined;

  useEffect(() => {
    if (!replaying || frames.length <= 1) return;
    const timer = setInterval(() => {
      setReplayIdx((prev) => {
        if (prev + 1 >= frames.length) {
          setReplaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 550);
    return () => clearInterval(timer);
  }, [replaying, frames.length]);

  const marks = s.drones
    .map((d) => {
      const x = s.tele[d.id];
      const st = health(s, d.id);
      return {
        id: d.id,
        p: st === 'ONLINE' && x ? x.last : null,
        last: x?.last ?? null,
        stale: st !== 'ONLINE',
        source: x?.source ?? d.source,
        selected: d.id === sel,
      };
    })
    .filter((x) => x.last);

  const filteredDrones = s.drones.filter(
    (d) =>
      d.id.toLowerCase().includes(fleetQuery.toLowerCase()) ||
      d.name.toLowerCase().includes(fleetQuery.toLowerCase())
  );

  const canViewMedia = s.user?.role === 'operator' || s.user?.role === 'authority';

  return (
    <div className="space-y-5 sr-enter">
      {/* Top 3-column Command Center */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Fleet selector */}
        <Card t="Fleet Monitor" subtitle="Select unit to inspect" className="lg:col-span-3">
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <input
              className={`${inp} min-h-9 pl-9 py-1.5 text-xs`}
              placeholder="Filter fleet..."
              value={fleetQuery}
              onChange={(e) => setFleetQuery(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            {filteredDrones.map((d) => {
              const st = health(s, d.id);
              const isSel = sel === d.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    setSel(d.id);
                    setReplayIdx(0);
                    setReplaying(false);
                  }}
                  className={`flex min-h-11 w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition duration-150 ${
                    isSel
                      ? 'border-sky-300 bg-sky-50/80 shadow-xs'
                      : 'border-slate-100 bg-slate-50/60 hover:border-slate-200 hover:bg-white'
                  }`}
                >
                  <div>
                    <p className="font-mono-data font-bold text-slate-900">{d.id}</p>
                    <p className="text-[11px] text-slate-500">{d.name}</p>
                  </div>
                  <Chip v={st} />
                </button>
              );
            })}
          </div>
        </Card>

        {/* Center 3D / Cesium / Schematic Viewport */}
        <Card
          t="3D Command Viewport"
          subtitle="Map, camera, and reconstruction remain independent"
          className="lg:col-span-6"
          action={
            <div className="flex flex-wrap gap-1">
              <Btn
                compact
                variant={viewport === 'three-twin' ? 'primary' : 'outline'}
                onClick={() => setViewport('three-twin')}
              >
                <Layers className="h-3.5 w-3.5" />
                3D Twin
              </Btn>
              <Btn
                compact
                variant={viewport === 'cesium' ? 'primary' : 'outline'}
                onClick={() => setViewport('cesium')}
              >
                <Globe className="h-3.5 w-3.5" />
                Cesium
              </Btn>
              <Btn
                compact
                variant={viewport === 'schematic' ? 'primary' : 'outline'}
                onClick={() => setViewport('schematic')}
              >
                2D Map
              </Btn>
              <Btn
                compact
                variant={viewport === 'reconstruction' ? 'primary' : 'outline'}
                onClick={() => setViewport('reconstruction')}
              >
                <Box className="h-3.5 w-3.5" />
                3D Recon
              </Btn>
            </div>
          }
        >
          <PanelErrorBoundary
            title="3D Viewport"
            fallback={
              <Schematic
                zones={s.zones}
                neighborhoods={s.neighborhoods}
                marks={marks}
                onSelectDrone={setSel}
              />
            }
          >
            {viewport === 'three-twin' && (
              <Scene3D
                mode="digital-twin"
                zones={s.zones}
                neighborhoods={s.neighborhoods}
                drones={s.drones}
                tele={s.tele}
                healthOf={(id) => health(s, id)}
                selectedDroneId={sel}
                activePath={activeMission?.pathId}
              />
            )}
            {viewport === 'cesium' && (
              <CesiumGlobe
                zones={s.zones}
                drones={s.drones}
                tele={s.tele}
                healthOf={(id) => health(s, id)}
                selectedDroneId={sel}
              />
            )}
            {viewport === 'schematic' && (
              <Schematic
                zones={s.zones}
                neighborhoods={s.neighborhoods}
                paths={['A', 'B', 'C']}
                activePath={activeMission?.pathId}
                marks={marks}
                onSelectDrone={setSel}
              />
            )}
            {viewport === 'reconstruction' && (
              <Scene3D
                mode="reconstruction"
                zones={s.zones}
                neighborhoods={s.neighborhoods}
                drones={s.drones}
                tele={s.tele}
                healthOf={(id) => health(s, id)}
                selectedDroneId={sel}
              />
            )}
          </PanelErrorBoundary>
        </Card>

        {/* Right Telemetry Inspector */}
        <Card t="Selected Unit Telemetry" subtitle="Source-labelled live snapshot" className="lg:col-span-3">
          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Unit ID</span>
              <span className="font-mono-data font-bold text-slate-900">{sel}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Data Source</span>
              <Chip v={t?.source ?? 'SIMULATED'} />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Link Health</span>
              <Chip v={h} />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Last Update</span>
              <span className="font-mono-data text-slate-800">
                {t ? `${Math.max(0, Math.round((s.now - t.lastAt) / 1000))}s ago · #${t.seq}` : 'None'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">WGS84 Coord</span>
              <span className="font-mono-data text-slate-800">
                {t ? `${t.lat.toFixed(4)}, ${t.lon.toFixed(4)}` : 'Unknown'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Altitude</span>
              <span className="font-mono-data text-slate-800">
                {t?.altitudeM !== null && t?.altitudeM !== undefined
                  ? `${t.altitudeM}m (${t.altitudeDatum})`
                  : 'Null (unknown)'}
              </span>
            </div>
            {t?.accuracyM !== null && t?.accuracyM !== undefined && (
              <div className="flex items-center justify-between">
                <span className="text-slate-500">GPS Accuracy</span>
                <span className="font-mono-data text-slate-800">±{Math.round(t.accuracyM)} m</span>
              </div>
            )}

            {h !== 'ONLINE' && t && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                Current position unknown (&gt;5s stale). Marker displays last known coordinates only.
              </div>
            )}

            <div className="border-t border-slate-100 pt-2.5">
              <p className="text-[11px] text-slate-500">Linked Mission</p>
              {activeMission ? (
                <div className="mt-1 flex items-center justify-between">
                  <Link className="font-mono-data font-bold text-sky-700 underline" to={`/missions/${activeMission.id}`}>
                    {activeMission.id}
                  </Link>
                  <Chip v={activeMission.status} />
                </div>
              ) : (
                <p className="mt-1 text-slate-600">No active mission on {sel}</p>
              )}
            </div>
          </div>
        </Card>
      </div>

      {/* Bottom 2-column Media + Flight Replay */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card
          t="Drone Camera & Media Panel"
          subtitle="Sample recorded feed or explicit-permission local camera"
        >
          <PanelErrorBoundary title="Camera Media Panel">
            <MediaPanel
              droneId={sel}
              missionId={activeMission?.id}
              canViewMedia={Boolean(canViewMedia)}
            />
          </PanelErrorBoundary>
        </Card>

        <Card
          t="Flight Replay Timeline"
          subtitle="Recorded simulated position frames (distinct from live stream)"
          action={<Chip v={frames.length ? 'SIMULATED' : 'UNKNOWN'} />}
        >
          {frames.length > 0 ? (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono-data font-semibold text-slate-800">
                  Mission {activeMission?.id} · Frame {replayIdx + 1}/{frames.length}
                </span>
                <div className="flex gap-1.5">
                  <Btn
                    compact
                    variant="outline"
                    onClick={() => setReplaying((r) => !r)}
                    disabled={frames.length <= 1}
                  >
                    {replaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {replaying ? 'Pause' : 'Play replay'}
                  </Btn>
                  <Btn
                    compact
                    variant="outline"
                    onClick={() => {
                      setReplaying(false);
                      setReplayIdx(0);
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Btn>
                </div>
              </div>

              <input
                type="range"
                min={0}
                max={Math.max(0, frames.length - 1)}
                value={Math.min(replayIdx, frames.length - 1)}
                onChange={(e) => {
                  setReplaying(false);
                  setReplayIdx(Number(e.target.value));
                }}
                aria-label="Flight replay timeline scrubber"
                className="w-full accent-sky-600"
              />

              {replayFrame && (
                <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3 font-mono-data text-[11px]">
                  <div>
                    <span className="text-slate-500">Coord:</span>{' '}
                    <b>
                      {replayFrame.lat.toFixed(4)}, {replayFrame.lon.toFixed(4)}
                    </b>
                  </div>
                  <div>
                    <span className="text-slate-500">Alt:</span> <b>{replayFrame.altitudeM}m</b>
                  </div>
                  <div>
                    <span className="text-slate-500">Time:</span>{' '}
                    <b>{replayFrame.timestamp.slice(11, 19)} UTC</b>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              icon={<History className="h-5 w-5" />}
              title="No replay frames captured yet"
              description="Reserve and start a simulated mission to record timestamped flight replay frames."
            />
          )}
        </Card>
      </div>
    </div>
  );
}

export function Complaints() {
  const s = useS();
  const role = s.user!.role;
  const [f, setF] = useState({
    neighborhoodId: s.neighborhoods[0].id,
    category: 'Noise' as Complaint['category'],
    occurredAt: 'Today 18:10',
    area: '',
    description: '',
  });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');

  const visible =
    role === 'authority'
      ? s.complaints
      : s.complaints.filter((c) => c.residentId === s.user!.id);

  return (
    <div className="space-y-5 sr-enter">
      {role === 'resident' && (
        <Card
          t="Report Noise, Privacy, or Safety Concern"
          subtitle="System correlates potential candidate missions — authority review determines attribution"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <select
              className={inp}
              value={f.neighborhoodId}
              onChange={(e) => setF({ ...f, neighborhoodId: e.target.value })}
            >
              {s.neighborhoods.map((nb) => (
                <option key={nb.id} value={nb.id}>
                  {nb.name}
                </option>
              ))}
            </select>
            <select
              className={inp}
              value={f.category}
              onChange={(e) => setF({ ...f, category: e.target.value as Complaint['category'] })}
            >
              <option value="Noise">Noise disturbance</option>
              <option value="Privacy / Camera">Privacy / Camera concern</option>
              <option value="Low Altitude">Low altitude pass</option>
              <option value="Safety / Deviation">Safety / Route deviation</option>
            </select>
            <input
              className={inp}
              placeholder="Time (e.g. Today 18:10)"
              value={f.occurredAt}
              onChange={(e) => setF({ ...f, occurredAt: e.target.value })}
            />
            <input
              className={inp}
              placeholder="Block / Street crossroad"
              value={f.area}
              onChange={(e) => setF({ ...f, area: e.target.value })}
            />
          </div>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row">
            <input
              className={inp}
              placeholder="Describe what happened..."
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
            />
            <Btn
              className="shrink-0"
              onClick={() =>
                guard(
                  setErr,
                  () => {
                    api.submitComplaint(f);
                    setF({ ...f, area: '', description: '' });
                  },
                  'Complaint logged for authority review'
                )
              }
            >
              Submit Complaint
            </Btn>
          </div>
          {err && <p className="mt-2 text-xs text-rose-600">{err}</p>}
        </Card>
      )}

      <Card
        t="Accountability & Complaint Cases"
        subtitle="Candidate mission associations require human review and are never automatic proof"
      >
        {visible.length ? (
          <div className="space-y-3">
            {visible.map((c) => (
              <div
                key={c.id}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-data font-bold text-slate-900">{c.id}</span>
                    <span className="font-semibold text-slate-800">{c.category}</span>
                    <span className="text-slate-500">
                      · {c.area} · {c.occurredAt}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {c.duplicateGroupCount > 1 && (
                      <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        Grouped reports: {c.duplicateGroupCount}
                      </span>
                    )}
                    <Chip v={c.status} />
                  </div>
                </div>

                <p className="mt-2 text-slate-700">{c.description}</p>
                <p className="mt-1.5 font-mono-data text-[11px] text-slate-500">
                  Candidate mission matches (unverified):{' '}
                  {c.candidateMissionIds.length ? c.candidateMissionIds.join(', ') : 'None found'}
                </p>
                {c.resolutionNote && (
                  <p className="mt-1 text-[11px] font-medium text-slate-700">
                    Reviewer note: {c.resolutionNote}
                  </p>
                )}

                {role === 'authority' && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3">
                    <input
                      className={`${inp} min-h-9 flex-1 py-1.5 text-xs`}
                      placeholder="Enter authority review reason..."
                      value={notes[c.id] ?? ''}
                      onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })}
                    />
                    <Btn
                      compact
                      variant="secondary"
                      onClick={() =>
                        guard(
                          setErr,
                          () =>
                            api.reviewComplaint(
                              c.id,
                              'RESOLVED',
                              notes[c.id] || 'Verified against replay telemetry'
                            ),
                          `${c.id} marked resolved`
                        )
                      }
                    >
                      Resolve
                    </Btn>
                    <Btn
                      compact
                      variant="outline"
                      onClick={() =>
                        guard(
                          setErr,
                          () =>
                            api.reviewComplaint(
                              c.id,
                              'DISMISSED',
                              notes[c.id] || 'No mission correlation in time window'
                            ),
                          `${c.id} dismissed`
                        )
                      }
                    >
                      Dismiss
                    </Btn>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<MessageSquareWarning className="h-5 w-5" />}
            title="No complaints filed"
            description="Submitted resident reports appear here with candidate mission links."
          />
        )}
      </Card>
    </div>
  );
}

export function Audit() {
  const s = useS();
  const mine = s.user!.role === 'operator';
  const [q, setQ] = useState('');

  const rows = useMemo(() => {
    const query = q.trim().toLowerCase();
    return s.audit.filter((a) => {
      if (mine && a.actor !== s.user!.id && a.actor !== 'system') return false;
      if (!query) return true;
      return (
        a.ev.toLowerCase().includes(query) ||
        a.actor.toLowerCase().includes(query) ||
        a.reason.toLowerCase().includes(query) ||
        a.entityId.toLowerCase().includes(query)
      );
    });
  }, [s.audit, mine, s.user, q]);

  const exportAudit = () => {
    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `skyrights-audit-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast('success', 'Audit log exported as JSON');
  };

  return (
    <Card
      t="Append-Only Audit Timeline"
      subtitle="Every policy update, assessment, reservation, and alert records actor, version, and reason"
      className="sr-enter"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${inp} min-h-9 w-48 py-1.5 text-xs`}
            placeholder="Search events..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Btn compact variant="outline" onClick={exportAudit}>
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </Btn>
        </div>
      }
    >
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 font-tech uppercase tracking-wider text-slate-500">
                <th className="py-2 pr-3">Time (UTC)</th>
                <th className="py-2 pr-3">Actor</th>
                <th className="py-2 pr-3">Entity</th>
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3">Policy</th>
                <th className="py-2">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((a, idx) => (
                <tr key={a.id} className={idx % 2 === 1 ? 'bg-slate-50/60' : ''}>
                  <td className="py-2.5 pr-3 font-mono-data text-slate-500">{a.t.slice(11, 19)}</td>
                  <td className="py-2.5 pr-3 font-mono-data font-medium text-slate-800">{a.actor}</td>
                  <td className="py-2.5 pr-3 font-mono-data text-sky-700">{a.entityId}</td>
                  <td className="py-2.5 pr-3 font-semibold text-slate-900">{a.ev}</td>
                  <td className="py-2.5 pr-3 font-mono-data text-slate-500">v{a.policyVersion}</td>
                  <td className="py-2.5 text-slate-600">{a.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title="No audit events match"
          description="Actions taken across portals are appended chronologically here."
        />
      )}
    </Card>
  );
}

export function Demo() {
  const s = useS();
  const [err, setErr] = useState('');
  const expired = s.zones[0] ? isZoneExpired(s.zones[0], s.now) : false;

  return (
    <div className="space-y-5 sr-enter">
      <Card
        t="Presenter Demo Lab (Scenario Controls)"
        subtitle="Mutates real deterministic fixture state for judge walkthroughs — unavailable to standard roles"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Btn
            variant="outline"
            onClick={() =>
              guard(setErr, api.demo.reset, 'All simulation fixtures reset cleanly')
            }
          >
            <RefreshCw className="h-4 w-4" />
            Reset Fixtures
          </Btn>
          <Btn
            variant={s.zone ? 'secondary' : 'danger'}
            onClick={() =>
              guard(
                setErr,
                () => api.setZone(!s.zone, 'Z-1'),
                s.zone ? 'Zone Z-1 cleared' : 'Zone Z-1 activated'
              )
            }
          >
            <ShieldAlert className="h-4 w-4" />
            {s.zone ? 'Clear GeoFence Z-1' : 'Activate GeoFence Z-1'}
          </Btn>
          <Btn
            variant="primary"
            onClick={() =>
              guard(
                setErr,
                api.demo.conflict,
                'Seeded overlapping Medical (M-102) vs Retail (M-101) requests'
              )
            }
          >
            <Layers className="h-4 w-4" />
            Seed Medical vs Commercial Conflict
          </Btn>
          <Btn
            variant={s.frozen ? 'secondary' : 'outline'}
            onClick={() =>
              guard(
                setErr,
                () => api.demo.freeze(!s.frozen),
                s.frozen ? 'Telemetry resumed' : 'Telemetry frozen (will go STALE in 5s)'
              )
            }
          >
            <WifiOff className="h-4 w-4" />
            {s.frozen ? 'Resume Telemetry' : 'Freeze Telemetry (Stale Test)'}
          </Btn>
          <Btn
            variant="outline"
            onClick={() =>
              guard(
                setErr,
                () => api.demo.expireZone(!expired),
                expired ? 'Restriction validity restored' : 'Restriction marked expired -> UNKNOWN'
              )
            }
          >
            <AlertTriangle className="h-4 w-4" />
            {expired ? 'Restore Zone Validity' : 'Simulate Expired Zone (T03)'}
          </Btn>
          <Btn
            variant="outline"
            onClick={() =>
              guard(
                setErr,
                api.demo.triggerDeviation,
                'Simulated non-compliance deviation recorded'
              )
            }
          >
            <AlertTriangle className="h-4 w-4" />
            Trigger Route Deviation Alert
          </Btn>
        </div>
        {err && <p className="mt-3 text-xs text-rose-600">{err}</p>}
      </Card>

      <Card t="Judge Walkthrough Script" subtitle="Sign out to switch roles and observe real RBAC behavior">
        <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700">
          <li>Click <b>Seed Medical vs Commercial Conflict</b> here, then sign in as <b>authority</b> to verify emergency M-102 takes priority over commercial M-101.</li>
          <li>Click <b>Activate GeoFence Z-1</b> and sign in as <b>operator</b> to observe M-001 flagged for review and routed via Path B or Path C using deterministic A*.</li>
          <li>Confirm reservation as <b>authority</b>, start simulation as <b>operator</b>, and open <b>3D Command Center</b> to watch the Three.js Digital Twin &amp; CesiumJS Globe move at 1 Hz.</li>
          <li>Click <b>Freeze Telemetry</b> and wait 5 seconds to verify unknown current position handling (no fabricated extrapolation).</li>
        </ol>
      </Card>
    </div>
  );
}

export function Tracker() {
  const { pairingId } = useParams();
  const s = useS();
  const pairing = s.pairings.find((p) => p.id === pairingId);
  const watchRef = useRef<number | null>(null);
  const [sharing, setSharing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    return () => {
      if (watchRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchRef.current);
      }
    };
  }, []);

  if (!pairing) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <EmptyState
          icon={<MapPin className="h-5 w-5 text-rose-600" />}
          title="Pairing Link Not Found or Expired"
          description="Ask the operator to generate a fresh 5-minute Mobile GPS pairing link from the Fleet page."
          action={
            <Link to="/">
              <Btn variant="outline">Back to SkyRights</Btn>
            </Link>
          }
        />
      </div>
    );
  }

  const expired = pairing.revoked || s.now > pairing.expiresAt;

  const startSharing = async () => {
    setErr('');
    if (!navigator.geolocation) {
      setErr('Browser Geolocation API is not supported on this device.');
      return;
    }
    try {
      await api.grantTrackerConsent(pairing.id, true);
    } catch (e) {
      setErr((e as Error).message);
      return;
    }
    setStatusMsg('Requesting GPS permission...');
    setSharing(true);
    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        void Promise.resolve(
          api.pushTrackerLocation(pairing.id, {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            accuracyM: pos.coords.accuracy ?? null,
          })
        )
          .then(() => {
            setStatusMsg(
              `Live MOBILE_GPS: ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`
            );
          })
          .catch((e) => {
            setErr((e as Error).message);
            setSharing(false);
          });
      },
      (geoErr) => {
        setErr(`Location permission denied or unavailable (${geoErr.message}). Sharing inactive.`);
        setSharing(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const stopSharing = () => {
    if (watchRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchRef.current);
      watchRef.current = null;
    }
    setSharing(false);
    setStatusMsg('Sharing paused.');
    void Promise.resolve(api.grantTrackerConsent(pairing.id, false)).catch(() => undefined);
  };

  return (
    <div className="mx-auto min-h-dvh max-w-xl px-4 py-10">
      <Card
        t={`Mobile GPS Tracker · ${pairing.droneId}`}
        subtitle="Explicit participant consent — labelled MOBILE_GPS, never airborne telemetry"
        action={<Chip v={expired ? 'BLOCKED' : sharing ? 'MOBILE_GPS' : 'UNKNOWN'} />}
      >
        <div className="space-y-4 text-xs text-slate-600">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
            By tapping <b>Share Live GPS</b>, your browser shares surface coordinates for demo
            unit <b>{pairing.droneId}</b>. Smartphone altitude is never recorded as drone altitude.
          </div>

          {expired ? (
            <p className="font-semibold text-rose-600">
              This pairing link has expired or was revoked. No location data is collected.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!sharing ? (
                <Btn onClick={startSharing}>
                  <Navigation className="h-4 w-4" />
                  Grant Consent &amp; Share Live GPS
                </Btn>
              ) : (
                <Btn variant="danger" onClick={stopSharing}>
                  Stop Sharing GPS
                </Btn>
              )}
              <Link to="/">
                <Btn variant="outline">Back to SkyRights</Btn>
              </Link>
            </div>
          )}

          {statusMsg && <p className="font-mono-data font-medium text-slate-800">{statusMsg}</p>}
          {err && (
            <p className="font-medium text-rose-600" role="alert">
              {err}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
