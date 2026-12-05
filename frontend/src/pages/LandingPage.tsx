import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Compass,
  Cpu,
  Globe2,
  Layers,
  ShieldCheck,
  Users,
  Volume2,
} from 'lucide-react';
import { api, useBackendMode, type Role } from '../store';
import { Btn, Card, Chip, pushToast, useRevealRef } from '../ui';

const ROLE_CARDS: {
  role: Role;
  title: string;
  persona: string;
  summary: string;
  boundary: string;
  badge: string;
}[] = [
  {
    role: 'resident',
    title: 'Resident Portal',
    persona: 'Ananya Rao · Koramangala North',
    summary: 'Configure quiet hours, noise tolerance, privacy preferences, and submit mission-linked complaints.',
    boundary: 'No raw operator footage or mission approvals',
    badge: 'Community',
  },
  {
    role: 'operator',
    title: 'Drone Operator',
    persona: 'Vikram Nair · Civic Fleet Ops',
    summary: 'Register drones, submit missions, compare A* corridors & altitude profiles, and run simulations.',
    boundary: 'Cannot edit authority zones or approve own missions',
    badge: 'Operations',
  },
  {
    role: 'authority',
    title: 'Demo Authority',
    persona: 'Dr. Meera Iyer · Airspace Review',
    summary: 'Publish versioned neighborhood policies, verify emergencies, confirm atomic reservations, and resolve complaints.',
    boundary: 'Internal demo reservations only — not legal aviation permits',
    badge: 'Governance',
  },
  {
    role: 'presenter',
    title: 'Presenter Demo Lab',
    persona: 'Hackathon / Judge Controller',
    summary: 'Trigger deterministic scenarios: capacity conflicts, GeoFence holds, stale telemetry, and fixture resets.',
    boundary: 'Presenter scenario controls only',
    badge: 'Demo Controls',
  },
];

const PILLARS = [
  {
    num: '01',
    icon: Users,
    title: 'Community Governance',
    desc: 'Aggregated quiet hours, camera privacy rules, and configurable neighborhood Impact Budgets.',
  },
  {
    num: '02',
    icon: Layers,
    title: 'Fair Mission Allocation',
    desc: 'Mandatory gate validation, verified emergency priority, waiting time, and fair-share operator caps.',
  },
  {
    num: '03',
    icon: Compass,
    title: 'GeoFence & A* Route Advisor',
    desc: 'Freshness-checked exclusion zones and deterministic A* vs Dijkstra candidate corridor comparison.',
  },
  {
    num: '04',
    icon: Volume2,
    title: 'Adaptive Altitude & Noise',
    desc: 'Residential sensitivity polygons paired with qualitative altitude profile comparisons (no fabricated dB).',
  },
  {
    num: '05',
    icon: Globe2,
    title: '3D Digital Twin & Cesium',
    desc: 'Interactive CesiumJS globe, Three.js 3D city twin, prepared reconstruction mesh, and 2D schematic fallback.',
  },
  {
    num: '06',
    icon: ShieldCheck,
    title: 'Safety & Accountability',
    desc: 'Battery/weather feasibility, stale telemetry detection, flight replay, complaints, and append-only audit logs.',
  },
  {
    num: '07',
    icon: Bot,
    title: 'Grounded AI Copilot',
    desc: 'Read-only voice and text assistant citing recorded assessments and budgets without bypassing safety checks.',
  },
];

const RESEARCH_MATRIX = [
  { algo: 'A* (Primary MVP)', advantage: 'Goal-directed heuristic graph search', decision: 'Primary Deterministic Engine' },
  { algo: 'Dijkstra', advantage: 'Minimum-cost baseline across identical graphs', decision: 'Live Benchmark Baseline' },
  { algo: 'ACO / PSO', advantage: 'Swarm multi-objective route convergence', decision: 'Future Research Module' },
  { algo: 'GA / Deep RL', advantage: 'Rural energy & dense urban adaptation', decision: 'Future Dataset Extension' },
];

