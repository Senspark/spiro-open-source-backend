# Spiro Server

Backend API server for **Spiro**, built with **Node.js**, **TypeScript**, **Express**, **PostgreSQL**, and **Redis**.

> **Note:** This repository contains the backend server only and does **not** include the Spiro game client.

## Features

- **Authentication & Sessions**: Guest registration, Google Sign-In, Sign in with Apple, per-user HMAC-SHA256 request signing, and Redis-backed session management.
- **Game Data Sync**: Modular `/api/push` and `/api/pull` sub-handler architecture for balances, fish/aquarium items, avatars, streaks, achievements, tutorials, and daily data.
- **Leaderboards**: Seasonal and lifetime rankings backed by PostgreSQL + Redis caching.
- **Community**: Follow graph, friend discovery, posts feed, likes, comments, and daily point tracking.
- **In-App Purchases**: Google Play (optional Pub/Sub notifications) and Apple App Store Server API verification & subscription status tracking.
- **Audio Delivery**: Hash-addressed `.m4a` streaming/download endpoints and track config catalog.

## Architecture

- **`src/Server.ts`**: Express app setup, security headers (`helmet`), CORS, route mounting under `/api`, and graceful shutdown.
- **`src/services/ServicesInitializer.ts`**: Explicit dependency injection wiring all services and verifying PostgreSQL + Redis connections on startup.
- **`src/handlers/`**: Express request handlers and `/push` + `/pull` sub-handlers.
- **`src/services/impl/`**: Business logic returning `Result<T, ApiError>` via `neverthrow` instead of throwing.
- **`src/services/impl/repo/`**: Data access layer accepting `IQueryExecutor` (works seamlessly with both the pool and transactions).

## Prerequisites

- **Node.js** `>= 22.11.x`
- **Docker & Docker Compose** (recommended for local PostgreSQL 17 + Redis), or local PostgreSQL 17 and Redis instances.

## Quick Start

1. **Create your environment file:**
   ```bash
   cp .env.example .env
   ```
   Update `REGISTER_SECRET` (64 hex chars) before deploying anywhere outside localhost.

2. **Start PostgreSQL 17 and Redis (auto-initializes all SQL schemas on first boot):**
   ```bash
   docker compose up -d
   ```

3. **Install dependencies and run the dev server:**
   ```bash
   npm install
   npm run dev
   ```

4. **Verify the server is running:**
   ```bash
   curl http://localhost:8333/health
   # OK.

   curl http://localhost:8333/api/audio_config
   ```

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | No | `8333` | HTTP server port |
| `IS_CLOUD` | No | `false` | Cloud deployment stage flag |
| `IS_PROD` | No | `false` | Production stage flag |
| `ALLOW_DEV_JWT` | No | `false` | Local-only placeholder JWT bypass (ignored if `IS_CLOUD` or `IS_PROD` is `true`) |
| `ALLOWED_DOMAINS` | Yes | `,` | Comma-separated CORS allowed origins |
| `POSTGRES_CONNECTION_STRING` | Yes | — | PostgreSQL connection URL (e.g. `postgres://postgres:123456@localhost:5432/spiro`) |
| `REDIS_CONNECTION_STRING` | Yes | — | Redis connection URL (e.g. `redis://@localhost:6379`) |
| `REGISTER_SECRET` | Yes | — | 64-hex-char shared HMAC key for register/login signing |
| `RATE_LIMIT_WHITELIST_IPS` | No | `127.0.0.1` | Comma-separated IPs exempt from registration rate limiting |
| `AUDIO_PATH` | No | `./public/audio` | Directory containing `.m4a` audio subdirectories |
| `SKIP_CHECK_IAP` | No | `false` | Set `true` to disable Android IAP Pub/Sub polling |
| `IAP_PUBSUB_SUBSCRIPTION` | No | — | GCP Pub/Sub subscription resource name for Android IAP |
| `GOOGLE_CLIENT_ID` | No | — | Google OAuth2 client ID for JWT verification |
| `GOOGLE_PLAY_PACKAGE_NAME` | No | — | Android package name for Play Billing |
| `APPLE_KEY_ID` / `APPLE_ISSUER_ID` / `APPLE_PRIVATE_KEY_PATH` / `APPLE_BUNDLE_ID` | No | — | Apple App Store Connect API credentials for iOS IAP & Sign in with Apple |

## Scripts

```bash
npm run dev              # Typecheck + run dev server (vite-node)
npm run dev:watch        # Auto-restart on file changes under src/
npm run build            # Compile TypeScript + resolve path aliases into dist/
npm run test:unit -- --run  # Run unit tests (mocked DB/Redis)
npm run test:integration    # Run integration tests against real PostgreSQL/Redis
```

## Documentation

See [`docs/SETUP.md`](./docs/SETUP.md) for the full setup guide, including:
- Running with Docker Compose vs. local PostgreSQL 17 and Redis
- Running the server inside Docker
- Client HMAC-SHA256 request signing and `{data}` / `{error}` response envelope
- Optional integrations and troubleshooting

## License

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-or-later)** — see the [LICENSE](./LICENSE) file for details.
