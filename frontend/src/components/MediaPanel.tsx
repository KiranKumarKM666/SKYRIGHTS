import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Film, RefreshCw, ShieldAlert } from 'lucide-react';
import { Btn, Chip } from '../ui';

interface MediaPanelProps {
  droneId: string;
  missionId?: string;
  canViewMedia: boolean;
}

export function MediaPanel({ droneId, missionId, canViewMedia }: MediaPanelProps) {
  const [mode, setMode] = useState<'RECORDED' | 'LIVE_CAMERA' | 'UNAVAILABLE'>('RECORDED');
  const [camError, setCamError] = useState<string>('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Stop webcam tracks cleanly when switching away or unmounting
  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => () => stopStream(), []);

  // Deterministic recorded aerial survey sample animation (labelled RECORDED SAMPLE)
  useEffect(() => {
    if (mode !== 'RECORDED' || !canViewMedia) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let frame = 0;
    let raf = 0;
    const draw = () => {
      frame += 1;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(0, 0, w, h);

      // Moving simulated ground blocks
      const shift = (frame * 0.6) % 48;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      for (let x = -48; x < w + 48; x += 48) {
        for (let y = -48; y < h + 48; y += 48) {
          ctx.fillStyle = ((x + y) / 48) % 2 === 0 ? '#f8fafc' : '#f1f5f9';
          ctx.fillRect(x, y + shift, 44, 44);
          ctx.strokeRect(x, y + shift, 44, 44);
        }
      }

      // Horizon & reticle
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 22, 0, Math.PI * 2);
      ctx.moveTo(w / 2 - 32, h / 2);
      ctx.lineTo(w / 2 - 12, h / 2);
      ctx.moveTo(w / 2 + 12, h / 2);
      ctx.lineTo(w / 2 + 32, h / 2);
      ctx.stroke();

      // Overlay timestamp & mission attribution
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(10, 10, 215, 36);
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 11px monospace';
      ctx.fillText(`SAMPLE FOOTAGE · ${droneId}`, 18, 25);
      ctx.fillStyle = '#475569';
      ctx.font = '500 10px monospace';
      ctx.fillText(
        `MISSION: ${missionId ?? 'UNASSIGNED'} · FRAME ${String(frame).padStart(4, '0')}`,
        18,
        39
      );

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [mode, droneId, missionId, canViewMedia]);

  const requestCamera = async () => {
    setCamError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamError('Browser camera API is unavailable in this environment.');
      setMode('UNAVAILABLE');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      streamRef.current = stream;
      setMode('LIVE_CAMERA');
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      }, 50);
    } catch {
      setCamError('Camera permission denied or no camera detected. Map remains active.');
      setMode('UNAVAILABLE');
    }
  };

  if (!canViewMedia) {
    return (
      <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-4 text-center">
        <ShieldAlert className="mb-2 h-6 w-6 text-slate-500" />
        <p className="text-xs font-semibold text-slate-800">Camera Feed Restricted (RBAC)</p>
        <p className="mt-1 text-[11px] text-slate-500">
          Resident roles cannot access raw operator camera streams for privacy protection.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Chip v={mode === 'LIVE_CAMERA' ? 'PASS' : mode === 'RECORDED' ? 'SIMULATED' : 'UNAVAILABLE'} />
          <span className="text-xs font-medium text-slate-600">
            {mode === 'RECORDED'
              ? 'Recorded Sample Feed (not live airborne stream)'
              : mode === 'LIVE_CAMERA'
                ? 'Authorized Local Device Camera'
                : 'Media Stream Unavailable'}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Btn
            compact
            variant={mode === 'RECORDED' ? 'secondary' : 'outline'}
            onClick={() => {
              stopStream();
              setCamError('');
              setMode('RECORDED');
            }}
          >
            <Film className="h-3.5 w-3.5" />
            Sample feed
          </Btn>
          <Btn
            compact
            variant={mode === 'LIVE_CAMERA' ? 'secondary' : 'outline'}
            onClick={requestCamera}
          >
            <Camera className="h-3.5 w-3.5" />
            Enable camera
          </Btn>
          <Btn
            compact
            variant={mode === 'UNAVAILABLE' ? 'danger' : 'outline'}
            onClick={() => {
              stopStream();
              setMode('UNAVAILABLE');
            }}
          >
            <CameraOff className="h-3.5 w-3.5" />
            Simulate failure
          </Btn>
        </div>
      </div>

      {mode === 'RECORDED' && (
        <canvas
          ref={canvasRef}
          width={480}
          height={220}
          className="h-44 w-full rounded-xl border border-slate-200 bg-slate-100 object-cover"
          aria-label="Recorded sample drone camera feed"
        />
      )}

      {mode === 'LIVE_CAMERA' && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="h-44 w-full rounded-xl border border-emerald-200 bg-slate-100 object-cover"
        />
      )}

      {mode === 'UNAVAILABLE' && (
        <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-amber-200 bg-amber-50/60 p-4 text-center">
          <CameraOff className="mb-1.5 h-6 w-6 text-amber-700" />
          <p className="text-xs font-semibold text-amber-900">Video Feed Unavailable</p>
          <p className="mt-1 max-w-xs text-[11px] text-amber-800">
            {camError || 'Stream disconnected. Map, telemetry, and policy checks operate independently.'}
          </p>
          <Btn
            compact
            variant="outline"
            className="mt-2.5"
            onClick={() => {
              setCamError('');
              setMode('RECORDED');
            }}
          >
            <RefreshCw className="h-3 w-3" />
            Restore sample feed
          </Btn>
        </div>
      )}
    </div>
  );
}
