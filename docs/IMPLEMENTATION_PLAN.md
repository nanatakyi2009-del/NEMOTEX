# NEMOTEX MVP Implementation Plan

## Milestone 1 — Foundation (implemented)

- Establish the NestJS modular backend.
- Establish the Android Jetpack Compose shell.
- Add SQLite-backed registration/login, bearer authentication and profiles.
- Add conversations, message history, membership authorization and retry-safe IDs.
- Add per-user Offline AI settings and conversation permissions.

## Milestone 2 — Realtime messaging (implemented locally; Android build pending)

- Add authenticated WebSocket connections and per-conversation subscriptions.
- Persist messages before broadcasting to subscribed members.
- Add message-ID catch-up cursors and an Android local retry outbox.
- Connect Android sign-in, conversation list and chat screen to the API.
- Validate Android compilation and emulator behavior when the Android SDK is available.

## Milestone 3 — Production messaging and privacy

- Move local SQLite persistence to the selected production database.
- Define and implement end-to-end encryption before handling real private chats.
- Protect the Android outbox and backend data at rest.
- Add rate limits, deployment secrets, TLS and operational monitoring.
- Add auditable AI activity events and return reports.
- Add confirmed SMS fallback only after platform eligibility is finalized.

## Technical guardrails

- AI access is opt-in and scoped per conversation.
- Sensitive or uncertain messages escalate instead of guessing.
- Autonomous replies are labelled as AI-generated.
- AI initiation remains disabled until explicitly approved.
