import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { AlertTriangle, Globe } from 'lucide-react';
import { BITM_BUILDINGS, BITM_CENTER, worldToLatLon } from '../bitmCampus';
import { PATHS, toLatLon } from '../routing';
import type { Drone, PathId, TelemetryHealth, TelemetryPoint, Zone } from '../types';
import { Chip } from '../ui';

interface CesiumGlobeProps {
  zones: Zone[];
  drones: Drone[];
  tele: Record<string, TelemetryPoint>;
  healthOf: (id: string) => TelemetryHealth;
  selectedDroneId: string;
}

export function CesiumGlobe({
  zones,
  drones,
  tele,
  healthOf,
  selectedDroneId,
}: CesiumGlobeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const [cesiumErr, setCesiumErr] = useState<string>('');
  const [usingToken, setUsingToken] = useState<boolean>(false);

  const healthRef = useRef(healthOf);
  healthRef.current = healthOf;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const token = (import.meta.env.VITE_CESIUM_ION_TOKEN as string | undefined)?.trim();
    if (token) {
      Cesium.Ion.defaultAccessToken = token;
      setUsingToken(true);
    }

    let viewer: Cesium.Viewer;
    try {
      const imageryProvider = new Cesium.GridImageryProvider({
        color: Cesium.Color.fromCssColorString('#94a3b8'),
        backgroundColor: Cesium.Color.fromCssColorString('#e2e8f0'),
        glowWidth: 0,
        cells: 8,
      });

      viewer = new Cesium.Viewer(el, {
        animation: false,
        timeline: false,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: true,
        sceneModePicker: true,
        navigationHelpButton: false,
        fullscreenButton: false,
        infoBox: false,
        selectionIndicator: false,
        baseLayer: new Cesium.ImageryLayer(imageryProvider),
        skyBox: false,
        skyAtmosphere: new Cesium.SkyAtmosphere(),
      });

      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString('#eef6fb');
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#e2e8f0');

      // Add static BITM Ballari campus 3D buildings synchronously via BoxGraphics
      BITM_BUILDINGS.forEach((b) => {
        const center = worldToLatLon(b.x, b.z);
        const hMeters = Math.max(0.6, b.h * 4);
        viewer.entities.add({
          id: `bldg-${b.id}`,
          name: b.name,
          position: Cesium.Cartesian3.fromDegrees(center.lon, center.lat, hMeters / 2),
          box: {
            dimensions: new Cesium.Cartesian3(b.w * 4, b.d * 4, hMeters),
            material: Cesium.Color.fromCssColorString(b.wallColor).withAlpha(
              b.category === 'ground' || b.category === 'lawn' ? 0.72 : 0.95
            ),
            outline: true,
            outlineColor: Cesium.Color.fromCssColorString('#334155').withAlpha(0.75),
          },
        });
      });

      // BITM Campus Geofence Enclosure Perimeter
      const sw = worldToLatLon(-34, 26);
      const ne = worldToLatLon(34, -28);
      viewer.entities.add({
        id: 'campus-enclosure',
        name: 'BITM Campus Enclosure Boundary',
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArrayHeights([
            sw.lon,
            sw.lat,
            4,
            ne.lon,
            sw.lat,
            4,
            ne.lon,
            ne.lat,
            4,
            sw.lon,
            ne.lat,
            4,
            sw.lon,
            sw.lat,
            4,
          ]),
          width: 3,
          material: Cesium.Color.fromCssColorString('#0284c7').withAlpha(0.85),
        },
      });

      // Flight corridors
      const pathColors: Record<PathId, string> = { A: '#0284c7', B: '#059669', C: '#6366f1' };
      (['A', 'B', 'C'] as PathId[]).forEach((pid) => {
        const coords = PATHS[pid].flatMap((pt) => {
          const { lat, lon } = toLatLon(pt);
          return [lon, lat, 28];
        });
        viewer.entities.add({
          id: `corridor-${pid}`,
          name: `Corridor ${pid}`,
          polyline: {
            positions: Cesium.Cartesian3.fromDegreesArrayHeights(coords),
            width: 3.5,
            material: Cesium.Color.fromCssColorString(pathColors[pid]).withAlpha(0.92),
          },
        });
      });

      viewer.camera.lookAt(
        Cesium.Cartesian3.fromDegrees(BITM_CENTER.lon, BITM_CENTER.lat, 8),
        new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-40), 320)
      );
      viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      viewerRef.current = viewer;
    } catch (err) {
      setCesiumErr((err as Error).message || 'Cesium WebGL failed to initialize');
      return;
    }

    return () => {
      viewerRef.current = null;
      if (!viewer.isDestroyed()) {
        viewer.destroy();
      }
    };
  }, []);

  // Update GeoFence zones in place without clearing static BITM buildings
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    zones.forEach((z) => {
      const id = `zone-${z.id}`;
      const existing = viewer.entities.getById(id);
      if (existing) viewer.entities.remove(existing);
      if (!z.active) return;
      const p1 = toLatLon([z.rect[0], z.rect[1]]);
      const p2 = toLatLon([z.rect[2], z.rect[3]]);
      const cx = (p1.lon + p2.lon) / 2;
      const cy = (p1.lat + p2.lat) / 2;
      viewer.entities.add({
        id,
        name: z.name,
        position: Cesium.Cartesian3.fromDegrees(cx, cy, 24),
        box: {
          dimensions: new Cesium.Cartesian3(80, 75, 48),
          material: Cesium.Color.fromCssColorString('#e11d48').withAlpha(0.28),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString('#be123c'),
        },
      });
    });
  }, [zones]);

  // Update drone positions in place without clearing campus geometry
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    drones.forEach((dr) => {
      const id = `drone-${dr.id}`;
      const tp = tele[dr.id];
      const pt = tp ? { lat: tp.lat, lon: tp.lon } : toLatLon([18, 84]);
      const st = healthRef.current(dr.id);
      const col =
        st === 'STALE'
          ? '#64748b'
          : tp?.source === 'MOBILE_GPS'
            ? '#059669'
            : dr.id === selectedDroneId
              ? '#0284c7'
              : '#38bdf8';

      const existing = viewer.entities.getById(id);
      const pos = Cesium.Cartesian3.fromDegrees(pt.lon, pt.lat, 32);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(pos);
        if (existing.point) {
          existing.point.pixelSize = new Cesium.ConstantProperty(
            dr.id === selectedDroneId ? 14 : 10
          );
          existing.point.color = new Cesium.ConstantProperty(
            Cesium.Color.fromCssColorString(col)
          );
        }
        if (existing.label) {
          existing.label.text = new Cesium.ConstantProperty(`${dr.id} (${st})`);
        }
      } else {
        viewer.entities.add({
          id,
          name: dr.id,
          position: pos,
          point: {
            pixelSize: dr.id === selectedDroneId ? 14 : 10,
            color: Cesium.Color.fromCssColorString(col),
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
          },
          label: {
            text: `${dr.id} (${st})`,
            font: '600 12px Inter, sans-serif',
            fillColor: Cesium.Color.fromCssColorString('#0f172a'),
            showBackground: true,
            backgroundColor: Cesium.Color.WHITE.withAlpha(0.92),
            pixelOffset: new Cesium.Cartesian2(0, -18),
          },
        });
      }
    });
  }, [drones, tele, selectedDroneId]);

  if (cesiumErr) {
    return (
      <div className="flex h-80 flex-col items-center justify-center rounded-xl border border-amber-200 bg-amber-50/70 p-6 text-center">
        <AlertTriangle className="mb-2 h-7 w-7 text-amber-700" />
        <p className="text-sm font-semibold text-amber-900">Cesium 3D Globe Fallback Active</p>
        <p className="mt-1 max-w-md text-xs text-amber-800">{cesiumErr}</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Chip v="SIMULATED" />
          <span className="flex items-center gap-1 text-xs text-slate-600">
            <Globe className="h-3.5 w-3.5 text-sky-600" />
            CesiumJS BITM Ballari ({BITM_CENTER.lat}°N, {BITM_CENTER.lon}°E) ·{' '}
            {usingToken
              ? 'Cesium ion token active'
              : 'Offline grid globe + extruded BITM structures'}
          </span>
        </div>
      </div>
      <div
        ref={containerRef}
        className="h-80 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100 sm:h-96"
        aria-label="CesiumJS BITM Ballari 3D Geospatial Globe"
      />
    </div>
  );
}
