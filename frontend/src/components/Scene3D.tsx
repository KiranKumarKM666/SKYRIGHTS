import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  Box,
  Camera,
  Download,
  Eye,
  Film,
  Layers,
  LocateFixed,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  Video,
} from 'lucide-react';
import {
  BITM_BUILDINGS,
  BITM_CENTER,
  CAMERA_TOUR_STOPS,
  CAMPUS_BOUNDS,
  gridToWorld,
  trainDroneAvoidance3D,
} from '../bitmCampus';
import { PATHS } from '../routing';
import type { Drone, Neighborhood, PathId, TelemetryHealth, TelemetryPoint, Zone } from '../types';
import { Btn, Chip } from '../ui';

interface Scene3DProps {
  mode: 'digital-twin' | 'reconstruction';
  zones: Zone[];
  neighborhoods: Neighborhood[];
  drones: Drone[];
  tele: Record<string, TelemetryPoint>;
  healthOf: (id: string) => TelemetryHealth;
  selectedDroneId: string;
  activePath?: PathId;
}

type CameraMode = 'orbit' | 'auto-tour' | 'drone-fpv';

interface ArcRoute {
  pts: THREE.Vector3[];
  cumLen: number[];
  totalLen: number;
}

function buildArcRoute(waypoints: [number, number, number][]): ArcRoute {
  const pts = waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const cumLen: number[] = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += pts[i].distanceTo(pts[i - 1]);
    cumLen.push(total);
  }
  return { pts, cumLen, totalLen: total };
}

function sampleArcRoute(route: ArcRoute, tNorm: number): [THREE.Vector3, THREE.Vector3] {
  const { pts, cumLen, totalLen } = route;
  if (pts.length === 0) {
    return [new THREE.Vector3(-20, 6, 20), new THREE.Vector3(1, 0, -1).normalize()];
  }
  if (pts.length === 1 || totalLen < 1e-4) {
    return [pts[0].clone(), new THREE.Vector3(1, 0, -1).normalize()];
  }
  const clamped = Math.max(0, Math.min(1, tNorm));
  const targetDist = clamped * totalLen;
  let seg = pts.length - 2;
  for (let i = 0; i < pts.length - 1; i++) {
    if (targetDist <= cumLen[i + 1]) {
      seg = i;
      break;
    }
  }
  const segStart = cumLen[seg];
  const segLen = Math.max(1e-5, cumLen[seg + 1] - segStart);
  const localT = Math.max(0, Math.min(1, (targetDist - segStart) / segLen));
  const pos = pts[seg].clone().lerp(pts[seg + 1], localT);
  const dir = pts[seg + 1].clone().sub(pts[seg]);
  if (dir.lengthSq() > 1e-6) {
    dir.normalize();
  } else {
    dir.set(1, 0, -1).normalize();
  }
  return [pos, dir];
}

function findClosestProgress(route: ArcRoute, pos: THREE.Vector3): number {
  const { pts, cumLen, totalLen } = route;
  if (pts.length < 2 || totalLen < 1e-4) return 0;
  let bestDistSq = Infinity;
  let bestArc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const ab = b.clone().sub(a);
    const lenSq = ab.lengthSq();
    const u = lenSq > 1e-6 ? Math.max(0, Math.min(1, pos.clone().sub(a).dot(ab) / lenSq)) : 0;
    const proj = a.clone().addScaledVector(ab, u);
    const dSq = pos.distanceToSquared(proj);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestArc = cumLen[i] + (cumLen[i + 1] - cumLen[i]) * u;
    }
  }
  return Math.max(0, Math.min(0.96, bestArc / totalLen));
}

