# SkyRights 3.0 Backend (FastAPI + SQLite)

Authoritative local backend implementing TRD v1 endpoints, SQLite persistence with `BEGIN IMMEDIATE` atomic reservations, RBAC, scrypt password hashing, HMAC-signed `HttpOnly` sessions, Open-Meteo weather proxy, grounded Copilot fallback, and 1 Hz WebSocket telemetry.

## Run
```bash
cd backend
cp .env.example .env
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

## Test
```bash
cd backend
python -m unittest discover -s tests -v
```
