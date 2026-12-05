# SECURITY.md — Lightweight Threat Model (SkyRights 3.0 Frontend)

1. **What are we protecting?** Role boundaries (`resident`, `operator`, `authority`, `presenter`), consenting Mobile GPS coordinates, camera permissions, and audit integrity within the client simulation.
2. **Untrusted input entry points:** Mission intake forms, complaint text, URL route params (`/missions/:id`, `/track/:pairingId`), optional external Open-Meteo weather JSON, browser speech transcripts, and browser Geolocation coordinates.
3. **Trust boundaries:** Role-checked state transitions in `src/store.ts`; browser Geolocation & `getUserMedia` explicit permission prompts; Cesium static asset middleware in `vite.config.ts`.
4. **Top risks & controls:**
   - *Privilege escalation / IDOR:* Every state transition enforces `need(...roles)` and `findMission` checks operator ownership (`403`/`404`). Residents never see raw camera feeds.
   - *Path traversal in dev static server:* `vite.config.ts` resolves requested Cesium asset paths and verifies `resolved.startsWith(cesiumBuildDir)` before streaming.
   - *XSS / template injection:* React JSX escaping throughout; zero `dangerouslySetInnerHTML` or `innerHTML`.
   - *Unconsented location or camera tracking:* Explicit user consent gates (`grantTrackerConsent`, `getUserMedia` button) with stop/revoke controls and 5-minute token expiry.
   - *Secret exposure:* `.env` git-ignored; `.env.example` contains only blank placeholders; no server secrets bundled in client code.
5. **Honest scope statement:** These checks were performed for the client-side simulation prototype. Production deployment requires a server-side FastAPI/SQLite authority, HTTPS, Argon2id password hashing, and HttpOnly session cookies as specified in the TRD.