export function Scene3D({
  mode,
  zones,
  drones,
  tele,
  healthOf,
  selectedDroneId,
  activePath,
}: Scene3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const zonesRef = useRef(zones);
  zonesRef.current = zones;

  const [webglError, setWebglError] = useState('');
  const [camMode, setCamMode] = useState<CameraMode>('orbit');
  const [tourPlaying, setTourPlaying] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [dynamicObstacle, setDynamicObstacle] = useState(false);
  const [trainingActive, setTrainingActive] = useState(true);
  const [flightCompleted, setFlightCompleted] = useState(false);
  const [flightPct, setFlightPct] = useState(0);
  const [missionTarget, setMissionTarget] = useState<'SPORTS' | 'HOSTELS' | 'TOWERS'>('HOSTELS');
  const [activeStopIdx, setActiveStopIdx] = useState(0);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>('ADMIN_PG');

  // 3D Video Recording state
  const [recording, setRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string>('');
  const [recordSeconds, setRecordSeconds] = useState(0);

  // Primitive zone fingerprint prevents 1s store tick reference churn from resetting the 3D scene
  const zoneKey = zones
    .map((z) => `${z.id}:${z.active ? 1 : 0}:${z.revision}:${z.rect.join(',')}`)
    .join('|');

  const training = useMemo(
    () => trainDroneAvoidance3D(zonesRef.current, dynamicObstacle, missionTarget),
    [zoneKey, dynamicObstacle, missionTarget]
  );

  // Persistent imperative scene handles so route/obstacle/camera changes never tear down WebGL
  const routeGroupRef = useRef<THREE.Group | null>(null);
  const corridorLinesRef = useRef<Record<PathId, THREE.Line> | null>(null);
  const routeArcRef = useRef<ArcRoute>(buildArcRoute(training.waypoints));
  const trainProgressRef = useRef(0);
  const flightDoneRef = useRef(false);
  const lastReportedPctRef = useRef(0);
  const resetViewFnRef = useRef<(() => void) | null>(null);
  const prevTargetRef = useRef(missionTarget);
  const prevObstacleRef = useRef(dynamicObstacle);
  const activeDronePosRef = useRef<THREE.Vector3 | null>(null);

  const liveRef = useRef({
    drones,
    tele,
    healthOf,
    selectedDroneId,
    camMode,
    zones,
    wireframe,
    training,
    trainingActive,
    flightCompleted,
    dynamicObstacle,
    activeStopIdx,
    activePath,
  });
  liveRef.current = {
    drones,
    tele,
    healthOf,
    selectedDroneId,
    camMode,
    zones,
    wireframe,
    training,
    trainingActive,
    flightCompleted,
    dynamicObstacle,
    activeStopIdx,
    activePath,
  };

  useEffect(() => {
    return () => {
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    };
  }, [recordedUrl]);

  // Step once through BITM structures when Auto-Tour is playing, then hold steady (no infinite loop)
  useEffect(() => {
    if (camMode !== 'auto-tour' || !tourPlaying) return;
    const id = setInterval(() => {
      setActiveStopIdx((i) => {
        if (i + 1 >= CAMERA_TOUR_STOPS.length) {
          setTourPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, 3500);
    return () => clearInterval(id);
  }, [camMode, tourPlaying]);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [recording]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
      });
    } catch {
      setWebglError('WebGL is unavailable in this environment. Use the 2D Schematic view.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.replaceChildren(renderer.domElement);
    canvasRef.current = renderer.domElement;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#eef6fb');
    scene.fog = new THREE.Fog('#eef6fb', 65, 165);

    const camera = new THREE.PerspectiveCamera(
      46,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.5,
      300
    );

    const hemi = new THREE.HemisphereLight('#ffffff', '#cbd5e1', 1.2);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight('#fffbeb', 1.45);
    sun.position.set(35, 55, 32);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    scene.add(sun);

    // Terrain base (Ballari Deccan soil + campus pavement + Allipur Reservoir north horizon)
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 120),
      new THREE.MeshStandardMaterial({ color: '#ede4d3', roughness: 0.96 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // Campus asphalt / concrete footprint
    const campusSlab = new THREE.Mesh(
      new THREE.PlaneGeometry(68, 56),
      new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.88 })
    );
    campusSlab.rotation.x = -Math.PI / 2;
    campusSlab.position.set(0, 0.03, -1);
    campusSlab.receiveShadow = true;
    scene.add(campusSlab);

    // West entrance avenue road
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 56),
      new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.9 })
    );
    road.rotation.x = -Math.PI / 2;
    road.position.set(-22.5, 0.05, -1);
    scene.add(road);

    // Allipur Lake / Reservoir embankment north of BITM campus
    const lake = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 26),
      new THREE.MeshStandardMaterial({ color: '#7dd3fc', roughness: 0.35, metalness: 0.1 })
    );
    lake.rotation.x = -Math.PI / 2;
    lake.position.set(0, 0.04, -46);
    scene.add(lake);

    // Strict BITM Virtual Geofence Containment Cage
    const bw = CAMPUS_BOUNDS.maxX - CAMPUS_BOUNDS.minX;
    const bd = CAMPUS_BOUNDS.maxZ - CAMPUS_BOUNDS.minZ;
    const bh = CAMPUS_BOUNDS.maxY - CAMPUS_BOUNDS.minY;
    const cageEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(bw, bh, bd));
    const cage = new THREE.LineSegments(
      cageEdges,
      new THREE.LineBasicMaterial({ color: '#0284c7', transparent: true, opacity: 0.35 })
    );
    cage.position.set(
      (CAMPUS_BOUNDS.minX + CAMPUS_BOUNDS.maxX) / 2,
      (CAMPUS_BOUNDS.minY + CAMPUS_BOUNDS.maxY) / 2,
      (CAMPUS_BOUNDS.minZ + CAMPUS_BOUNDS.maxZ) / 2
    );
    scene.add(cage);

    const reconMaterials: THREE.MeshStandardMaterial[] = [];

    // Reconstruct every real BITM Ballari building from the 24 photos
    BITM_BUILDINGS.forEach((b) => {
      if (b.category === 'lawn') {
        const lawn = new THREE.Mesh(
          new THREE.CircleGeometry(b.w / 2, 32),
          new THREE.MeshStandardMaterial({ color: '#22c55e', roughness: 0.85 })
        );
        lawn.rotation.x = -Math.PI / 2;
        lawn.position.set(b.x, 0.08, b.z);
        scene.add(lawn);
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(2.1, 2.9, 32),
          new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.8 })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(b.x, 0.1, b.z);
        scene.add(ring);
        return;
      }

      if (b.category === 'ground') {
        const field = new THREE.Mesh(
          new THREE.PlaneGeometry(b.w, b.d),
          new THREE.MeshStandardMaterial({ color: '#d97706', roughness: 0.92 })
        );
        field.rotation.x = -Math.PI / 2;
        field.position.set(b.x, 0.07, b.z);
        scene.add(field);
        const lineBox = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.PlaneGeometry(b.w - 2, b.d - 2)),
          new THREE.LineBasicMaterial({ color: '#ffffff' })
        );
        lineBox.rotation.x = -Math.PI / 2;
        lineBox.position.set(b.x, 0.09, b.z);
        scene.add(lineBox);
        return;
      }

      if (b.id.startsWith('DOME_TOWER')) {
        const cylMat = new THREE.MeshStandardMaterial({
          color: '#0f172a',
          roughness: 0.25,
          metalness: 0.65,
          wireframe: liveRef.current.wireframe && mode === 'reconstruction',
        });
        reconMaterials.push(cylMat);
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, b.h - 1.1, 20), cylMat);
        tower.position.set(b.x, (b.h - 1.1) / 2, b.z);
        tower.castShadow = true;
        scene.add(tower);

        const dome = new THREE.Mesh(
          new THREE.SphereGeometry(1.22, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
          new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4 })
        );
        dome.position.set(b.x, b.h - 1.1, b.z);
        scene.add(dome);
        return;
      }

      if (b.id.startsWith('TELECOM_TOWER')) {
        const mat = new THREE.MeshStandardMaterial({
          color: '#dc2626',
          wireframe: true,
          roughness: 0.5,
        });
        const mast = new THREE.Mesh(new THREE.ConeGeometry(1.15, b.h, 4), mat);
        mast.position.set(b.x, b.h / 2, b.z);
        scene.add(mast);
        const beacon = new THREE.Mesh(
          new THREE.SphereGeometry(0.35, 10, 10),
          new THREE.MeshBasicMaterial({ color: '#ef4444' })
        );
        beacon.position.set(b.x, b.h + 0.3, b.z);
        scene.add(beacon);
        return;
      }

      if (b.id === 'BUS_BAY') {
        const busMat = new THREE.MeshStandardMaterial({ color: '#facc15', roughness: 0.45 });
        for (let i = 0; i < 6; i++) {
          const bus = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.85, 1.1), busMat);
          bus.position.set(b.x, 0.45, b.z - 5.5 + i * 2.1);
          bus.castShadow = true;
          scene.add(bus);
        }
        return;
      }

      // Standard extruded BITM building body
      const wallMat = new THREE.MeshStandardMaterial({
        color: b.wallColor,
        roughness: 0.65,
        wireframe: liveRef.current.wireframe && mode === 'reconstruction',
      });
      reconMaterials.push(wallMat);
      const body = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), wallMat);
      body.position.set(b.x, b.h / 2, b.z);
      body.castShadow = true;
      body.receiveShadow = true;
      scene.add(body);

      // Parapet / roof slab
      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(b.w + 0.3, 0.28, b.d + 0.3),
        new THREE.MeshStandardMaterial({ color: b.roofColor, roughness: 0.7 })
      );
      roof.position.set(b.x, b.h + 0.14, b.z);
      scene.add(roof);

      // Rooftop solar panel arrays (observed on Admin, South, Mid, North Wings & Gate Cabin)
      if (b.hasSolar) {
        const solarMat = new THREE.MeshStandardMaterial({
          color: '#1e3a8a',
          roughness: 0.25,
          metalness: 0.55,
        });
        const cols = Math.max(2, Math.floor(b.w / 3.2));
        for (let c = 0; c < cols; c++) {
          const panel = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.12, b.d * 0.55), solarMat);
          panel.position.set(
            b.x - b.w / 2 + 1.8 + c * 2.8,
            b.h + 0.45,
            b.z
          );
          panel.rotation.x = 0.22;
          scene.add(panel);
        }
      }
    });

    // Campus greenery trees around Central Lawn & Main Entrance
    const treePositions: [number, number][] = [
      [-18, 12],
      [-19, 4],
      [-12, 13],
      [-17, 1],
      [-20, 19],
      [-20, 24],
      [6, 15],
      [6, 7],
      [21, 3],
    ];
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#78350f' });
    const leafMat = new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.85 });
    treePositions.forEach(([tx, tz]) => {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.4, 8), trunkMat);
      trunk.position.set(tx, 0.7, tz);
      const crown = new THREE.Mesh(new THREE.SphereGeometry(1.15, 10, 10), leafMat);
      crown.position.set(tx, 2.0, tz);
      crown.castShadow = true;
      scene.add(trunk, crown);
    });

    // Dynamic Obstacle (Temporary Courtyard Construction Crane / Mast)
    const craneGroup = new THREE.Group();
    const craneMast = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 12.5, 1.4),
      new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.5 })
    );
    craneMast.position.set(0.5, 6.25, 7.0);
    const craneBoom = new THREE.Mesh(
      new THREE.BoxGeometry(9.0, 0.8, 0.8),
      new THREE.MeshStandardMaterial({ color: '#ea580c', roughness: 0.5 })
    );
    craneBoom.position.set(0.5, 12.0, 7.0);
    craneGroup.add(craneMast, craneBoom);
    scene.add(craneGroup);

    // 3D GeoFence zone volumes
    const zoneMeshes: Record<string, THREE.Mesh> = {};
    zones.forEach((z) => {
      const [wx1, wz1] = gridToWorld(z.rect[0], z.rect[1]);
      const [wx2, wz2] = gridToWorld(z.rect[2], z.rect[3]);
      const vol = new THREE.Mesh(
        new THREE.BoxGeometry(Math.abs(wx2 - wx1), 12, Math.abs(wz2 - wz1)),
        new THREE.MeshStandardMaterial({
          color: '#f43f5e',
          transparent: true,
          opacity: 0.22,
        })
      );
      vol.position.set((wx1 + wx2) / 2, 6, (wz1 + wz2) / 2);
      vol.visible = z.active;
      scene.add(vol);
      zoneMeshes[z.id] = vol;
    });

    // Schematic flight corridors A/B/C (updated in-place without rebuilding WebGL)
    const pathColors: Record<PathId, string> = { A: '#0284c7', B: '#059669', C: '#6366f1' };
    const corridorLines = {} as Record<PathId, THREE.Line>;
    (['A', 'B', 'C'] as PathId[]).forEach((pid) => {
      const pts = PATHS[pid].map(([px, py]) => {
        const [wx, wz] = gridToWorld(px, py);
        return new THREE.Vector3(wx, 7.2, wz);
      });
      const initPath = liveRef.current.activePath;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({
          color: pathColors[pid],
          transparent: true,
          opacity: !initPath || initPath === pid ? 0.5 : 0.18,
        })
      );
      scene.add(line);
      corridorLines[pid] = line;
    });
    corridorLinesRef.current = corridorLines;

    // Container group for trained 3D A* trajectory (swapped in-place when route updates)
    const routeGroup = new THREE.Group();
    scene.add(routeGroup);
    routeGroupRef.current = routeGroup;

    const rebuildRouteGroup = (wps: [number, number, number][]) => {
      while (routeGroup.children.length > 0) {
        const child = routeGroup.children.pop()!;
        const mesh = child as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
      if (wps.length < 2) return;
      const trainedPts = wps.map(([x, y, z]) => new THREE.Vector3(x, y, z));
      const trainedLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(trainedPts),
        new THREE.LineBasicMaterial({ color: '#10b981' })
      );
      routeGroup.add(trainedLine);
      wps.forEach((wp, idx) => {
        const isEndpoint = idx === 0 || idx === wps.length - 1;
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(isEndpoint ? 0.48 : 0.28, 12, 12),
          new THREE.MeshBasicMaterial({
            color: idx === 0 ? '#0284c7' : '#10b981',
          })
        );
        marker.position.set(wp[0], wp[1], wp[2]);
        routeGroup.add(marker);
      });
    };
    rebuildRouteGroup(liveRef.current.training.waypoints);
    routeArcRef.current = buildArcRoute(liveRef.current.training.waypoints);

    // Drone mesh factory (airframe yaws smoothly toward heading; only small rotors spin)
    const droneGroups: Record<string, THREE.Group> = {};
    const makeDrone = (colorHex: string) => {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.2, 0.36, 1.2),
        new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.3, metalness: 0.45 })
      );
      body.castShadow = true;
      grp.add(body);
      const armMat = new THREE.MeshStandardMaterial({ color: '#1e293b' });
      const arm1 = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.08, 0.14), armMat);
      arm1.rotation.y = Math.PI / 4;
      const arm2 = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.08, 0.14), armMat);
      arm2.rotation.y = -Math.PI / 4;
      grp.add(arm1, arm2);
      const rotors: THREE.Mesh[] = [];
      const rotorMat = new THREE.MeshBasicMaterial({
        color: '#0f172a',
        transparent: true,
        opacity: 0.5,
      });
      const rOff = 0.92;
      [
        [rOff, rOff],
        [-rOff, rOff],
        [rOff, -rOff],
        [-rOff, -rOff],
      ].forEach(([rx, rz]) => {
        const rotor = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.03, 0.1), rotorMat);
        rotor.position.set(rx, 0.1, rz);
        grp.add(rotor);
        rotors.push(rotor);
      });
      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 10, 10),
        new THREE.MeshBasicMaterial({ color: '#38bdf8' })
      );
      beacon.position.y = 0.35;
      grp.add(beacon);
      grp.userData.rotors = rotors;
      return grp;
    };

    const ensureDroneGroup = (id: string, idx: number) => {
      if (droneGroups[id]) return droneGroups[id];
      const g = makeDrone('#0284c7');
      const [startPos] = sampleArcRoute(routeArcRef.current, trainProgressRef.current);
      if (id === liveRef.current.selectedDroneId) {
        g.position.copy(startPos);
      } else {
        g.position.set(-22 + idx * 3.5, 4.5, 22);
      }
      scene.add(g);
      droneGroups[id] = g;
      return g;
    };
    liveRef.current.drones.forEach((dr, idx) => ensureDroneGroup(dr.id, idx));

    // Pointer orbit + wheel zoom (initialized directly at rest angle so camera never drifts or loops)
    const defaultLookAt = new THREE.Vector3(0, 2.5, 0);
    let theta = 0.78;
    let phi = 0.92;
    let radius = 58;
    const sphericalOffset = (th: number, ph: number, r: number, target: THREE.Vector3) =>
      new THREE.Vector3(
        target.x + r * Math.sin(ph) * Math.cos(th),
        target.y + r * Math.cos(ph),
        target.z + r * Math.sin(ph) * Math.sin(th)
      );
    const smoothLookAt = defaultLookAt.clone();
    const smoothCamPos = sphericalOffset(theta, phi, radius, smoothLookAt);
    const smoothHeading = new THREE.Vector3(1, 0, -1).normalize();
    camera.position.copy(smoothCamPos);
    camera.lookAt(smoothLookAt);

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    resetViewFnRef.current = () => {
      theta = 0.78;
      phi = 0.92;
      radius = 58;
      smoothLookAt.copy(defaultLookAt);
      smoothCamPos.copy(sphericalOffset(theta, phi, radius, smoothLookAt));
      setTourPlaying(false);
      setCamMode('orbit');
    };

    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      // Seamless handoff to stable user Orbit if dragging during Auto-Tour or FPV
      if (liveRef.current.camMode !== 'orbit') {
        const rel = smoothCamPos.clone().sub(defaultLookAt);
        const r = Math.max(18, Math.min(95, rel.length()));
        if (r > 0.1) {
          radius = r;
          phi = Math.max(0.24, Math.min(1.42, Math.acos(Math.max(-1, Math.min(1, rel.y / r)))));
          theta = Math.atan2(rel.z, rel.x);
        }
        smoothLookAt.copy(defaultLookAt);
        setTourPlaying(false);
        setCamMode('orbit');
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      theta -= (e.clientX - lastX) * 0.008;
      phi = Math.max(0.24, Math.min(1.42, phi - (e.clientY - lastY) * 0.006));
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = () => {
      dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      radius = Math.max(18, Math.min(95, radius + e.deltaY * 0.035));
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    const onResize = () => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    let rafId = 0;
    let prevNow = performance.now();

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const nowMs = performance.now();
      const dt = Math.min(0.25, Math.max(0.001, (nowMs - prevNow) / 1000));
      prevNow = nowMs;

      const live = liveRef.current;
      craneGroup.visible = live.dynamicObstacle;
      live.zones.forEach((z) => {
        if (zoneMeshes[z.id]) zoneMeshes[z.id].visible = z.active;
      });
      reconMaterials.forEach((m) => {
        m.wireframe = live.wireframe && mode === 'reconstruction';
      });

      const routeArc = routeArcRef.current;
      if (live.trainingActive && !flightDoneRef.current) {
        const cruiseUnitsPerSec = 10.5;
        const step = (cruiseUnitsPerSec * dt) / Math.max(1, routeArc.totalLen);
        const nextProgress = Math.min(1, trainProgressRef.current + step);
        trainProgressRef.current = nextProgress;

        const pct = Math.round(nextProgress * 100);
        if (nextProgress >= 1) {
          flightDoneRef.current = true;
          lastReportedPctRef.current = 100;
          setFlightPct(100);
          setFlightCompleted(true);
          setTrainingActive(false);
        } else if (Math.abs(pct - lastReportedPctRef.current) >= 2) {
          lastReportedPctRef.current = pct;
          setFlightPct(pct);
        }
      }

      const [trainedPos, trainedDir] = sampleArcRoute(routeArc, trainProgressRef.current);
      smoothHeading.lerp(trainedDir, Math.min(1, dt * 8)).normalize();

      live.drones.forEach((dr, idx) => {
        const grp = ensureDroneGroup(dr.id, idx);
        const tp = live.tele[dr.id];
        const st = live.healthOf(dr.id);
        const useMobileLive = Boolean(tp && st === 'ONLINE' && tp.source === 'MOBILE_GPS');
        const useSimTelemetry = Boolean(
          tp && st === 'ONLINE' && dr.id !== live.selectedDroneId
        );

        let isFlying = false;
        if (useMobileLive || useSimTelemetry) {
          const [wx, wz] = gridToWorld(tp.last[0], tp.last[1]);
          const wy = tp.altitudeM ? Math.max(3.5, tp.altitudeM / 12) : 6.0;
          grp.position.lerp(new THREE.Vector3(wx, wy, wz), 0.14);
          isFlying = true;
        } else if (dr.id === live.selectedDroneId) {
          const hoverOffset = flightDoneRef.current ? Math.sin(nowMs * 0.003) * 0.08 : 0;
          const targetVec = trainedPos.clone();
          targetVec.y += hoverOffset;
          grp.position.lerp(targetVec, Math.min(1, dt * 12));
          activeDronePosRef.current = grp.position.clone();
          // Face cleanly along flight tangent instead of spinning chassis in circles
          const targetYaw = Math.atan2(smoothHeading.x, smoothHeading.z);
          let diff = targetYaw - grp.rotation.y;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          grp.rotation.y += diff * Math.min(1, dt * 8);
          isFlying = live.trainingActive || flightDoneRef.current;
        } else if (tp) {
          const [wx, wz] = gridToWorld(tp.last[0], tp.last[1]);
          grp.position.lerp(new THREE.Vector3(wx, 5.5, wz), 0.1);
        } else {
          grp.position.set(-22 + idx * 3.5, 4.5, 22);
        }

        const rotors = (grp.userData.rotors as THREE.Mesh[] | undefined) ?? [];
        if (isFlying) {
          rotors.forEach((r, rIdx) => {
            r.rotation.y += (rIdx % 2 === 0 ? 1 : -1) * dt * 26;
          });
        }

        const bodyMesh = grp.children[0] as THREE.Mesh;
        const mat = bodyMesh.material as THREE.MeshStandardMaterial;
        mat.color.set(
          st === 'STALE'
            ? '#64748b'
            : tp?.source === 'MOBILE_GPS'
              ? '#059669'
              : dr.id === live.selectedDroneId
                ? '#0284c7'
                : '#38bdf8'
        );
      });

      // Camera Mode Controller (Stable Orbit / Single-Pass Auto-Tour / Smoothed Drone FPV)
      const activeGroup = droneGroups[live.selectedDroneId];
      if (live.camMode === 'auto-tour') {
        const stop = CAMERA_TOUR_STOPS[live.activeStopIdx % CAMERA_TOUR_STOPS.length];
        smoothCamPos.lerp(new THREE.Vector3(...stop.camPos), Math.min(1, dt * 3.5));
        smoothLookAt.lerp(new THREE.Vector3(...stop.lookAt), Math.min(1, dt * 4.2));
        camera.position.copy(smoothCamPos);
        camera.lookAt(smoothLookAt);
      } else if (live.camMode === 'drone-fpv' && activeGroup) {
        const desiredCam = activeGroup.position
          .clone()
          .addScaledVector(smoothHeading, -8.0)
          .add(new THREE.Vector3(0, 3.8, 0));
        const desiredLook = activeGroup.position.clone().addScaledVector(smoothHeading, 4.5);
        smoothCamPos.lerp(desiredCam, Math.min(1, dt * 6));
        smoothLookAt.lerp(desiredLook, Math.min(1, dt * 7));
        camera.position.copy(smoothCamPos);
        camera.lookAt(smoothLookAt);
      } else {
        smoothLookAt.lerp(defaultLookAt, Math.min(1, dt * 8));
        const orbitTarget = sphericalOffset(theta, phi, radius, smoothLookAt);
        smoothCamPos.lerp(orbitTarget, Math.min(1, dt * 12));
        camera.position.copy(smoothCamPos);
        camera.lookAt(smoothLookAt);
      }

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      resetViewFnRef.current = null;
      routeGroupRef.current = null;
      corridorLinesRef.current = null;
      window.removeEventListener('resize', onResize);
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dom.removeEventListener('wheel', onWheel);
      canvasRef.current = null;

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const m = (obj as THREE.Mesh).material;
        if (Array.isArray(m)) m.forEach((item) => item.dispose());
        else if (m) m.dispose();
      });
      renderer.dispose();
    };
  }, [mode]);

  // Update trained 3D A* path visuals in-place without rebuilding WebGL or moving camera
  useEffect(() => {
    const newArc = buildArcRoute(training.waypoints);
    routeArcRef.current = newArc;

    const targetChanged = prevTargetRef.current !== missionTarget;
    const obstacleChanged = prevObstacleRef.current !== dynamicObstacle;
    prevTargetRef.current = missionTarget;
    prevObstacleRef.current = dynamicObstacle;

    if (targetChanged) {
      trainProgressRef.current = 0;
      flightDoneRef.current = false;
      lastReportedPctRef.current = 0;
      setFlightPct(0);
      setFlightCompleted(false);
      setTrainingActive(true);
    } else if (obstacleChanged) {
      if (flightDoneRef.current || trainProgressRef.current >= 0.98) {
        trainProgressRef.current = 0;
        flightDoneRef.current = false;
        lastReportedPctRef.current = 0;
        setFlightPct(0);
        setFlightCompleted(false);
        setTrainingActive(true);
      } else if (activeDronePosRef.current) {
        trainProgressRef.current = findClosestProgress(newArc, activeDronePosRef.current);
      }
    }

    const routeGroup = routeGroupRef.current;
    if (!routeGroup) return;
    while (routeGroup.children.length > 0) {
      const child = routeGroup.children.pop()!;
      const mesh = child as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
    }
    if (training.waypoints.length >= 2) {
      const trainedPts = training.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
      routeGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(trainedPts),
          new THREE.LineBasicMaterial({ color: '#10b981' })
        )
      );
      training.waypoints.forEach((wp, idx) => {
        const isEndpoint = idx === 0 || idx === training.waypoints.length - 1;
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(isEndpoint ? 0.48 : 0.28, 12, 12),
          new THREE.MeshBasicMaterial({
            color: idx === 0 ? '#0284c7' : '#10b981',
          })
        );
        marker.position.set(wp[0], wp[1], wp[2]);
        routeGroup.add(marker);
      });
    }
  }, [training, missionTarget, dynamicObstacle]);

  // Update schematic corridor opacities in-place
  useEffect(() => {
    const lines = corridorLinesRef.current;
    if (!lines) return;
    (['A', 'B', 'C'] as PathId[]).forEach((pid) => {
      const mat = lines[pid]?.material as THREE.LineBasicMaterial | undefined;
      if (mat) {
        mat.opacity = !activePath || activePath === pid ? 0.5 : 0.18;
      }
    });
  }, [activePath]);

  const handleToggleFlight = () => {
    if (trainingActive) {
      setTrainingActive(false);
      return;
    }
    if (flightCompleted || flightDoneRef.current || trainProgressRef.current >= 0.99) {
      trainProgressRef.current = 0;
      flightDoneRef.current = false;
      lastReportedPctRef.current = 0;
      setFlightPct(0);
      setFlightCompleted(false);
    }
    setTrainingActive(true);
  };

  const startRecording = () => {
    const canvas = canvasRef.current;
    if (!canvas || typeof MediaRecorder === 'undefined') {
      setWebglError('MediaRecorder 3D video capture is unavailable in this browser.');
      return;
    }
    if (recordedUrl) {
      URL.revokeObjectURL(recordedUrl);
      setRecordedUrl('');
    }
    const stream = canvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime });
    chunksRef.current = [];
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: 'video/webm' });
      setRecordedUrl(URL.createObjectURL(blob));
      setRecording(false);
    };
    recorderRef.current = rec;
    setRecordSeconds(0);
    setRecording(true);
    rec.start(250);
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  if (webglError) {
    return (
      <div className="flex h-72 flex-col items-center justify-center rounded-xl border border-amber-200 bg-amber-50/70 p-6 text-center">
        <Layers className="mb-2 h-7 w-7 text-amber-700" />
        <p className="text-sm font-semibold text-amber-900">3D WebGL Renderer Unavailable</p>
        <p className="mt-1 max-w-md text-xs text-amber-800">{webglError}</p>
      </div>
    );
  }

  const currentStop = CAMERA_TOUR_STOPS[activeStopIdx % CAMERA_TOUR_STOPS.length];
  const activeBuilding =
    BITM_BUILDINGS.find((b) => b.id === selectedBuildingId) ?? BITM_BUILDINGS[1];

  return (
    <div className="space-y-3">
      {/* Top Toolbar: Camera Modes, Obstacle Training & 3D Video Recorder */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip v="SIMULATED" />
          <span className="text-xs font-semibold text-slate-800">
            {BITM_CENTER.name} ({BITM_CENTER.elevationM}m ASL)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Btn
            compact
            variant={camMode === 'orbit' ? 'primary' : 'outline'}
            onClick={() => {
              setTourPlaying(false);
              setCamMode('orbit');
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Orbit
          </Btn>
          <Btn
            compact
            variant={camMode === 'auto-tour' ? 'secondary' : 'outline'}
            onClick={() => {
              setActiveStopIdx(0);
              setTourPlaying(true);
              setCamMode('auto-tour');
            }}
          >
            <Camera className="h-3.5 w-3.5" />
            Auto-Camera Tour
          </Btn>
          <Btn
            compact
            variant={camMode === 'drone-fpv' ? 'secondary' : 'outline'}
            onClick={() => {
              setTourPlaying(false);
              setCamMode('drone-fpv');
            }}
          >
            <LocateFixed className="h-3.5 w-3.5" />
            Drone FPV
          </Btn>
          {mode === 'reconstruction' && (
            <Btn
              compact
              variant={wireframe ? 'secondary' : 'outline'}
              onClick={() => setWireframe((v) => !v)}
            >
              <Box className="h-3.5 w-3.5" />
              {wireframe ? 'Solid Mesh' : 'Wireframe'}
            </Btn>
          )}
        </div>
      </div>

      {/* 3D WebGL Viewport */}
      <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
        <div
          ref={mountRef}
          className="h-80 w-full cursor-grab active:cursor-grabbing sm:h-96"
          aria-label="BITM Ballari 3D Campus Viewport"
        />

        {/* Auto-Tour / FPV HUD Overlay */}
        {camMode === 'auto-tour' && (
          <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white/92 p-2 shadow-md backdrop-blur-md">
            <img
              src={currentStop.photoUrl}
              alt={currentStop.label}
              className="h-12 w-16 rounded-lg object-cover"
            />
            <div className="pr-2 text-xs">
              <p className="font-tech text-[10px] font-bold uppercase tracking-wider text-sky-700">
                Auto-Camera · Building {activeStopIdx + 1}/{CAMERA_TOUR_STOPS.length}
              </p>
              <p className="font-semibold text-slate-900">{currentStop.label}</p>
            </div>
          </div>
        )}

        {recording && (
          <div className="absolute right-3 top-3 flex items-center gap-1.5 rounded-full bg-rose-600 px-3 py-1 font-mono-data text-[11px] font-bold text-white shadow">
            <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
            REC 3D · {recordSeconds}s
          </div>
        )}
      </div>

      {/* 3D Obstacle-Avoidance Training & 3D Video Export Controls */}
      <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Btn
              compact
              variant={trainingActive ? 'secondary' : 'outline'}
              onClick={handleToggleFlight}
            >
              <Play className="h-3.5 w-3.5" />
              {trainingActive
                ? 'Pause Trained Flight'
                : flightCompleted
                  ? 'Replay Complete Path'
                  : 'Run Trained Flight'}
            </Btn>
            <Btn
              compact
              variant={dynamicObstacle ? 'danger' : 'outline'}
              onClick={() => setDynamicObstacle((v) => !v)}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              {dynamicObstacle ? 'Remove Dynamic Obstacle' : 'Spawn Obstacle & Reroute'}
            </Btn>
            {(['SPORTS', 'HOSTELS', 'TOWERS'] as const).map((tgt) => (
              <Btn
                key={tgt}
                compact
                variant={missionTarget === tgt ? 'primary' : 'outline'}
                onClick={() => setMissionTarget(tgt)}
              >
                Target: {tgt}
              </Btn>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {!recording ? (
              <Btn key="rec-start" compact variant="outline" onClick={startRecording}>
                <Video className="h-3.5 w-3.5 text-rose-600" />
                Record 3D Video
              </Btn>
            ) : (
              <Btn key="rec-stop" compact variant="danger" onClick={stopRecording}>
                <Square className="h-3.5 w-3.5" />
                Stop Recording
              </Btn>
            )}
            <Btn compact variant="outline" onClick={() => resetViewFnRef.current?.()}>
              Reset View
            </Btn>
          </div>
        </div>

        {/* Training Evaluation Metrics */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-200/80 bg-white p-2">
            <p className="text-[10px] font-semibold uppercase text-slate-500">3D A* Clearance</p>
            <p className="font-mono-data text-sm font-bold text-emerald-700">
              {training.minClearanceM} m min
            </p>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-white p-2">
            <p className="text-[10px] font-semibold uppercase text-slate-500">Obstacles Cleared</p>
            <p className="font-mono-data text-sm font-bold text-slate-900">
              {training.obstaclesCleared} structures
            </p>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-white p-2">
            <p className="text-[10px] font-semibold uppercase text-slate-500">Campus Containment</p>
            <p className="font-mono-data text-sm font-bold text-sky-700">100% Bounded</p>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-white p-2">
            <p className="text-[10px] font-semibold uppercase text-slate-500">Dynamic Reroute</p>
            <p className="font-mono-data text-sm font-bold text-slate-900">
              {training.rerouted ? 'ACTIVE (Detour)' : 'Nominal Clear'}
            </p>
          </div>
        </div>
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-600">
          <Sparkles className="h-3.5 w-3.5 text-sky-600 shrink-0" />
          {training.reason} · Path length: {training.pathLengthM}m · Progress:{' '}
          <b className="font-mono-data text-slate-800">
            {flightCompleted ? `100% (Arrived at ${missionTarget})` : `${flightPct}%`}
          </b>{' '}
          · Episode 5 reward: {training.episodes[4]?.reward}/100 (0 collisions)
        </p>
      </div>

      {/* Recorded 3D Video Playback & Download */}
      {recordedUrl && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-emerald-900">
              <Film className="h-4 w-4" />
              3D Flight Video Ready (Captured from BITM Campus 3D Simulation)
            </span>
            <a
              href={recordedUrl}
              download="bitm-ballari-drone-3d-flight.webm"
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-800"
            >
              <Download className="h-3.5 w-3.5" />
              Download .webm
            </a>
          </div>
          <video
            src={recordedUrl}
            controls
            autoPlay
            loop
            className="h-52 w-full rounded-lg border border-emerald-200 bg-slate-900 object-contain"
          />
        </div>
      )}

      {/* Photo-to-3D Reference Gallery (especially prominent in 3D Recon mode) */}
      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5 font-semibold text-slate-900">
            <Eye className="h-3.5 w-3.5 text-sky-600" />
            2D Photo → 3D Building Mapping ({BITM_BUILDINGS.length} BITM structures)
          </span>
          <span className="text-[11px] text-slate-500">
            Click a reference stop to inspect building specs
          </span>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {CAMERA_TOUR_STOPS.map((st, idx) => (
            <button
              key={st.id}
              type="button"
              onClick={() => {
                setSelectedBuildingId(st.buildingId);
                setActiveStopIdx(idx);
                setTourPlaying(false);
                setCamMode('auto-tour');
              }}
              className={`shrink-0 overflow-hidden rounded-xl border text-left transition ${
                selectedBuildingId === st.buildingId
                  ? 'border-sky-500 ring-2 ring-sky-500/20'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <img src={st.photoUrl} alt={st.label} className="h-16 w-24 object-cover" />
              <p className="max-w-24 truncate px-2 py-1 text-[10px] font-semibold text-slate-800">
                {st.label}
              </p>
            </button>
          ))}
        </div>

        <p className="mt-2 text-[11px] text-slate-600">
          <b>{activeBuilding.name}:</b> {activeBuilding.description} (Est. footprint{' '}
          {(activeBuilding.w * 4).toFixed(0)}m × {(activeBuilding.d * 4).toFixed(0)}m, height{' '}
          {(activeBuilding.h * 4).toFixed(0)}m)
        </p>
      </div>
    </div>
  );
}
