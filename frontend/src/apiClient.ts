import type { AppState } from './types';

export type BackendMode = 'checking' | 'live' | 'offline';

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').trim().replace(/\/$/, '');

export class HttpApiError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  opts: {
    method?: string;
    body?: unknown;
    token?: string | null;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000);
  try {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

    const res = await fetch(`${API_BASE}${path}`, {
      method: opts.method ?? 'GET',
      credentials: 'include',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const msg =
        (parsed && typeof parsed === 'object' && 'message' in parsed && typeof (parsed as { message: unknown }).message === 'string'
          ? (parsed as { message: string }).message
          : null) || `Request failed (${res.status})`;
      throw new HttpApiError(res.status, msg);
    }

    return parsed as T;
  } finally {
    clearTimeout(timer);
  }
}

export function buildWsUrl(token?: string | null): string {
  if (API_BASE) {
    const wsBase = API_BASE.replace(/^http/i, 'ws');
    return `${wsBase}/ws/telemetry${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/telemetry`;
}

export interface WsTelemetryBatch {
  type: 'telemetry_batch';
  now: number;
  updates: Array<{
    drone_id: string;
    mission_id: string;
    sequence: number;
    latitude: number;
    longitude: number;
    altitude_m: number;
    altitude_datum: 'AGL_SIMULATED';
    observed_at: string;
  }>;
}

export interface WsSnapshotMsg {
  type: 'snapshot';
  state: AppState;
}
