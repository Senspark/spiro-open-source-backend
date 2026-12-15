# Setup Guide

This guide walks you through setting up and running **Spiro Server** locally (with or without Docker), verifying the installation, connecting a game client, and troubleshooting common issues.

---

## Prerequisites

- **Node.js** `>= 22.11.x` (`node -v` to verify)
- **Option A (Recommended):** Docker & Docker Compose (`docker compose version`)
- **Option B (Without Docker):** Local **PostgreSQL 17** and **Redis 7+**

---

## 1. Clone and Configure Environment

```bash
git clone https://github.com/Senspark/spiro-open-source-backend.git
cd spiro-open-source-backend
cp .env.example .env
```

Open `.env` and review the core local settings:

| Variable | Local Default | Notes |
|---|---|---|
| `PORT` | `8333` | HTTP server port |
| `POSTGRES_CONNECTION_STRING` | `postgres://postgres:123456@localhost:5432/spiro` | Must match your PostgreSQL user, password, and DB |
| `REDIS_CONNECTION_STRING` | `redis://@localhost:6379` | Must match your Redis host/port |
| `REGISTER_SECRET` | `replace-with-64-hex-...` | 64 hex chars shared with the game client for HMAC signing on `/api/register` and login routes |
| `AUDIO_PATH` | `./public/audio` | Directory containing `.m4a` tracks grouped by mode (tracks are not bundled; see [`public/audio/README.md`](../public/audio/README.md)) |
| `SKIP_CHECK_IAP` | `true` | Keeps GCP Pub/Sub IAP polling disabled when no GCP service account key is present |

> **Security note:** Before deploying beyond `localhost`, replace `REGISTER_SECRET` (64 hex chars) with a cryptographically random value, and ensure `ALLOW_DEV_JWT=false`.

---

## 2. Start PostgreSQL and Redis

### Option A: Docker Compose (Recommended)

`compose.yaml` starts PostgreSQL 17 and Redis 7, and automatically creates the `spiro` database and runs all 10 SQL initialization scripts (via `docker/postgres-init/01-init-schema.sh`) on first startup:

```bash
docker compose up -d
```

Check container health:

```bash
docker compose ps
```

### Option B: Local PostgreSQL 17 & Redis (Without Docker)

1. Start PostgreSQL 17 (`localhost:5432`) and Redis (`localhost:6379`).
   - On macOS (Homebrew):
     ```bash
     brew services start postgresql@17
     brew services start redis
     ```
2. Ensure the `postgres` superuser role exists with password `123456`, then create the `spiro` database:
   ```bash
   psql -h localhost -p 5432 -d postgres -c "CREATE ROLE postgres WITH SUPERUSER LOGIN PASSWORD '123456';"
   psql -h localhost -p 5432 -d postgres -c "CREATE DATABASE spiro OWNER postgres;"
   ```
3. Run the SQL scripts in `sql/` in exact dependency order (see [`sql/README.md`](../sql/README.md)):
   ```bash
   for f in game_data.sql account.sql fish.sql ranking.sql audio.sql shop.sql manual_data.sql subscription.sql report.sql community.sql; do
     psql "postgres://postgres:123456@localhost:5432/spiro" -v ON_ERROR_STOP=1 -f "sql/$f"
   done
   ```
   Verify all 45 tables were created:
   ```bash
   psql "postgres://postgres:123456@localhost:5432/spiro" -c "\dt"
   ```

---

## 3. Install Dependencies and Start the Server

```bash
npm install
npm run dev
```

For auto-reload while editing files under `src/`:

```bash
npm run dev:watch
```

For a production build:

```bash
npm run build
node dist/Server.js
```

When startup succeeds, you should see logs confirming:
- `Database connection test successful`
- `Redis connected!`
- `FishService initialized`
- `Avatar cache warmed up`
- `RankingService initialized`
- `Audio hash index built: 0 file(s) indexed` (or the count of `.m4a` files placed under `AUDIO_PATH`)
- `Server also accessible at http://localhost:8333`

---

## 4. Verify the Setup

1. **Check health endpoint:**
   ```bash
   curl -i http://localhost:8333/health
   # Expected: HTTP/1.1 200 OK, body: OK.
   ```

2. **Check PostgreSQL query via API:**
   ```bash
   curl -s http://localhost:8333/api/audio_config | head -c 300
   # Expected: {"data":[]} (until you insert rows into config_audio)
   ```

3. **Run unit tests:**
   ```bash
   npm run test:unit -- --run
   ```

---

## 5. Running the Server in Docker

Build the server image:

```bash
docker build -t spiro-server .
```

Run the container (mounting `public/audio` read-only so audio downloads work):

```bash
docker run --rm -p 8333:8333 \
  --env-file .env \
  -v "$(pwd)/public/audio:/app/public/audio:ro" \
  spiro-server
```

---

## 6. Client Authentication & API Envelope

### Response Format

Every `/api/*` endpoint uses a consistent JSON envelope:

```json
// Success
{ "data": { ... } }

// Error
{ "error": { "code": "ERROR_CODE", "message": "Human-readable error" } }
```

### HMAC Request Signing

All authenticated routes require raw JSON bodies and HMAC-SHA256 headers:

- **Register / social login routes** (`/api/register`, `/api/login_google_v2`, `/api/login_apple_v2`, etc.): signed with the shared `REGISTER_SECRET`.
- **Authenticated game routes** (`/api/login`, `/api/push`, `/api/pull`, `/api/leaderboard`, `/api/community/*`, `/api/iap/*`, etc.): signed with the user's `client_secret` returned at registration, plus `x-secret: <client_secret>`.

Signature input string:

```text
signatureData = (deviceInfo || '0') + (userName || '0') + (timestamp || '0') + (rawBody || '0')
x-signature   = HMAC-SHA256(secret, signatureData)   // lowercase hex
```

Required headers:
- `x-device`: device identifier
- `x-username`: guest username (required on game routes; optional/used on register)
- `x-timestamp`: request timestamp string
- `x-signature`: HMAC-SHA256 hex digest
- `x-secret`: user's `client_secret` (required on authenticated game routes)

---

## 7. Optional Integrations

Local development and core game endpoints work out of the box without configuring any third-party cloud credentials:

- **Google Sign-In:** Set `GOOGLE_CLIENT_ID`.
- **Sign in with Apple / iOS IAP:** Set `APPLE_KEY_ID`, `APPLE_ISSUER_ID`, `APPLE_PRIVATE_KEY_PATH`, and `APPLE_BUNDLE_ID`.
- **Android Google Play IAP Pub/Sub:** Set `SKIP_CHECK_IAP=false`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_PLAY_PACKAGE_NAME`, and `IAP_PUBSUB_SUBSCRIPTION`.

---

## 8. Troubleshooting

- **`EADDRINUSE: address already in use :::8333`**: Another process is already listening on port `8333`. Stop it or change `PORT` in `.env`.
- **`403 Invalid data` on `/api/register`**: `REGISTER_SECRET` in `.env` does not match the secret configured in your client.
- **`401` kick response on game routes**: The client's `x-username` / `x-secret` does not exist in PostgreSQL or was displaced by a newer session. Clear client local storage/credentials and re-register.
- **`Database connection test failed`**: Verify PostgreSQL 17 is running, database `spiro` exists, and `POSTGRES_CONNECTION_STRING` in `.env` has the correct credentials.
- **`Redis connection test failed`**: Verify Redis is running and `REDIS_CONNECTION_STRING` is reachable.
