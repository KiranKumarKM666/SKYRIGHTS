# SkyRights 3.0 — Community-Aware UAV Airspace Platform (Frontend Simulation)

A clean, light-themed civic-aerospace web application implementing all 7 pillars of SkyRights 3.0 around a photo-reconstructed **3D Digital Twin of BITM College, Ballari** (`15.1683° N, 76.8504° E`, `473m` ASL).

> **Demo Mode Disclosure:** All airspace zones, drone telemetry, and reservations are simulated local fixtures. Nothing in this application issues official aviation clearance or controls physical aircraft.

## Features
- **Luxury Light Civic-Aerospace UI:** Porcelain & frosted-white surfaces, `Syne` + `Space Grotesk` + `Inter` + `JetBrains Mono` typography, parallax hero, and responsive mobile-first navigation.
- **BITM Ballari 3D Digital Twin & Photo Reconstruction:** 16 photo-derived campus structures (Admin & PG Block, Solar Academic Wings, Twin White-Domed Glass Towers, Sports Ground, Hostels, Yellow Bus Bay, and Twin East Telecom Towers) in Three.js and CesiumJS, plus clickable 2D aerial reference photos.
- **3D A* Obstacle-Avoidance Training & Dynamic Rerouting:** Strictly bounded inside the BITM campus enclosure with dynamic obstacle spawning, **Auto-Camera Building Tour**, **Drone FPV** view, and **in-browser `.webm` 3D flight video recording**.
- **Gazebo Terrain Generator Export:** Export `bitm_ballari_campus.world` (SDF) and `bitm_ballari_buildings.geojson` from the **Airspace & Zones** screen.
- **Role-Based Portals & Accountability:** `Resident`, `Operator`, `Authority`, `Presenter Demo Lab`, `/track/:pairingId` consenting Mobile GPS tracker, Complaint Centre, Flight Replay, Append-Only Audit Timeline, and Grounded Read-Only AI Voice Copilot.

## Setup & Run
```bash
cd frontend
npm install
cp .env.example .env   # optional: VITE_CESIUM_ION_TOKEN / VITE_WEATHER_ENABLED
npm run dev
```

## Verification
```bash
cd frontend
npm test          # Vitest deterministic engine & 3D avoidance checks
npm run build     # TypeScript strict check + Vite production bundle
```