export function LandingPage() {
  const backendMode = useBackendMode();
  const [heroImgOk, setHeroImgOk] = useState(true);
  const [scrollY, setScrollY] = useState(0);
  const pillarsRef = useRevealRef();
  const researchRef = useRevealRef();

  const handleLogin = (role: Role) => {
    Promise.resolve(api.login(role)).catch((e) => {
      pushToast('error', (e as Error).message || 'Sign-in failed');
    });
  };

  useEffect(() => {
    const onScroll = () => setScrollY(Math.min(180, window.scrollY));
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="min-h-dvh bg-[#fbfbfa] text-slate-900">
      {/* Sticky Frosted Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-sky-400 shadow-xs">
              <Compass className="h-5 w-5" />
            </div>
            <div>
              <span className="font-display text-base font-bold tracking-tight text-slate-900">
                SKYRIGHTS 3.0
              </span>
              <span className="ml-2 hidden rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-tech text-[10px] font-semibold uppercase tracking-wider text-amber-800 sm:inline-block">
                Simulation Mode
              </span>
              <span
                className={`ml-1.5 hidden rounded-full border px-2.5 py-0.5 font-tech text-[10px] font-semibold uppercase tracking-wider sm:inline-block ${
                  backendMode === 'live'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-100 text-slate-600'
                }`}
              >
                {backendMode === 'live' ? 'FastAPI + SQLite Live' : 'Local Fixture Mode'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="#roles"
              className="hidden text-xs font-medium text-slate-600 hover:text-slate-900 sm:inline"
            >
              Demo Portals
            </a>
            <a
              href="#research"
              className="hidden text-xs font-medium text-slate-600 hover:text-slate-900 sm:inline"
            >
              Research Basis
            </a>
            <Btn compact onClick={() => handleLogin('authority')}>
              Launch Authority Console
              <ArrowRight className="h-3.5 w-3.5" />
            </Btn>
          </div>
        </div>
      </header>

      {/* Full-Bleed Higgsfield-Style Cinematic Light Hero */}
      <section className="relative overflow-hidden border-b border-slate-200/70 bg-gradient-to-br from-sky-50 via-[#fbfbfa] to-emerald-50/50">
        {heroImgOk && (
          <div
            className="pointer-events-none absolute inset-0 overflow-hidden"
            style={{ transform: `translateY(${scrollY * 0.16}px)` }}
          >
            <img
              src="./campus/bitm-gate-overview.jpg"
              alt="Aerial view of BITM Ballari campus"
              onError={() => setHeroImgOk(false)}
              className="sr-hero-media h-full w-full object-cover opacity-30"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-white/75 via-white/80 to-[#fbfbfa]" />
          </div>
        )}

        <div className="relative mx-auto max-w-6xl px-4 py-14 sm:py-20">
          <div className="max-w-3xl sr-enter">
            <div className="mb-4 inline-flex flex-wrap items-center gap-2 rounded-full border border-sky-200 bg-white/90 px-3.5 py-1.5 shadow-xs backdrop-blur-md">
              <Activity className="h-3.5 w-3.5 text-sky-600" />
              <span className="font-tech text-xs font-semibold uppercase tracking-wider text-slate-800">
                BITM Ballari Campus Digital Twin · 15.1683°N, 76.8504°E
              </span>
            </div>

            <h1 className="font-display text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl lg:text-6xl">
              Airspace allocation that answers to the neighborhood.
            </h1>
            <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600 sm:text-lg">
              SkyRights 3.0 connects residents, drone operators, and civic authorities in one
              deterministic simulation—evaluating geographical safety, fair-share capacity,
              adaptive noise-aware altitude profiles, and 3D digital twin telemetry.
            </p>

            {/* Demo Mode Disclosure Banner */}
            <div className="mt-6 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 p-4 text-xs text-amber-950 shadow-xs backdrop-blur-md">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <span className="font-tech font-bold uppercase tracking-wider">
                  Demo Mode Disclosure:
                </span>{' '}
                Software simulation &amp; decision-support prototype using local fixtures. Exclusion
                zones are synthetic, reservations are internal, and nothing on this platform issues
                legal aviation permits or controls physical aircraft.
              </div>
            </div>

            <div className="mt-8 flex flex-wrap gap-3">
              <Btn onClick={() => handleLogin('operator')}>
                Enter as Operator
                <ArrowRight className="h-4 w-4" />
              </Btn>
              <Btn variant="outline" onClick={() => handleLogin('resident')}>
                Enter as Resident
              </Btn>
              <Btn variant="outline" onClick={() => handleLogin('presenter')}>
                Open Presenter Demo Lab
              </Btn>
            </div>
          </div>
        </div>
      </section>

      {/* Role Sign-In Portals */}
      <section id="roles" className="mx-auto max-w-6xl px-4 py-14">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-tech text-xs font-bold uppercase tracking-widest text-sky-700">
              Role-Based Access Control
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Sign in with a seeded demo account
            </h2>
          </div>
          <Chip v="PASS" />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          {ROLE_CARDS.map((rc, i) => (
            <div
              key={rc.role}
              style={{ animationDelay: `${i * 60}ms` }}
              className="sr-enter flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_4px_24px_-4px_rgba(15,23,42,0.06)] transition duration-200 ease-out hover:-translate-y-1 hover:shadow-lg"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 font-tech text-[11px] font-semibold uppercase tracking-wide text-sky-700">
                    {rc.badge}
                  </span>
                  <span className="font-mono-data text-[11px] text-slate-400">{rc.role}</span>
                </div>
                <h3 className="mt-3 font-display text-lg font-bold text-slate-900">{rc.title}</h3>
                <p className="mt-0.5 text-xs font-medium text-slate-500">{rc.persona}</p>
                <p className="mt-3 text-xs leading-relaxed text-slate-600">{rc.summary}</p>
              </div>

              <div className="mt-5 space-y-3 border-t border-slate-100 pt-3">
                <p className="text-[11px] text-slate-500">Guardrail: {rc.boundary}</p>
                <Btn className="w-full" onClick={() => handleLogin(rc.role)}>
                  Sign in as {rc.role}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Btn>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 7 Pillars Scroll Reveal Section */}
      <section className="border-t border-slate-200/70 bg-slate-50/70 py-14">
        <div ref={pillarsRef} className="sr-reveal mx-auto max-w-6xl px-4">
          <div className="mb-8 max-w-2xl">
            <p className="font-tech text-xs font-bold uppercase tracking-widest text-sky-700">
              Platform Architecture
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Seven integrated pillars, zero unnecessary complexity
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {PILLARS.map((p) => {
              const Icon = p.icon;
              return (
                <div
                  key={p.num}
                  className="rounded-2xl border border-slate-200/80 bg-white/95 p-5 shadow-xs transition duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700 ring-1 ring-sky-200/70">
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="font-mono-data text-xs font-semibold text-slate-400">
                      PILLAR {p.num}
                    </span>
                  </div>
                  <h3 className="mt-3.5 font-display text-base font-bold text-slate-900">
                    {p.title}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{p.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Research Basis & Algorithm Selection */}
      <section id="research" className="border-t border-slate-200/70 bg-white py-14">
        <div ref={researchRef} className="sr-reveal mx-auto max-w-6xl px-4">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="lg:col-span-1">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 font-tech text-[11px] font-semibold uppercase tracking-wide text-indigo-700">
                <Cpu className="h-3.5 w-3.5" />
                Research-Informed Engine
              </div>
              <h2 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900">
                Deterministic routing first; swarm as benchmarked extension
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                Informed by Shirabayashi &amp; Ruiz (IEEE Access, 2023) and Sukhomlinova &amp;
                Sotnik (M&amp;MS, 2025): UAV path planning balances energy, safety, obstacles, and
                shared airspace—not just shortest path.
              </p>
              <p className="mt-3 text-xs text-slate-500">
                For prototype reliability, SkyRights separates geographical validation, mission
                allocation, and deterministic A* / Dijkstra routing from future ACO/PSO studies.
              </p>
            </div>

            <div className="lg:col-span-2">
              <Card t="Path Planning & Trajectory Selection Matrix">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 font-tech uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 pr-4">Algorithm</th>
                        <th className="py-2.5 pr-4">Primary Advantage</th>
                        <th className="py-2.5">SkyRights 3.0 Decision</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {RESEARCH_MATRIX.map((row, idx) => (
                        <tr key={row.algo} className={idx % 2 === 1 ? 'bg-slate-50/60' : ''}>
                          <td className="py-3 pr-4 font-semibold text-slate-900">{row.algo}</td>
                          <td className="py-3 pr-4 text-slate-600">{row.advantage}</td>
                          <td className="py-3">
                            <span
                              className={`inline-block rounded-full border px-2.5 py-0.5 font-tech text-[11px] font-semibold ${
                                idx === 0
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : idx === 1
                                    ? 'border-sky-200 bg-sky-50 text-sky-700'
                                    : 'border-slate-200 bg-slate-100 text-slate-600'
                              }`}
                            >
                              {row.decision}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
