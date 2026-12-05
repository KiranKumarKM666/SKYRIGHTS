import {
  Component,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import { BITM_BUILDINGS } from './bitmCampus';
import { PATHS, toLatLon } from './routing';
import type { Neighborhood, PathId, Point2D, Zone } from './types';

// --- Toast notification system ---
export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

type ToastListener = (items: ToastItem[]) => void;
let toasts: ToastItem[] = [];
let toastSeq = 0;
const toastListeners = new Set<ToastListener>();

export function pushToast(kind: ToastItem['kind'], message: string): void {
  const id = ++toastSeq;
  toasts = [{ id, kind, message }, ...toasts].slice(0, 4);
  toastListeners.forEach((l) => l(toasts));
  setTimeout(() => dismissToast(id), 3600);
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  toastListeners.forEach((l) => l(toasts));
}

export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>(toasts);
  useEffect(() => {
    toastListeners.add(setItems);
    return () => {
      toastListeners.delete(setItems);
    };
  }, []);
  if (!items.length) return null;
  return (
    <div
      className="pointer-events-none fixed right-4 top-16 z-50 flex w-full max-w-sm flex-col gap-2"
      aria-live="polite"
    >
      {items.map((t) => {
        const tone =
          t.kind === 'success'
            ? 'border-emerald-200 bg-white/95 text-emerald-900'
            : t.kind === 'error'
              ? 'border-rose-200 bg-white/95 text-rose-900'
              : 'border-sky-200 bg-white/95 text-slate-900';
        const Icon =
          t.kind === 'success'
            ? CheckCircle2
            : t.kind === 'error'
              ? AlertTriangle
              : Info;
        return (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-lg backdrop-blur-md transition duration-200 ease-out sr-enter ${tone}`}
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="flex-1 text-xs font-medium leading-relaxed">{t.message}</p>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="Dismiss notification"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// --- Scroll-triggered reveal hook (IntersectionObserver) ---
export function useRevealRef() {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      el.classList.add('is-visible');
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            obs.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  return ref;
}

// --- ErrorBoundary so 3D/Cesium/Media failures never break core workflow ---
interface EBProps {
  title: string;
  fallback?: ReactNode;
  children: ReactNode;
}
interface EBState {
  hasError: boolean;
  message: string;
}

export class PanelErrorBoundary extends Component<EBProps, EBState> {
  state: EBState = { hasError: false, message: '' };

  static getDerivedStateFromError(err: Error): EBState {
    return { hasError: true, message: err.message || 'Component unavailable' };
  }

  componentDidCatch(_err: Error, _info: ErrorInfo): void {
    // Handled gracefully in UI
  }

  render() {
    if (this.state.hasError) {
      return (
        this.props.fallback ?? (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-sm text-amber-900">
            <p className="font-semibold">{this.props.title} unavailable</p>
            <p className="mt-1 text-xs text-amber-800">{this.state.message}</p>
          </div>
        )
      );
    }
    return this.props.children;
  }
}

// --- Semantic Status Pill (always color + icon + text label) ---
export const kind = (st: string): 'PASS' | 'BLOCKED' | 'REVIEW' | 'UNKNOWN' =>
  (
    {
      REVIEW_REQUIRED: 'REVIEW',
      DEFERRED: 'REVIEW',
      STALE: 'REVIEW',
      ADVISORY: 'REVIEW',
      UNDER_REVIEW: 'REVIEW',
      MODERATE_PROXY: 'REVIEW',
      CANCELLED: 'BLOCKED',
      BLOCKED: 'BLOCKED',
      HIGH_PROXY: 'BLOCKED',
      DISMISSED: 'BLOCKED',
      SUBMITTED: 'UNKNOWN',
      UNKNOWN: 'UNKNOWN',
      UNAVAILABLE: 'UNKNOWN',
      SIMULATED: 'REVIEW',
      MOBILE_GPS: 'PASS',
    } as Record<string, 'PASS' | 'BLOCKED' | 'REVIEW' | 'UNKNOWN'>
  )[st] ?? 'PASS';

const CHIP_STYLE: Record<'PASS' | 'BLOCKED' | 'REVIEW' | 'UNKNOWN', string> = {
  PASS: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  BLOCKED: 'bg-rose-50 text-rose-700 border-rose-200',
  REVIEW: 'bg-amber-50 text-amber-700 border-amber-200',
  UNKNOWN: 'bg-slate-100 text-slate-600 border-slate-200',
};

export function Chip({ v }: { v: string }) {
  const k = kind(v);
  const Icon =
    k === 'PASS'
      ? CheckCircle2
      : k === 'BLOCKED'
        ? XCircle
        : k === 'REVIEW'
          ? Clock
          : HelpCircle;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-tech text-[11px] font-semibold uppercase tracking-wide ${CHIP_STYLE[k]}`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{v.replaceAll('_', ' ')}</span>
    </span>
  );
}

// --- Layered Luxury Card ---
export function Card({
  t,
  subtitle,
  action,
  className = '',
  children,
}: {
  t?: string;
  subtitle?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`rounded-2xl border border-slate-200/80 bg-white/90 p-5 shadow-[0_4px_24px_-4px_rgba(15,23,42,0.05)] backdrop-blur-md transition duration-200 ease-out hover:shadow-[0_8px_30px_-4px_rgba(15,23,42,0.08)] ${className}`}
    >
      {(t || action) && (
        <header className="mb-3.5 flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div>
            {t && (
              <h2 className="font-tech text-sm font-bold uppercase tracking-wider text-slate-900">
                {t}
              </h2>
            )}
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

// --- Tactile oil-ui Button (>= 44px touch target on default) ---
type BtnVariant = 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost';

const BTN_VARIANTS: Record<BtnVariant, string> = {
  primary:
    'bg-slate-900 text-white hover:bg-slate-800 shadow-sm border border-slate-900',
  secondary:
    'bg-sky-600 text-white hover:bg-sky-700 shadow-sm border border-sky-600',
  outline:
    'bg-white text-slate-800 border border-slate-200 hover:border-slate-300 hover:bg-slate-50 shadow-xs',
  danger:
    'bg-rose-600 text-white hover:bg-rose-700 shadow-sm border border-rose-600',
  ghost:
    'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-transparent',
};

export function Btn({
  variant = 'primary',
  compact = false,
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant;
  compact?: boolean;
}) {
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-xl font-medium transition duration-150 ease-out active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 disabled:pointer-events-none disabled:opacity-45 ${
        compact ? 'min-h-9 px-3 py-1.5 text-xs' : 'min-h-11 px-4 py-2 text-sm'
      } ${BTN_VARIANTS[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export const inp =
  'min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition duration-150 ease-out focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20';

export function guard(
  setErr: (s: string) => void,
  fn: () => unknown,
  successMsg?: string
): void {
  try {
    const out = fn();
    if (out && typeof (out as Promise<unknown>).then === 'function') {
      (out as Promise<unknown>)
        .then(() => {
          setErr('');
          if (successMsg) pushToast('success', successMsg);
        })
        .catch((e) => {
          const msg = (e as Error).message || 'Action failed';
          setErr(msg);
          pushToast('error', msg);
        });
      return;
    }
    setErr('');
    if (successMsg) pushToast('success', successMsg);
  } catch (e) {
    const msg = (e as Error).message || 'Action failed';
    setErr(msg);
    pushToast('error', msg);
  }
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-6 py-10 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white text-slate-500 shadow-xs ring-1 ring-slate-200">
        {icon}
      </div>
      <p className="text-sm font-semibold text-slate-900">{title}</p>
      <p className="mt-1 max-w-sm text-xs text-slate-500">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// --- Luxury Light 2D Schematic Tactical Airspace Map ---
export type SchematicMark = {
  id: string;
  p: Point2D | null;
  last?: Point2D | null;
  stale?: boolean;
  source?: string;
  selected?: boolean;
};

export function Schematic({
  zone,
  zones,
  neighborhoods,
  paths = ['A', 'B', 'C'],
  activePath,
  marks = [],
  onSelectDrone,
}: {
  zone?: boolean;
  zones?: Zone[];
  neighborhoods?: Neighborhood[];
  paths?: PathId[];
  activePath?: PathId;
  marks?: SchematicMark[];
  onSelectDrone?: (id: string) => void;
}) {
  const effectiveZones: Zone[] =
    zones && zones.length > 0
      ? zones
      : [
          {
            id: 'Z-1',
            name: 'Demo exclusion',
            type: 'TEMP_MEDICAL_CORRIDOR',
            active: Boolean(zone),
            rect: [38, 8, 62, 42],
            maxAltitudeM: 120,
            source: 'SYNTHETIC DEMO',
            updatedAt: '',
            validUntil: '',
            revision: 1,
            isDemo: true,
          },
        ];

  const pathColors: Record<PathId, string> = {
    A: '#0284c7',
    B: '#059669',
    C: '#6366f1',
  };

  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-gradient-to-br from-slate-50 via-white to-sky-50/60">
      <svg
        viewBox="0 0 100 100"
        className="h-auto w-full select-none"
        role="img"
        aria-label="Simulated airspace schematic map"
      >
        <defs>
          <pattern id="sr-grid" width="10" height="10" patternUnits="userSpaceOnUse">
            <path
              d="M 10 0 L 0 0 0 10"
              fill="none"
              stroke="#e2e8f0"
              strokeWidth="0.3"
            />
          </pattern>
        </defs>
        <rect width="100" height="100" fill="url(#sr-grid)" />

        {/* BITM Ballari campus building footprints */}
        {BITM_BUILDINGS.map((b) => {
          const sx = 50 + (b.x - b.w / 2) / 0.68;
          const sy = 50 + (b.z - b.d / 2) / 0.56;
          const sw = b.w / 0.68;
          const sh = b.d / 0.56;
          return (
            <g key={b.id}>
              <rect
                x={sx}
                y={sy}
                width={sw}
                height={sh}
                rx="0.8"
                fill={b.wallColor}
                fillOpacity={b.category === 'ground' || b.category === 'lawn' ? 0.35 : 0.72}
                stroke={b.isObstacle ? '#475569' : '#94a3b8'}
                strokeWidth="0.3"
              />
              {sw > 8 && (
                <text
                  x={sx + 1}
                  y={sy + sh / 2 + 0.8}
                  fontSize="1.8"
                  fontWeight="600"
                  fill="#0f172a"
                >
                  {b.id.replace('_', ' ')}
                </text>
              )}
            </g>
          );
        })}

        {/* Residential sensitivity polygons */}
        {(neighborhoods ?? []).map((nb) => {
          const [x1, y1, x2, y2] = nb.rect;
          const fill =
            nb.noiseSensitivity === 'HIGH'
              ? 'rgba(245, 158, 11, 0.08)'
              : 'rgba(14, 165, 233, 0.06)';
          const stroke = nb.noiseSensitivity === 'HIGH' ? '#f59e0b' : '#38bdf8';
          return (
            <g key={nb.id}>
              <rect
                x={x1}
                y={y1}
                width={x2 - x1}
                height={y2 - y1}
                rx="1.5"
                fill={fill}
                stroke={stroke}
                strokeOpacity="0.45"
                strokeWidth="0.4"
                strokeDasharray="1.2 1.2"
              />
              <text
                x={x1 + 1.5}
                y={y2 - 2}
                fontSize="2.4"
                fill="#64748b"
                fontFamily="Space Grotesk, sans-serif"
              >
                {nb.name} ({nb.noiseSensitivity} sensitivity)
              </text>
            </g>
          );
        })}

        {/* GeoFence zones */}
        {effectiveZones.map((z) => {
          const [x1, y1, x2, y2] = z.rect;
          return (
            <g key={z.id}>
              <rect
                x={x1}
                y={y1}
                width={x2 - x1}
                height={y2 - y1}
                rx="1.2"
                fill={z.active ? 'rgba(225, 29, 72, 0.14)' : 'rgba(148, 163, 184, 0.08)'}
                stroke={z.active ? '#e11d48' : '#94a3b8'}
                strokeDasharray="1.5 1"
                strokeWidth={z.active ? '0.6' : '0.4'}
              />
              <text
                x={x1 + 1.2}
                y={y1 + 3.6}
                fontSize="2.5"
                fontWeight="600"
                fill={z.active ? '#be123c' : '#64748b'}
              >
                {z.id} {z.active ? 'ACTIVE' : 'INACTIVE'}
              </text>
            </g>
          );
        })}

        {/* Simulated route corridors */}
        {paths.map((id) => {
          const isMain = !activePath || activePath === id;
          return (
            <g key={id}>
              <polyline
                points={PATHS[id].map((p) => p.join(',')).join(' ')}
                fill="none"
                stroke={pathColors[id]}
                strokeWidth={isMain ? '0.95' : '0.45'}
                strokeOpacity={isMain ? 0.9 : 0.35}
                strokeDasharray={id === 'A' ? undefined : '1.8 1.2'}
              />
              {PATHS[id].map((pt, idx) => (
                <circle
                  key={`${id}-${idx}`}
                  cx={pt[0]}
                  cy={pt[1]}
                  r="0.85"
                  fill={pathColors[id]}
                  opacity={isMain ? 0.85 : 0.35}
                />
              ))}
            </g>
          );
        })}

        {/* Drone & Mobile GPS markers */}
        {marks.map((m) => {
          const q = m.p ?? m.last;
          if (!q) return null;
          const { lat, lon } = toLatLon(q);
          const color = m.stale
            ? '#64748b'
            : m.source === 'MOBILE_GPS'
              ? '#059669'
              : '#0284c7';
          return (
            <g
              key={m.id}
              onClick={() => onSelectDrone?.(m.id)}
              className={onSelectDrone ? 'cursor-pointer' : undefined}
            >
              {m.selected && (
                <circle
                  cx={q[0]}
                  cy={q[1]}
                  r="3.8"
                  fill="none"
                  stroke={color}
                  strokeWidth="0.5"
                  strokeOpacity="0.6"
                />
              )}
              <circle cx={q[0]} cy={q[1]} r="2.1" fill={color} stroke="#ffffff" strokeWidth="0.6" />
              <text
                x={Math.min(72, q[0] + 3)}
                y={Math.max(5, q[1] - 0.5)}
                fontSize="2.7"
                fontWeight="700"
                fill="#0f172a"
              >
                {m.id} {m.stale ? '· STALE' : m.source === 'MOBILE_GPS' ? '· GPS' : ''}
              </text>
              <text
                x={Math.min(72, q[0] + 3)}
                y={Math.max(8, q[1] + 2.4)}
                fontSize="2.1"
                fill="#64748b"
              >
                {lat.toFixed(3)}, {lon.toFixed(3)}
              </text>
            </g>
          );
        })}

        <text x="2.5" y="97.5" fontSize="2.3" fill="#64748b">
          SYNTHETIC 2D SCHEMATIC · Path A sky, B emerald, C indigo · Not official aviation clearance
        </text>
      </svg>
    </div>
  );
}
