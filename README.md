# NEMOTEX

NEMOTEX is an Android-first, privacy-conscious messaging and social platform.

## Current milestone

The backend now supports account registration/login, unique usernames,
bearer-token authentication, conversation creation, paginated message history,
idempotent message retries, per-conversation WebSocket delivery, reconnect
catch-up, and per-user Offline AI settings and conversation permissions. The
Android app includes sign-in, username discovery, conversation and realtime
chat flows and restores a saved sign-in after the app is closed and reopened.
This is an early development backend, not a production messaging deployment.

## Structure

- `backend/` — modular NestJS API foundation
- `android/` — Android Jetpack Compose application foundation
- `docs/` — product and implementation records

## Run the backend

Requires Node.js 22.5 through 22.x (for the built-in SQLite driver).

```bash
npm install
npm run backend:dev
```

The API uses a local SQLite database at `backend/data/nemotex.sqlite` by default.
Set `DATABASE_PATH` to change it, and set `JWT_SECRET` to a random secret of at
least 32 characters for stable access tokens. Configure allowed browser origins
with comma-separated `CORS_ORIGINS`.

### Deploy free backend (Render + Neon)

The backend uses PostgreSQL automatically when `DATABASE_URL` is set; otherwise
local development and tests continue to use SQLite. For a first free deployment:

1. Create a Neon project and database. Choose a region near the Render service
   and copy the pooled connection string (the URL is a secret).
2. In Render, create a **Blueprint** from this repository and select
   `render.yaml`. The blueprint creates the free `nemotex-api` web service.
3. Paste the Neon connection string into Render's `DATABASE_URL` prompt. Render
   generates `JWT_SECRET` for the service.
4. Wait for the Render deploy to finish and verify `https://<service>.onrender.com/`
   returns the NEMOTEX health response.
5. In GitHub Actions, run **Android debug APK** and set `api_base_url` to that
   HTTPS URL. Download the new `nemotex-debug-apk` artifact.

Render's free web service may sleep when idle and cold-start on the next request.
Neon owns persistent database storage; do not put production data in Render's
local filesystem. Protect the Neon connection string and generated JWT secret.
The deployment is an early test environment, not yet suitable for sensitive
private conversations: end-to-end encryption and production operational
controls are not implemented.

### Initial API

- `POST /auth/register` requires a unique username (3-20 lowercase letters,
  numbers or underscores; starts with a letter); matching is case-insensitive.
- `POST /auth/login`
- `GET /users/me`, `GET /users/lookup?username=...`, `PUT /users/username`
- `GET/POST /conversations`
- `GET/POST /conversations/:id/messages` (`before` and `after` accept message ID cursors)
- `POST /offline-ai/settings`
- `POST /offline-ai/conversations/:id`
- `POST /offline-ai/decide`

Authenticated routes require `Authorization: Bearer <accessToken>`. Offline AI
is disabled by default; both a user-level mode and explicit conversation
permission are required to evaluate an incoming message. The endpoint only
returns a safe decision; autonomous AI delivery, end-to-end encryption, media,
and background push notifications are not implemented yet. Existing accounts
are prompted to choose a username after their next sign-in. PostgreSQL is used when
`DATABASE_URL` is configured; SQLite remains the local default.

### Realtime protocol

Connect to `/realtime` using WebSocket. The first client event must be
`{"type":"authenticate","accessToken":"..."}`. After receiving `authenticated`,
send `{"type":"subscribe","conversationId":"..."}`. The server verifies
conversation membership before acknowledging the subscription and emits
`{"type":"message.created","message":{...}}` for newly persisted messages.
On reconnection, clients should fetch `GET /conversations/:id/messages?after=<lastMessageId>`
and deduplicate by message ID.

The Android API URL is configurable with
`-PnemotexApiBaseUrl=https://your-api-host`. Until a backend is deployed, the
build uses the reserved `https://api.nemotex.invalid` placeholder, which is not
a production endpoint. For Android emulator testing, explicitly set
`http://10.0.2.2:3000`; cleartext HTTP is enabled only in the debug manifest.
The local offline outbox and saved session are stored in app-private storage
but are not encrypted; do not use this early build for sensitive conversations.

### Cloud Android build

The `Android debug APK` GitHub Actions workflow builds with JDK 17, Android
SDK Platform 35 and Build Tools 35.0.0, then uploads `nemotex-debug-apk` for
seven days. Run it with `workflow_dispatch` and set `api_base_url` to a
phone-reachable backend URL after deployment. The default placeholder is only
for compile checks; `10.0.2.2` only works from the Android emulator.
The workflow is available in this repository's Actions tab.
