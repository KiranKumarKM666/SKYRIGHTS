import { useEffect, useState } from 'react';
import {
  HashRouter,
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import {
  Activity,
  Bot,
  Compass,
  FlaskConical,
  History,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Menu,
  MessageSquareWarning,
  Plane,
  Radio,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { CopilotDrawer } from './components/CopilotDrawer';
import * as P from './pages';
import { api, initBackendBridge, useBackendMode, useS, type Role } from './store';
import { Btn, EmptyState, PanelErrorBoundary, ToastHost, pushToast } from './ui';

interface NavItem {
  to: string;
  label: string;
  group: 'Core' | 'Airspace & 3D' | 'Accountability';
  icon: typeof LayoutDashboard;
}

const NAV: Record<Role, NavItem[]> = {
  resident: [
    { to: '/community', label: 'Community Portal', group: 'Core', icon: Users },
    { to: '/complaints', label: 'Complaint Centre', group: 'Accountability', icon: MessageSquareWarning },
  ],
  operator: [
    { to: '/overview', label: 'Overview', group: 'Core', icon: LayoutDashboard },
    { to: '/fleet', label: 'Drone Fleet', group: 'Core', icon: Plane },
    { to: '/missions', label: 'Mission Control', group: 'Core', icon: Activity },
    { to: '/airspace', label: 'Airspace & Zones', group: 'Airspace & 3D', icon: MapIcon },
    { to: '/command', label: '3D Command Center', group: 'Airspace & 3D', icon: Radio },
    { to: '/audit', label: 'Audit Centre', group: 'Accountability', icon: History },
  ],
  authority: [
    { to: '/overview', label: 'Overview', group: 'Core', icon: LayoutDashboard },
    { to: '/community', label: 'Community Policies', group: 'Core', icon: Users },
    { to: '/missions', label: 'Mission Allocation', group: 'Core', icon: Activity },
    { to: '/airspace', label: 'Airspace & Zones', group: 'Airspace & 3D', icon: MapIcon },
    { to: '/command', label: '3D Command Center', group: 'Airspace & 3D', icon: Radio },
    { to: '/complaints', label: 'Complaint Centre', group: 'Accountability', icon: MessageSquareWarning },
    { to: '/audit', label: 'Audit Centre', group: 'Accountability', icon: History },
  ],
  presenter: [
    { to: '/demo', label: 'Presenter Demo Lab', group: 'Core', icon: FlaskConical },
    { to: '/overview', label: 'Overview Snapshot', group: 'Core', icon: LayoutDashboard },
    { to: '/command', label: '3D Command Center', group: 'Airspace & 3D', icon: Radio },
    { to: '/audit', label: 'Audit Centre', group: 'Accountability', icon: History },
  ],
};

function Shell() {
  const s = useS();
  const backendMode = useBackendMode();
  const u = s.user!;
  const nav = NAV[u.role];
  const loc = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);

  const allowed =
    loc.pathname.startsWith('/track/') ||
    nav.some((n) => loc.pathname === n.to || loc.pathname.startsWith(`${n.to}/`));

  const groups = (['Core', 'Airspace & 3D', 'Accountability'] as const)
    .map((g) => ({ name: g, items: nav.filter((n) => n.group === g) }))
    .filter((g) => g.items.length > 0);

  const reviewCount = s.missions.filter((m) => m.status === 'REVIEW_REQUIRED').length;

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        <div className="flex items-center justify-between gap-2 pb-4">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-sky-400">
              <Compass className="h-5 w-5" />
            </div>
            <div>
              <p className="font-display text-sm font-bold tracking-tight text-slate-900">
                SKYRIGHTS 3.0
              </p>
              <span className="inline-block rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-tech text-[9px] font-bold uppercase tracking-wider text-amber-800">
                Simulation
              </span>
            </div>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav aria-label="Primary navigation" className="space-y-5">
          {groups.map((grp) => (
            <div key={grp.name}>
              <p className="mb-1.5 px-3 font-tech text-[10px] font-bold uppercase tracking-widest text-slate-400">
                {grp.name}
              </p>
              <div className="space-y-1">
                {grp.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      onClick={() => setMobileOpen(false)}
                      className={({ isActive }) =>
                        `flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition duration-150 ${
                          isActive
                            ? 'bg-slate-900 text-white shadow-xs'
                            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      <div className="mt-6 rounded-2xl border border-slate-200/80 bg-slate-50/80 p-3.5 text-xs">
        <p className="font-semibold text-slate-900">{u.name}</p>
        <p className="font-mono-data text-[11px] uppercase text-slate-500">
          Role: {u.role} · {u.id}
        </p>
        <Btn
          compact
          variant="outline"
          className="mt-3 w-full"
          onClick={() => {
            Promise.resolve(api.logout()).catch((e) =>
              pushToast('error', (e as Error).message || 'Sign out error')
            );
          }}
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out / Switch role
        </Btn>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh bg-[#fbfbfa] bg-[radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.09),_transparent_50%),radial-gradient(ellipse_at_bottom_left,_rgba(16,185,129,0.06),_transparent_45%)] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200/80 bg-white/85 backdrop-blur-md lg:block">
        <div className="sticky top-0 h-dvh overflow-y-auto">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex bg-slate-900/25 backdrop-blur-xs lg:hidden">
          <aside className="h-full w-72 border-r border-slate-200 bg-white shadow-2xl">
            {sidebarContent}
          </aside>
          <div className="flex-1" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 px-4 py-3 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation menu"
                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 lg:hidden"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-tech text-[11px] font-semibold uppercase tracking-wide ${
                    backendMode === 'live'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {backendMode === 'live'
                    ? 'FastAPI + SQLite · Live'
                    : 'Offline Fixture Fallback · Simulated'}
                </span>
                {reviewCount > 0 && (
                  <Link
                    to="/missions"
                    className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-tech text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                  >
                    {reviewCount} mission(s) require review
                  </Link>
                )}
              </div>
            </div>

            <Btn compact variant="outline" onClick={() => setCopilotOpen(true)}>
              <Bot className="h-4 w-4 text-sky-600" />
              AI Copilot
            </Btn>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
          <PanelErrorBoundary title="SkyRights Page">
            {loc.pathname === '/' ? (
              <Navigate to={nav[0].to} replace />
            ) : !allowed ? (
              <EmptyState
                icon={<ShieldAlert className="h-6 w-6 text-rose-600" />}
                title="403 · Role Not Permitted"
                description={`The ${u.role} account cannot access ${loc.pathname}. Use Sign out in the sidebar to switch roles.`}
                action={
                  <Link to={nav[0].to}>
                    <Btn>Go to {nav[0].label}</Btn>
                  </Link>
                }
              />
            ) : (
              <Routes>
                <Route path="/overview" element={<P.Overview />} />
                <Route path="/community" element={<P.Community />} />
                <Route path="/fleet" element={<P.Fleet />} />
                <Route path="/missions" element={<P.Missions />} />
                <Route path="/missions/:id" element={<P.MissionDetail />} />
                <Route path="/airspace" element={<P.Airspace />} />
                <Route path="/command" element={<P.Command />} />
                <Route path="/complaints" element={<P.Complaints />} />
                <Route path="/audit" element={<P.Audit />} />
                <Route path="/demo" element={<P.Demo />} />
                <Route path="/track/:pairingId" element={<P.Tracker />} />
                <Route
                  path="*"
                  element={
                    <EmptyState
                      icon={<Compass className="h-6 w-6 text-slate-500" />}
                      title="404 · Page Not Found"
                      description="The requested SkyRights route does not exist."
                      action={
                        <Link to={nav[0].to}>
                          <Btn>Return to {nav[0].label}</Btn>
                        </Link>
                      }
                    />
                  }
                />
              </Routes>
            )}
          </PanelErrorBoundary>
        </main>
      </div>

      <CopilotDrawer open={copilotOpen} onClose={() => setCopilotOpen(false)} />
    </div>
  );
}

export default function App() {
  const s = useS();

  useEffect(() => {
    void initBackendBridge();
    const t = setInterval(() => api.tick(), 1000);
    return () => clearInterval(t);
  }, []);

  return (
    <HashRouter>
      <ToastHost />
      <Routes>
        <Route path="/track/:pairingId" element={<P.Tracker />} />
        <Route path="*" element={s.user ? <Shell /> : <P.LandingPage />} />
      </Routes>
    </HashRouter>
  );
}
