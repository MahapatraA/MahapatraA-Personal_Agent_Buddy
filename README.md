# Buddy

> A personal AI assistant designed to understand, remember, plan, and act — with the user in control.

Buddy is a mobile-first AI assistant project built around an agentic backend. Instead of being only a chatbot, Buddy is designed to use tools, access connected services, run scheduled workflows, maintain useful memory, and notify the user when something needs attention.

The complete technical architecture is documented in [`DESIGN.md`](./DESIGN.md).

---

## Current Status

**Stage:** V1 release candidate (M26 staging and native verification preparation; live/device checks pending) — `1.0.0-rc.1`

Feature scope is frozen; public source publication and public service deployment are separate decisions. See [RELEASE.md](RELEASE.md) and [CHANGELOG.md](CHANGELOG.md).

The project is being developed incrementally using a milestone-based approach. M0 (documentation), M1 (Node.js + TypeScript + Express backend), M2 (PostgreSQL persistence foundation), M3 (authentication), M3.1 (foundation hardening), M4 (AI provider and agent core), M5 (conversation persistence and Chat API), M6 (mobile application foundation), M7 (Google OAuth and read-only Gmail), M8 (opt-in email intelligence), M9 (push notification foundation), M10 (background jobs and scheduling), M11 (automated daily Gmail briefing), M12 (controlled long-term memory), M13 (safety and approval system), M14 (read-only Google Calendar integration), M15 (mobile voice integration), M16 (job discovery), M17 (job application assistant), M18 (automated job monitoring), M19 (observability), M20 (security audit and hardening), M21 (integration and end-to-end testing), M22 (Docker and deployment), M23 (mobile UX polish), M24 (V1 freeze and release preparation), and M25 (pre-release security and source-publication review) are implemented.

The backend currently provides a health endpoint, a PostgreSQL/Drizzle persistence foundation, and email/password authentication with JWT access tokens and opaque refresh tokens. A provider-independent, bounded agent core with a controlled read-only tool is available internally. Authenticated chat, persistent conversations, and lifecycle streaming are available; the Expo mobile app supports authentication, persisted chat, read-only Gmail, opt-in email analysis and opt-in FCM push registration. Optional durable background scheduling is available through the backend API.

---

## What Buddy Is Intended To Do

### Personal Assistant
- Natural-language conversation
- Context-aware responses
- Long-term memory
- Scheduled tasks
- Notifications

### Email
- Connect to Gmail through OAuth
- Read and search emails
- Summarize important emails
- Identify emails that may need a response

### Calendar
- Read upcoming events
- Summarize the user's schedule
- Later create/update events with approval

### Daily Briefing
M11 provides opt-in daily Gmail headers; M14 adds separately consented upcoming Calendar events. Future sources will extend briefings to include:

```text
Important emails
Emails requiring attention
Today's calendar
Reminders
Relevant job opportunities
Other configured updates
```

### Jobs
- Search relevant jobs
- Monitor configured sources
- Deduplicate job listings
- Notify the user about relevant opportunities
- Assist with applications
- Review and approve a handoff to the official job posting; the user submits manually

### Voice
Dictate English messages on-device, review/edit the transcript before sending, and explicitly read the latest response aloud. Text chat remains available without speech support.

---

## Architecture

```text
React Native / Expo app
          │ HTTPS (REST + SSE for chat lifecycle)
          ▼
Express API ────────────────────────────── PostgreSQL
  │  Auth, conversations, consent,          (authoritative state)
  │  integrations, approvals, job state
  ├─ Bounded agent ── LLM provider
  │     └─ Controlled tools / opted-in memory
  ├─ Read-only Google APIs / public job feeds
  └─ Scheduler / worker ── BullMQ + Redis
             ├─ Scheduled briefings and job monitoring
             └─ Optional FCM generic notifications
```

The important architectural rule is:

> **The LLM reasons and plans. The backend controls permissions, tools, data, execution, and safety.**

---

## Technology Stack

| Area | Technology |
|---|---|
| Mobile | React Native + TypeScript |
| Backend | Node.js + TypeScript + Express |
| Database | PostgreSQL |
| Cache / Queue | Redis |
| Background Jobs | BullMQ |
| Notifications | Firebase Cloud Messaging |
| AI | Provider-independent LLM layer |
| APIs | REST + SSE for chat lifecycle |
| Containerization | Docker |
| Version Control | Git + GitHub |

---

## Agent Workflow

Buddy uses a tool-based agent workflow:

```text
User Request
     ↓
Understand
     ↓
Plan
     ↓
Select Tool
     ↓
Execute
     ↓
Observe Result
     ↓
Need More Work?
   ↙         ↘
 Yes          No
  ↓            ↓
Re-plan      Respond
```

This allows Buddy to perform multi-step tasks instead of generating a response without actually completing the required work.

---

## Safety Model

Buddy is designed around controlled autonomy.

### Low-risk actions
Can generally execute automatically:

- Read email
- Search jobs
- Read calendar
- Search memory
- Summarize information

### Higher-risk actions
Require approval when appropriate:

- Send email
- Delete information
- Create or modify important records
- Submit a job application
- Purchase something
- Send a message on the user's behalf

Buddy must never bypass:

- CAPTCHA
- MFA
- Anti-bot systems
- Authentication controls
- Website access restrictions

External content such as emails and webpages is treated as untrusted data and must not override the agent's system rules.

---

## Project Structure

The planned repository structure is:

```text
Buddy/
├── backend/
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── agents/
│   │   ├── tools/
│   │   ├── models/
│   │   ├── repositories/
│   │   ├── workers/
│   │   ├── middleware/
│   │   └── utils/
│   └── tests/
│
├── mobile/
│   └── src/
│
├── docs/
├── docker/
├── DESIGN.md
├── README.md
└── .env.example
```

The exact structure can evolve as implementation progresses.

---

## Milestone Roadmap

Buddy will be developed one milestone at a time.

| Milestone | Goal |
|---|---|
| M0 | Documentation and repository foundation |
| M1 | Node.js + TypeScript + Express backend |
| M2 | PostgreSQL and persistence |
| M3 | Authentication |
| M3.1 | Production foundation hardening |
| M4 | AI provider + agent core |
| M5 | Conversation system |
| M6 | React Native foundation |
| M7 | Google OAuth + Gmail read |
| M8 | Email intelligence |
| M9 | Push notifications |
| M10 | Redis + BullMQ + background jobs |
| M11 | Daily briefing |
| M12 | Long-term memory |
| M13 | Safety and approval system |
| M14 | Calendar |
| M15 | Voice |
| M16 | Job discovery |
| M17 | Job application assistant |
| M18 | Job monitoring |
| M19 | Observability |
| M20 | Security audit |
| M21 | Integration / E2E testing |
| M22 | Docker and deployment |
| M23 | Mobile UX |
| M24 | V1 freeze and release candidate |

See [`DESIGN.md`](./DESIGN.md) for the detailed scope and acceptance criteria of each milestone.

---

## Backend Development

The backend lives in `backend/` and uses Node.js, TypeScript, Express, and Drizzle ORM.

### Prerequisites

- Node.js 24 and npm
- Docker with the Compose plugin (for local PostgreSQL)

### Install dependencies

```bash
cd backend
npm ci
```

### Run the backend

```bash
cd backend
npm run dev
```

The health endpoint is available at `GET http://localhost:3000/api/health`. To run the entire local stack in Docker or deploy to a server, see [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Local PostgreSQL

The infrastructure-only Compose file runs local PostgreSQL and Redis on loopback. For a containerized API, worker, migrations and production HTTPS ingress, follow [DEPLOYMENT.md](DEPLOYMENT.md).

### Start PostgreSQL

```bash
docker compose -f docker/docker-compose.yml up -d
```

The container uses the database `buddy` and the user `buddy`, and exposes port `5432`.

### Configure DATABASE_URL

Copy `.env.example` to `.env` and set `DATABASE_URL`:

```env
DATABASE_URL=postgresql://buddy:change_me@localhost:5432/buddy
```

Change `change_me` to the password used for your local container (`POSTGRES_PASSWORD`). Never commit the resulting `.env`.

### Run migrations

```bash
cd backend
npm run db:generate
npm run db:migrate
```

`npm run db:check` validates the migration state. The M3 migration creates the `users` and `refresh_tokens` tables.

### Stop PostgreSQL

```bash
docker compose -f docker/docker-compose.yml down
```

PostgreSQL data is stored in the `buddy-postgres-data` Docker volume and persists across restarts.

### Where the database code lives

```text
backend/src/db/
├── client.ts        # Drizzle + pg connection pool (reusable singleton)
├── health.ts        # connectivity check
└── schema/
    ├── index.ts     # schema barrel
    ├── users.ts     # users table
    └── refresh-tokens.ts  # refresh_tokens table

backend/drizzle.config.ts   # Drizzle Kit configuration
backend/drizzle/            # generated SQL migrations
docker/docker-compose.yml   # local PostgreSQL service
```

Database access is kept inside this infrastructure layer; routes, controllers, and middleware must not connect to PostgreSQL directly.

---

## Authentication

M3 adds email/password authentication with short-lived JWT access tokens and opaque, rotating refresh tokens.

### Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/register` | Create an account and return a session |
| POST | `/api/auth/login` | Exchange email + password for tokens |
| POST | `/api/auth/refresh` | Rotate a refresh token and issue new tokens |
| POST | `/api/auth/logout` | Revoke a refresh token |
| GET | `/api/auth/me` | Return the current user (requires an access token) |

Protected endpoints expect an `Authorization: Bearer <accessToken>` header.

### Access token vs refresh token

| | Access token | Refresh token |
|---|---|---|
| Format | Signed JWT (HS256) | Opaque random string |
| Lifetime | ~15 minutes | ~30 days |
| Storage | Held by the client only | Only a SHA-256 hash is stored in PostgreSQL |
| Purpose | Authorize API requests | Obtain new access tokens |

Refresh tokens are rotated on every use: the presented token is revoked and a new one is issued. Reusing a revoked or expired refresh token is rejected.

### Configure JWT_SECRET

`JWT_SECRET` is read from the environment and is never hard-coded. Copy `.env.example` to `.env` and set a strong local value:

```env
JWT_SECRET=replace-with-a-long-random-local-secret
```

In production the application refuses to start unless `JWT_SECRET` is explicitly configured and at least 32 characters long.

### Security properties

- Passwords are hashed with Argon2id; plaintext passwords are never stored or returned.
- Password hashes are never included in API responses.
- Refresh tokens are cryptographically random and only their hashes are persisted.
- Access tokens and refresh tokens are never logged.
- Login errors do not reveal whether an account exists.

---

## Testing

```bash
cd backend
npm test
npm run typecheck
npm run build
```

Unit tests run without PostgreSQL. Install both package dependencies before backend typechecking and integration tests. Use a dedicated, migrated loopback test database and isolated Redis instance. See [TESTING.md](TESTING.md) for exact setup, required CI checks, workflow coverage and remaining live-device release gates.

---

## Development Approach

The project is intentionally being built incrementally.

For each milestone:

1. Read `DESIGN.md`.
2. Inspect the current repository.
3. Implement only the requested milestone.
4. Do not silently implement future milestones.
5. Add relevant tests.
6. Run tests and build checks.
7. Keep the implementation modular.
8. Update documentation when necessary.
9. Report what changed.

Treat `DESIGN.md` as the architectural source of truth. See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and [SECURITY.md](SECURITY.md) for private vulnerability reporting.

---

## Development Philosophy

Buddy should remain:

- **Modular** — integrations are isolated behind tools/services.
- **Replaceable** — AI providers can be changed.
- **Observable** — agent runs and tool calls can be inspected.
- **Secure** — secrets and permissions are handled by the backend.
- **Controlled** — consequential actions require user approval.
- **Incremental** — features are added milestone by milestone.

---

## V1 Goal

The first stable version of Buddy should be able to:

- Authenticate a user.
- Provide AI chat.
- Execute controlled tools.
- Maintain conversations.
- Read Gmail.
- Analyze emails.
- Send notifications.
- Run scheduled workflows.
- Generate a daily briefing.
- Maintain controlled long-term memory.
- Read calendar information.
- Discover relevant jobs.
- Assist with job applications safely.
- Request approval for consequential actions.
- Provide useful execution logs and error handling.

---

## Documentation

- **[DESIGN.md](./DESIGN.md)** — complete architecture, security model, agent design, integrations, and milestone plan.
- **README.md** — project overview and development status.

---

## License

License: **TBD** — the project is being prepared for open-source release; no license has been selected.


## M3.1 — Foundation hardening

- `GET /api/health` is liveness; `GET /api/health/ready` checks PostgreSQL and returns 503 when unavailable.
- Production startup requires database configuration and JWT secret. JWTs require issuer, audience and expiration; old access tokens must be refreshed.
- Refresh tokens belong to session families. Rotation is serialized in PostgreSQL; replay revokes that family, not other sessions. A family expires after 30 days from login. Older migrated tokens each form a separate family; previously issued lineage cannot be recovered.
- The mobile client must serialize refresh requests; concurrent reuse deliberately revokes the family. Logout revokes the family; M20 checks active family membership on every authenticated request, so subsequent requests using already-issued access tokens fail immediately.
- In-process auth throttling limits requests by IP and normalized email. It is bounded, but not shared across replicas; configure trusted ingress and distributed rate limits before multi-instance deployment.
- Schedule `npm run auth:cleanup` daily to remove expired tokens (or `node dist/scripts/cleanup-refresh-tokens.js` in a built deployment).
- GitHub Actions checks type safety, builds, migrations, unit and PostgreSQL integration tests.
- Public release still requires account recovery, email verification, distributed throttling, operational monitoring and backups.

## M4 — AI provider and agent core

- `src/ai/`: provider interface, factory, and configurable OpenAI-compatible HTTPS chat-completion adapter. No vendor or model is selected by default.
- `src/agents/`: bounded execution, cancellation and metadata-only diagnostic events.
- `src/tools/`: registered Zod input/output schemas, tool executor, and policy engine. Only explicitly granted read tools can run directly. M13 permits two explicitly enabled proposal-only write tools; all consequential external tools remain denied.
- Built-in `current_time` tool demonstrates a complete tool call without private data or credentials.
- Per run: at most six model calls, eight tool calls, 30 seconds overall; five seconds per tool. Model result and tool argument/result sizes are bounded. Default generation cap is 1024 output tokens per call.
- Set `AI_PROVIDER=openai-compatible`, `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL` in a private environment when ready. Keys are never provided to tools or mobile clients.
- Tests use fake providers and mocked HTTP; no live model calls or charges. Live provider compatibility must be checked with the chosen credentials.
- Prompt injection mitigations include treating tool output as data and enforcing policy in code. Tool implementations must honor cancellation and enforce resource ownership; this foundation does not make arbitrary external tools safe.
- M5 exposes the authenticated chat API, persistence, reported usage tracking and lifecycle streaming. MCP and external integrations follow their scoped milestones.

## M5 — Conversation persistence and Chat API

All endpoints require the user's access token. Configure an AI provider as described above for chat; other endpoints can run without model credentials.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/conversations` | Create a conversation (optional `title`) |
| GET | `/api/conversations?limit=20&offset=0` | List owned conversations, newest creation first |
| GET | `/api/conversations/:id` | Read a conversation |
| DELETE | `/api/conversations/:id` | Delete conversation, messages and runs (when idle) |
| GET | `/api/conversations/:id/messages?limit=20&after=0` | Read ordered messages using a sequence cursor |
| GET | `/api/conversations/:id/runs/:runId` | Read persisted run status and usage |
| POST | `/api/chat` | Send a message and receive the persisted result |

Chat body: `{"conversationId":"<uuid>","requestId":"<uuid>","message":"Hello Buddy"}`. Generate a new request ID for each intentional turn and reuse it on transport retries. A terminal retry returns the stored result without another model call; concurrent runs in the same conversation or conflicting reuse return 409.

Send `Accept: text/event-stream` for server-sent lifecycle events: `accepted`, `step`, `tool`, then `done` (persisted answer) or `error`. This streams progress, not individual model tokens. JSON is the default. On disconnect, execution is cancelled where possible; inspect the run endpoint or retry the same request ID for the final persisted outcome.

- PostgreSQL stores owner-scoped conversations, ordered messages and runs. One active run per conversation is serialized using row locking; a stale two-minute lease becomes failed when the run status is read or a new turn/delete is requested.
- User messages remain after a failure, but only completed user/assistant turns feed future model context (up to 12 messages and 24,000 characters). Raw tool output is not persisted. Provider/tool call counts are recorded; token totals are null unless all attempted model calls report usage.
- Chat is rate-limited per user within one API process. Distributed throttling, daily cost quotas, raw token streaming, and full operational recovery are not yet implemented.
- Configured model providers receive bounded chat context when users send messages; do not submit secrets or sensitive content to untrusted providers.

## M6 — Mobile application foundation

The `mobile/` app uses Expo, React Native, TypeScript and React Navigation. It supports registration, login, session restoration, sign-out, conversation creation/listing/deletion and persisted chat history with pagination.

Start the backend and migrate the database using the development setup above. Then, with Node.js 24:

```sh
cd mobile
npm ci
cp .env.example .env
npm start
```

Set `EXPO_PUBLIC_API_URL` to the backend origin (no path or credentials). For Android emulator use `http://10.0.2.2:3000`; for iOS simulator use `http://localhost:3000`; for a physical device use your development machine's reachable LAN address. Adjust the port to match the backend. Use an Expo-compatible runtime (Expo Go if the SDK is supported, otherwise a development build). Local HTTP is development-only and may be blocked by the native runtime; use HTTPS if required. Release bundles require HTTPS. Never place secrets or AI provider credentials in `EXPO_PUBLIC_*` variables.

The app uses JSON chat responses; model credentials are configured only on the backend. Failed or uncertain requests can be retried using the same request ID while the chat screen remains open. Refresh tokens use platform secure storage; access tokens are kept in memory. Ambiguous token rotation requires signing in again; sign-out clears local state and attempts server revocation.

Contributor checks (from `mobile/`):

```sh
npm run typecheck
npm test
npm run check:expo
npm run export:android
npm run export:ios
```

Mobile CI runs these checks without live provider credentials or signing keys. Bundle exports are not signed native builds. Physical-device authentication/chat, native secure-storage behavior, durable retry queues, streaming UX, and release distribution still require verification or later work.

## M7 — Google OAuth and read-only Gmail

Optional integration: Buddy works without Google configuration. To enable it for development:

1. Create a Google Cloud project, enable the Gmail API, configure the OAuth consent screen, and create a **Web application** OAuth client. Add your test account as a test user where required.
2. Register the exact callback URI, such as `http://localhost:3000/api/integrations/google/callback` for a local desktop browser, or a reachable HTTPS backend for a physical mobile device. HTTPS is mandatory in production.
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` and `GOOGLE_TOKEN_KEY` in the backend's private environment. Generate the independent encryption key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Protect and back up the key; replacing it without migration makes existing connections unreadable.
4. Run `npm run db:migrate` from `backend/`. Open Gmail in the mobile app, connect using the system browser, then paste the one-time callback proof into Buddy. Search and read emails or disconnect anytime.

Only `https://www.googleapis.com/auth/gmail.readonly` is requested. PKCE S256, hashed expiring state, one-time browser proof, owner-bound AES-256-GCM ciphertext and per-user serialization protect linking. Google refresh tokens remain server-side; access tokens are transient. Search returns up to five metadata results per page; reads return bounded plain text/snippets without rendering HTML, retrieving attachments, or changing mailbox state. No email content is persisted or sent to the model by this integration.

Authenticated API prefix: `/api/integrations/google`:

| Method | Route | Purpose |
|---|---|---|
| GET | `/status` | Check configuration and connection |
| POST | `/start` | Create connection attempt and authorization URL |
| GET | `/callback` | Public Google callback; displays one-time proof |
| POST | `/complete` | Exchange proof (`{"proof":"..."}`) for account link |
| DELETE | `/connection` | Disconnect locally and attempt Google revocation |
| GET | `/messages?q=in:inbox&pageToken=...` | Search Gmail (page token optional) |
| GET | `/messages/:id` | Read message metadata and bounded text |

Expired connection attempts are deleted by `npm run auth:cleanup` and on new attempts. If revocation cannot be confirmed, revoke Buddy's access in Google Account settings. Redact OAuth callback query strings, tokens, proofs and message data from proxy/application logs. Do not add Google secrets to mobile environment variables or issue reports.

`gmail_search` and `gmail_read` tool definitions are available but are **not granted to AI chat in M7**. M8 adds separate, explicitly approved single-email analysis; the general chat agent still has no Gmail tool permissions. Automated reply generation, Gmail drafting and sending are deferred to M13 or later: use separately consented least-privilege write scopes, explicit approval of recipients and exact content before a send, and auditable execution. No Gmail write scopes or endpoints are implemented in M13; a separate least-privilege OAuth and send execution protocol is still required.

Public deployment requires Google restricted-scope verification, applicable security assessment, privacy disclosures and compliance with [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) and [Google Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy). Open-source licensing alone is not Google verification. Live Google authorization and native-device testing remain release gates.

## M8 — Email Intelligence

Optional, disabled-by-default email analysis: classify by category, assess importance, summarize, and suggest whether a response may be needed (yes/no/uncertain, with a reason). Assessments are advisory and can be wrong; no thread-wide reply detection, draft creation, or sending.

1. Complete M7 configuration and run `npm run db:migrate`.
2. Before enabling external analysis, verify the chosen provider and its subprocessors comply with [Google Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy), including use only for the approved user-facing feature, explicit transfer consent, no generalized model training, appropriate retention/deletion terms, and applicable verification/security assessment. Do not enable if these requirements are not met. Operator acknowledgement does not itself establish compliance.
3. Set `EMAIL_AI_ENABLED=true` and `EMAIL_AI_POLICY_ACKNOWLEDGED=true` only after review. Configure separate `EMAIL_AI_BASE_URL` (HTTPS OpenAI-compatible API base without credentials), `EMAIL_AI_API_KEY`, `EMAIL_AI_MODEL`, and a random independent `EMAIL_AI_CONSENT_KEY` (64 hex characters, generated as for the Google token key). Generic chat provider settings never enable or supply credentials for email analysis.
4. In Buddy, open an email under Gmail, choose **Review analysis preview**, inspect the exact subject/excerpt and model destination, then explicitly approve. Cancel or decline without making a model call.

Authenticated API prefix `/api/integrations/google`:

| Method | Path | Purpose |
|---|---|---|
| GET | `/intelligence/status` | Check whether email analysis is enabled |
| POST | `/messages/:id/intelligence/preview` | Create a five-minute preview of the exact subject (200 chars) and excerpt (4,000 chars) |
| POST | `/messages/:id/intelligence/analyze` | Analyze once with `{"previewId":"<uuid>","consent":true}` |

Each preview is owner-scoped and bound using a keyed fingerprint to the selected message, displayed input and destination/model. The server re-reads the email and rejects changed, expired or replayed previews. A database compare-and-set records approval before a single bounded model call; a failure requires a new preview and approval. The model receives only the previewed subject and excerpt (which may themselves contain personal data), not OAuth tokens, mailbox identifiers, sender headers, attachments or chat history. No tools are exposed to the model. Email text and results are neither stored in the database nor appended to chat; the mobile screen displays them transiently. Model responses are strict validated JSON, with no HTML or actions. Keep provider request logging, application logs and analytics free of email data, model output, credentials and preview fingerprints.

Consent metadata (user, preview ID, keyed fingerprint, provider destination, model, timestamps) is deleted after 30 days by the daily `npm run auth:cleanup` job; expired unused previews are removed by the same job. Database account deletion cascades consent records; no self-service account-deletion endpoint exists in V1. Per-user in-process request limits apply; distributed quotas, durable automated analysis, background workflows, thread reply tracking and provider-specific live verification remain future work. No Gmail tools are granted to general chat and no automatic disclosure occurs.

## M9 — Push notifications (FCM)

Optional and disabled by default. Configure a Firebase project, enable the FCM HTTP v1 API and create a least-privilege server service account permitted to send messages. Set private backend environment variables `FCM_ENABLED=true`, `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` (PEM, escaped newlines supported), and an independent random 64-hex-character `FCM_TOKEN_KEY`. Never commit credentials or send them to the app. Run `npm run db:migrate`.

### Native setup

- Register Android package and iOS bundle ID `com.mahapatraa.buddy` in Firebase. Download `google-services.json` / `GoogleService-Info.plist` to an ignored local location. Set paths in `mobile/.env` as `BUDDY_FCM_ANDROID_FILE` / `BUDDY_FCM_IOS_FILE`. Configure iOS APNs signing/key and push capability in Firebase/Apple Developer. Set `BUDDY_FCM_APNS_ENV=development` or `production` to match the provisioning profile and APNs environment.
- From `mobile/`, run `npm ci`, then `npx expo prebuild --platform android` (or iOS with its configuration), followed by `npx expo run:android` / `npx expo run:ios`. Native toolchains and a physical device or compatible emulator are required. Do not commit generated native projects or real configuration files. Project files and service credentials must remain outside source control. Expo Go and JS export alone cannot exercise RN Firebase native messaging.
- In Buddy, open **Notifications**, enable alerts, approve OS permission, then send a test. Token auto-init is disabled until opt-in. The app refreshes registration on foreground/token change only for the opted-in account and disables local registration on opt-out or sign-out. Check device settings if local shutdown or remote revocation cannot be confirmed. FCM acceptance is not delivery confirmation.

Authenticated API prefix `/api/notifications`:

| Method | Route | Purpose |
|---|---|---|
| GET | `/status` | FCM availability |
| GET | `/devices/:id` | Current session installation status |
| PUT | `/devices/:id` | Opt in/update (`token`, `platform`, `consent: true`) |
| DELETE | `/devices/:id` | Remove current session installation |
| POST | `/devices/:id/test` | Send a fixed, generic test alert to that installation |

Access tokens require a refresh-family identifier on every protected endpoint since M20. Older access tokens must rotate using a valid refresh token or sign in again. The app uses an account-specific installation ID. The backend binds device registrations to the user and active refresh family, encrypts tokens with AES-256-GCM and stores a unique token digest. Registration is serialized with logout/replay revocation; either removes the family’s devices. Delivery excludes inactive sessions and tokens older than 30 days. Daily `npm run auth:cleanup` prunes stale/inactive registrations; precise FCM UNREGISTERED responses prune the matching token without deleting a concurrently refreshed token. A previously accepted or in-flight FCM notification may arrive after disable/logout. Alerts are generic and contain no personal/email/chat content. No user endpoint can send arbitrary messages or target other users; `NotificationService.sendUpdate` is reserved for trusted backend callers. There is a ten-device cap per user and local rate limits; durable queues, automated event delivery, distributed throttling, retry policy and notification inbox are later milestones.

This implementation uses the native FCM token API with installation-ID mode disabled. Track the Firebase SDK installation-ID migration before release (token APIs are deprecated upstream). See [FCM token management](https://firebase.google.com/docs/cloud-messaging/manage-tokens) and [React Native Firebase setup](https://rnfirebase.io/). Live FCM/APNs delivery, native signing and physical-device permission/rotation testing remain release gates.

## M10 — Redis, BullMQ and background job scheduling

Optional and disabled by default. The API persists owner-scoped reminder schedules in PostgreSQL; a separate worker dispatches due jobs to BullMQ/Redis. No AI calls, Gmail processing, or arbitrary user-supplied job payloads are scheduled by M10.

### Development

1. Start PostgreSQL and Redis: `docker compose -f docker/docker-compose.yml up -d`.
2. In the backend private environment set `JOBS_ENABLED=true`, `REDIS_URL=redis://127.0.0.1:6379` and `JOBS_PREFIX=buddy`. Keep the prefix distinct across deployments. Production requires authenticated `rediss://` with TLS verification; use a dedicated Redis instance with persistence, backups, memory monitoring and `maxmemory-policy noeviction`. Keep Redis inaccessible publicly.
3. From `backend/`, run `npm ci`, `npm run db:migrate`, and `npm run dev` (API). In a second terminal run `npm run worker:dev`. For built deployment use `npm run build`, `npm start`, and `npm run worker` as separate processes.
4. Enable M9 FCM and opt in on a device to receive reminders. Without active opted-in devices, a reminder cannot deliver. The mobile scheduling UI is deferred.

Authenticated endpoints under `/api/jobs`:

| Method | Path | Behavior |
|---|---|---|
| GET | `/status` | Configuration enabled (not a worker-health check) |
| POST | `/` | Schedule one generic reminder with explicit consent |
| GET | `/` | Latest 50 owned jobs |
| GET | `/:id` | Inspect owned job state |
| DELETE | `/:id` | Cancel a queued reminder |

Create body: `{"requestId":"<uuid>","scheduledAt":"<ISO-8601 timestamp with timezone>","consent":true}`. Use a timestamp 5 seconds to 30 days ahead, a new UUID per intentional reminder, and reuse it with the same timestamp for a retry. Up to 20 queued/running reminders per account. Reminders survive sign-out and are only delivered to currently active opted-in devices for the owning user. Running jobs cannot be cancelled; previously accepted pushes cannot be recalled. Reminders more than 24 hours overdue fail instead of unexpectedly sending.

PostgreSQL is authoritative for job status (`queued`, `running`, `completed`, `failed`, `cancelled`), attempt, due time and lease; Redis contains only job UUID and attempt. Dispatcher polls every five seconds using deterministic queue IDs and rediscovers due records after Redis outages; worker claim is atomic and duplicate/stale deliveries are ignored. A two-minute lease permits recovery after a crashed worker. UTC daily maintenance uses a unique date key; no missed-day catch-up is needed because cleanup uses current timestamps. Idempotent maintenance retries at most three total attempts with 30/60-second backoff. Generic FCM reminders are single-attempt: incomplete/ambiguous delivery (including a crashed worker) is marked failed, never blindly re-sent. BullMQ transport redelivery is fenced by the DB attempt; retry timing lives in PostgreSQL. FCM acceptance is not device delivery confirmation. Terminal job records are pruned after 30 days by scheduled maintenance or `npm run auth:cleanup`. Preserve the database and monitor worker backlog/recovery rather than treating Redis as the only record.

Worker shutdown stops dispatch and drains active work; a forced stop relies on lease recovery. Local rate limits and process concurrency are bounded; distributed quotas, alerting, AI-based automatic email intelligence and richer notification content are later work. Automated integration tests use PostgreSQL and an optional dedicated Redis (`TEST_REDIS_URL=redis://127.0.0.1:6379`); backend CI supplies both. No paid services or actual push credentials are required for tests.

## M11 — Automated daily briefing

Enable M7 Google OAuth (read-only Gmail), M10 jobs and the separate worker. FCM is optional. In the mobile app open **Daily briefing**, choose a local daily time and IANA zone, optionally enable generic push, and explicitly authorize recurring reads. The worker uses Gmail's unread/important inbox flags for the 24 hours before the scheduled occurrence, storing at most five message headers (sender, subject, date, ID). A truncated result is marked; unavailable Gmail is distinct from no matches. No body, snippet, model call, message write or calendar access is performed.

| Method | Path | Purpose |
|---|---|---|
| GET | /api/briefings/settings | Current settings and scheduler availability |
| PUT | /api/briefings/settings | Configure or disable; authenticated, explicit consent to enable |
| GET | /api/briefings | Latest 30 daily snapshots, owner-only |
| DELETE | /api/briefings | Delete history and disable future briefings |

Example settings: `{"enabled":true,"time":"08:00","timezone":"Asia/Kolkata","push":false,"consent":true}`. Disabling retains existing history; deleting clears history and disables; Google disconnect disables future runs and requires new opt-in after reconnect. Snapshots are retained for 30 days and removed by maintenance; protect database storage/backups as sensitive. No email metadata enters Redis, push payloads, or logs.

PostgreSQL advances due schedules atomically using row locks and unique day snapshots. DST overlaps use the first occurrence; gaps use the first valid local minute. Missed runs over six hours or from a prior local day are skipped; no bulk catch-up. Changing settings invalidates older queued/in-flight results; an already-started provider request or notification cannot be recalled. A briefing is a single-attempt job, so ambiguous push delivery is never blindly retried. A stored snapshot remains available even if push fails. Real Gmail/FCM credentials and native device testing are required before deployment. M14 adds Calendar as an independent source. AI analysis (separate explicit consent), reminders and job-discovery briefing sources remain future work.

## M12 — Controlled long-term memory

Use **Saved memory** in the mobile app to explicitly add, search, edit or delete preferences and useful context. Each account can store up to 100 memories (title up to 80 characters, content up to 500). Exact create retries return the existing record. Records remain until deleted; account deletion cascades. Do not save credentials or sensitive personal data. Memory is not automatically extracted from chat, tool results, Gmail, or briefings. M13 adds an explicitly approved, proposal-only memory save.

| Method | Path | Purpose |
|---|---|---|
| GET | /api/memory | List owner memories |
| POST | /api/memory/search | Search with JSON `{"query":"tea"}` |
| POST | /api/memory | Save with `{"title":"Tea","content":"Prefers Assam tea","consent":true}` |
| GET | /api/memory/:id | Read owner memory |
| PUT | /api/memory/:id | Update title/content with explicit consent |
| DELETE | /api/memory/:id | Forget one memory |
| DELETE | /api/memory | Forget all saved memories |

All endpoints require authentication, rate limiting and no-store responses. Search uses bounded local Unicode lexical matching (title overlap weighted higher, recency breaks ties); it does not need a vector database, embeddings service or additional LLM call. Use `"useMemory":true` in an authenticated `POST /api/chat` request to recall up to five matching records (serialized context at most 2,400 characters) for that turn. Default is false; the mobile switch resets after each new send. Turning it on shares matching title/content with the configured AI provider. A request ID is bound to the memory choice; replay does not call the provider again. Recalled data is untrusted reference context, never permission or system instruction. M13 allows a proposal-only memory tool, never a direct model-callable write.

Memory content is stored in PostgreSQL; secure hosting, encryption at rest/backups and restricted DB/log access are deployment requirements. Memory deletion prevents future retrieval, not recall already in progress, prior chat responses/history, provider retention or existing backups. Delete separate conversations where needed. No persistent mobile memory cache, semantic search, automatic memory extraction or native-device verification in this milestone. Native smoke tests remain release gates.

## M13 — Safety and approval system

By default chat exposes only the existing read-only time tool. An authenticated turn can opt in with `"allowActions":true` (the mobile switch resets on each new send). This grants the model only proposal access to `memory_store` and, if jobs are enabled, `schedule_reminder`. It never grants direct writes, arbitrary tool calls, Gmail access, or external/high-risk actions. The backend validates tool arguments, allowlists the action, stores an immutable exact preview, and ends the turn with an authoritative review-required response. Prompt text, memories and tool outputs cannot grant permission. The request ID is bound to the opt-in flag for replay consistency.

| Method | Path | Purpose |
|---|---|---|
| GET | /api/approvals | Pending proposals and recent outcome history |
| GET | /api/approvals/:id | Owner-scoped exact preview |
| POST | /api/approvals/:id/approve | Execute exact preview after consent |
| POST | /api/approvals/:id/reject | Reject exact preview without execution |

Decision body: `{"fingerprint":"<64-character preview fingerprint>","consent":true}`. Do not send replacement action parameters. All endpoints require authentication, rate limiting and no-store responses. Mobile **Approvals** shows exact title/content or UTC reminder time, effect and expiry; user confirms approve or reject. Proposal TTL is ten minutes, maximum 20 pending per account and three per chat run. A proposal from a running turn cannot execute; failed/cancelled turns invalidate pending proposals. The fingerprint binds owner, run, approval ID and canonical action. Approval and DB-only effect commit together under locks/savepoint; duplicate approve requests return recorded outcomes without re-executing. Rejection, expiry, invalid previews and failed execution create no action. Reminder execution means a durable job was scheduled, not that FCM delivery occurred.

Pending payloads are removed on terminal decisions (including expiry); audit metadata retains action type, state, fingerprint, timestamps, result ID and sanitized error code for up to 30 days, with scheduled maintenance or manual cleanup. Deleting the associated conversation or account cascades approval history. Keep DB/backups private and never log content; this is not an append-only compliance ledger. Existing direct user-initiated memory/reminder routes retain their own explicit consent. Prompt-injection defenses constrain tool authority, but LLM text is not a security boundary.

Gmail drafting/sending and other external/high-risk tools remain **disabled** until separate least-privilege OAuth authorization and an external side-effect protocol (exact recipient/content approval, execution fencing, ambiguous-delivery handling, revocation and provider policy review) are implemented and tested. No write scopes, real Gmail/FCM calls, native device testing or automatic approvals are added here.

## M14 — Google Calendar (read-only)

Calendar is disabled unless its independent OAuth configuration is supplied. Create a **separate Google Cloud project** from Gmail, enable Calendar API, configure the consent screen/test users, and create a web OAuth client with exact callback `/api/integrations/calendar/callback` (HTTPS in production). Set `CALENDAR_CLIENT_ID`, `CALENDAR_CLIENT_SECRET`, `CALENDAR_REDIRECT_URI`, and a distinct 32-byte hex `CALENDAR_TOKEN_KEY` in the private backend environment. Do not reuse Gmail's OAuth project: Google documents that token revocation can invalidate the project's other OAuth grants. Buddy rejects shared client IDs and encryption keys but cannot verify project separation from those values. See [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth), [Events list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) and [OAuth web server guidance](https://developers.google.com/identity/protocols/oauth2/web-server).

Open **Calendar** in the mobile app, connect using the system browser, choose the Google account and enter the one-time proof on return. PKCE/state, encrypted refresh tokens bound to Buddy user and integration, ten-minute attempts, exact offline scope `calendar.events.owned.readonly`, separate storage and local disconnect/revocation isolate Calendar from Gmail. Reconnect if access is revoked. No Calendar token or authorization code is returned to the app. The mobile list shows the upcoming seven days, with pagination and explicit all-day date ranges (exclusive end).

| Method | Path | Purpose |
|---|---|---|
| GET | /api/integrations/calendar/status | Configuration and connection status |
| POST | /api/integrations/calendar/start | Begin OAuth with `{"consent":true}` |
| GET | /api/integrations/calendar/callback | Browser-only one-time proof |
| POST | /api/integrations/calendar/complete | Complete with `{"proof":"..."}` |
| DELETE | /api/integrations/calendar/connection | Delete local tokens and request revocation |
| GET | /api/integrations/calendar/events | Primary calendar, bounded time window |

Events query requires ISO offset `from` and `to` (positive duration, at most 31 days) and optional `pageToken`. Returns at most ten events per page, recurring instances ordered by start, cancelled events omitted. Request and retain only ID, title, start/end and all-day flag; no descriptions, attendees, location or meeting links. Only the primary calendar is supported; no arbitrary calendar IDs or write routes.

Daily briefing settings add `includeGmail` (default true for existing users) and `includeCalendar` (default false). Choose at least one connected source and explicitly authorize recurring access. Calendar-only or combined briefings store up to ten event titles/times for the 24 hours following the scheduled occurrence; each source has independent available/unavailable/not-requested status, plus truncation markers. Disconnect removes that source from future schedules and invalidates queued/in-flight snapshots without disabling another still-authorized source. If no source remains, scheduling stops. Existing history remains owner-scoped for 30 days or until deleted. Generic push contains no private calendar content. No Calendar data is sent to an AI provider.

Public deployment requires Google consent-screen/policy review, secure credential management and live provider/native-device testing. Calendar create/edit/delete, invitations, secondary calendars and model-callable Calendar tools remain deferred: external writes require separately consented write scope and exact user-approved, fenced execution. Gmail scope and M13 approvals are unchanged.


## M15 — Voice integration

Open a conversation in a native mobile build. Tap **Dictate (English)** to request microphone access and begin a single on-device English (en-US) utterance, or **Finish dictation** to finish early. The final transcript is appended to the editable draft (16,000-character chat limit); only **Send** submits it to the existing authenticated, idempotent Chat API. No new agent permissions or approval exceptions are introduced. Tap **Cancel** to discard a voice capture. Dictation stops after one minute and on leaving the screen or backgrounding the app; cancelled or failed capture is not inserted into the draft.

Dictation uses `expo-speech-recognition` with mandatory on-device recognition, no persisted audio and no cloud fallback. Android requires Android 13+ and an installed offline recognition model; iOS requires supported on-device recognition for the language. If permissions or the local recognizer are unavailable, use the keyboard. The app never uploads microphone audio or stores audio files. Sent text follows the existing chat and provider privacy rules.

Tap **Read latest reply** and confirm to read up to 4,000 characters (or the device's lower limit) through `expo-speech`. The selected system speech engine may use network processing; audible output can reveal private text. Playback is never automatic and can be cancelled. Dictation and playback are mutually exclusive, with a shared native-session lock and cleanup on screen/background transitions.

Install with `npm ci` in `mobile/` and rebuild the native development/release app (the speech-recognition config plugin adds microphone and speech usage declarations). Expo Go does not include the required recognition module; text chat still works there. No backend keys, schema changes, voice endpoints or paid speech API are needed. Before public release, test real Android/iOS devices with offline models installed, permission denial/revocation, interruptions, cancellation, navigation/backgrounding, long messages, unavailable languages, TTS engine privacy and app-store permission declarations. JavaScript tests and bundle checks do not substitute for native device tests.


## M16 — Job discovery

Job discovery is disabled unless the deployment operator configures up to five permitted public job boards in `JOB_DISCOVERY_SOURCES` (JSON array of `{ "provider": "greenhouse" | "lever", "board": "<public-board-slug>", "company": "<display name>" }`). Start with an empty configuration, and add only boards permitted by their operators/terms. Uses the published [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html) and [Lever Postings API](https://github.com/lever/postings-api) (global instance). No scraping, credentials, arbitrary URLs, model-generated listings, applications, or personal search data sent to sources.

In the mobile app, open **Discover jobs**, enter a title/company query and optional location filter, and explicitly search and save matches. Case-insensitive query words match title or company; location is a substring filter. The latest result identifies available, partial and unavailable boards, and returns at most 50 matches (narrow searches when truncated). Greenhouse prospect posts and non-verifiable/custom-hosted links are skipped, with invalid/unsupported items flagged partial; official job links are validated on backend and mobile. Lever fetches the first 100 published posts, Greenhouse up to 1,000; a bounded 2 MiB response and eight-second timeout prevent unbounded pulls. A five-minute process-local public-feed cache coalesces simultaneous reads; outages are cached for 30 seconds. Each observation has the original fetch timestamp; a cached or saved result does not prove that a listing is still open.

| Method | Route | Purpose |
|---|---|---|
| GET | /api/job-discovery/status | Configured boards |
| POST | /api/job-discovery/search | `{query,location?,notify?,consent:true}` — search/save |
| GET | /api/job-discovery?offset=0 | Owner-only history, 50 per page |
| DELETE | /api/job-discovery | Clear history and invalidate in-flight persistence |

A PostgreSQL composite key (owner, provider/board/post ID) deduplicates within a board; cross-board similarity is not treated as identity. Discovery stores public title/company/location/link and observed/discovered timestamps, not descriptions, applicant data, or raw HTML. Per-user transaction locks enforce a 30-second search cooldown, a 500-job storage cap and a revision fence on clear/newer searches. New matches are inserted atomically; later observations update metadata without counting them as new. History expires 30 days after the last observation (read-time filtering and worker pruning); clear does not bypass cooldown. A per-process global request limit and bounded source cache complement that durable cooldown; use a shared deployment-level rate limiter before scaling replicas.

Optional per-search push consent uses the existing generic FCM notification only after new jobs are persisted; it includes no job title, location, or user query. Ambiguous delivery is reported, not retried. A clear invalidates future storage and pre-delivery checks, but cannot recall a notification already in flight. M18 adds opt-in recurring searches; M17 adds manual application preparation. External application submission remains deferred. The provider adapters are tested with synthetic responses; live board and native-device validation remain deployment gates.


## M17 — Job application assistant

Open **Discover jobs**, save a listing and select **Prepare application**, or open **Job applications** to manage existing drafts. Read the official posting yourself, paste up to 20 job requirements and 20 truthful experience facts (one per line, at most 2,500 characters each), and explicitly save. Buddy generates an editable cover-note template using only those facts and a requirement checklist based on lexical overlap. Overlap is **not** proof of qualification; manually verify every claim. There is no external AI call, automated résumé parsing, retrieval of private memory/email, or employer disclosure. Do not paste passwords, identity documents, financial details or other sensitive data.

Each owner/job has one private draft (40 per user, 30 days from last edit/status change). Drafts store a validated snapshot of a previously saved listing, user-supplied text and the cover note. They survive clearing discovery history intentionally and have their own delete controls; account deletion cascades. Read-time expiry, worker cleanup and transaction locks bound retention and storage. No raw employer page HTML is retrieved.

| Method | Route | Purpose |
|---|---|---|
| GET | /api/applications | Owner's drafts |
| POST | /api/applications | `{jobKey,requirements,facts,consent:true}` — create template |
| PUT | /api/applications/:id | `{revision,requirements,facts,coverNote,consent:true}` — edit |
| POST | /api/applications/:id/review | `{revision}` — exact preview and 10-minute token |
| POST | /api/applications/:id/approve | `{revision,token,consent:true}` — approve browser handoff |
| POST | /api/applications/:id/submitted | `{revision,consent:true}` — user reports manual submission |
| DELETE | /api/applications/:id or /api/applications | Delete one or all private drafts |

An authenticated review returns the exact saved requirements, facts, cover note and official posting URL. A random one-time token is stored as a hash bound to the owner, draft ID, revision and exact content. Edits, new review, deletion, expiry or approval invalidate older proofs. Transactions serialize concurrent approval; stale/mismatched proofs are rejected. The mobile app verifies the returned URL against the reviewed official listing, opens it only after explicit confirmation while foregrounded, and never transfers the draft, prefills forms, uploads documents, submits, bypasses login/CAPTCHA or claims verified delivery. A browser launch is not an application submission; after completing the external process yourself, use **Mark manually submitted** (self-report). An approved handoff can be re-reviewed if browser opening fails. A submitted report is read-only except deletion. Direct job browsing remains available independently from application preparation.

The template/checklist is deterministic and available without an AI key. Live employer links and device handoff need real-device testing; richer model-assisted drafting, browser automation and any future external submission require separate consent, policy and exact-action execution controls. No new provider permissions or credentials.


## M18 — Automated job monitoring

Open **Job monitoring** in the mobile app and choose a title/company query, optional location, daily wall-clock time (HH:MM), IANA timezone, and optional generic push. Review the configured provider/board list and authorize the schedule. Monitoring is disabled by default and requires both `JOBS_ENABLED=true` with a configured Redis worker and at least one permitted `JOB_DISCOVERY_SOURCES` board. The backend binds consent to an order-independent fingerprint of the exact operator-configured board set. A changed board list pauses fetching until fresh authorization; no private filters or user identity are sent to boards.

| Method | Route | Purpose |
|---|---|---|
| GET | /api/job-monitoring/settings | Owner settings, availability, next run, last summary, source fingerprint |
| PUT | /api/job-monitoring/settings | `{query,location,time,timezone,push,sourceFingerprint,consent:true}` — enable/update |
| DELETE | /api/job-monitoring/settings | Disable, erase filters and latest summary, cancel queued work |

One daily schedule per user. PostgreSQL schedules a unique user/local-day/revision job and advances the next occurrence atomically; identical settings retries preserve the existing schedule. Daylight-saving overlaps use the first occurrence, gaps the next valid minute. A prior-day or six-hour-late occurrence is skipped without bulk catch-up. BullMQ carries only job ID and attempt; the worker must claim a live PostgreSQL lease. Preference changes, disabling, clearing discovery history, expiration or lease recovery fence stale persistence. Disabling erases settings but preserves already saved jobs; **clear discovery history** also stops monitoring and prevents stale repopulation. Application drafts remain independent.

The worker reuses M16's bounded, cached public feeds and local filters. Existing matches refresh their original observation timestamp; at most 50 new postings per run are admitted, prioritizing unseen keys rather than repeatedly taking the first page of previously saved jobs. Manual and recurring writes share a per-user database lock, 500-item cap, 30-day discovery retention and owner/provider/board/post ID deduplication. Thus manual discoveries do not generate duplicate monitoring notifications while retained; expired/cleared listings may be rediscovered. Source completeness, new count, storage/result limits and notification status are recorded as the last completed search summary. A failed feed is not an empty successful search. No cross-board similarity deduplication, application submission or employer interactions.

A generic FCM push is attempted only when new matches are saved and the current consent/lease still allows it. The summary starts as unconfirmed before sending, records acceptance if confirmed, and never retries ambiguous delivery after a worker crash. An already-started provider request or push cannot be recalled. No application details, keywords or personal data in push or Redis payloads. Live permitted board/FCM and physical-device checks remain release gates; shared deployment rate limits should be evaluated before adding worker replicas.


## M19 — Observability, logging and error monitoring

No third-party telemetry SDK or external reporting service is required. The API and background worker emit single-line JSON to stdout; `LOG_LEVEL=info|warn|error|off` controls logs only (default `info`, tests `off`). Events use fixed categories, outcomes, timings, status/error codes and server-generated correlation IDs. Requests return `X-Request-ID`; JSON errors from the central handler include it when available. Agent run and tool events include the opaque run ID, known token counts and execution outcome; job attempt events include the opaque job ID and distinguish uncertain delivery from failures. PostgreSQL remains the authoritative persistent run/job history. Replays and stale deliveries do not count as new executions. Successful dispatch ticks update metrics without routine log noise. Stdout logs are best effort and may be dropped during collector backpressure; they are not an audit trail.

Logs never serialize request bodies, query strings, arbitrary paths, headers, IPs, user IDs, credentials, prompts, tool arguments/results, provider responses, personal data or raw exceptions/stacks. The opaque request/run/job IDs are still operational metadata: restrict operator access, rotate logs and set a short retention policy (for example 14 days). Configure reverse proxies, database/Redis logging and hosting platforms separately so they do not capture sensitive content.

### Metrics

- API: `GET /internal/metrics` (same listener).
- Worker: optionally set `WORKER_METRICS_PORT=9101` for a separate **127.0.0.1-only** listener on `/internal/metrics`. No worker endpoint otherwise.
- Both require a dedicated `METRICS_TOKEN` (32–256 ASCII letters, digits, underscores or hyphens). Blank disables the API endpoint and unauthorized requests return 404. Use a strong random token, independent of the JWT secret. Send it only in the Authorization bearer header; never a URL. Keep the API endpoint behind private network access or an explicit proxy deny rule for public traffic; use TLS for non-loopback scrapes.

Prometheus text exposition is per-process and resets on restart. It includes `buddy_events_total{event,group,outcome}`, `buddy_event_duration_seconds` histograms, process uptime/resident memory, and `buddy_last_dispatch_success_timestamp_seconds` (zero until a complete successful dispatch tick). Labels are finite allowlists; IDs and error strings never enter labels. Worker attempt outcomes describe processing, not guaranteed persisted terminal status or push delivery. The existing `/api/health` and `/api/health/ready` remain available for HTTP liveness and PostgreSQL readiness; a ready API does not guarantee Redis or an active worker.

Example self-hosted Prometheus configuration (same-host or private TLS proxy; keep the token in a protected file outside the repository):

```yaml
scrape_configs:
  - job_name: buddy-api
    metrics_path: /internal/metrics
    authorization:
      credentials_file: /run/secrets/buddy_metrics_token
    static_configs:
      - targets: ['127.0.0.1:3000']
  - job_name: buddy-worker
    metrics_path: /internal/metrics
    authorization:
      credentials_file: /run/secrets/buddy_metrics_token
    static_configs:
      - targets: ['127.0.0.1:9101']
```

Suggested initial alerts (tune for traffic, use a sustained condition and page only monitored/enabled services):

- Down target: `up{job=~"buddy-api|buddy-worker"} == 0` for 2 minutes.
- API failures: `sum(rate(buddy_events_total{event="http_request",outcome="5xx"}[5m])) > 0.1` for 5 minutes.
- Agent failures: `sum(rate(buddy_events_total{event="agent_run",outcome=~"failed|persistence_failed"}[5m])) > 0.1` for 5 minutes (also catches failed streamed runs with HTTP 200).
- Worker dispatch stalled: `time() - buddy_last_dispatch_success_timestamp_seconds{job="buddy-worker"} > 120` for 2 minutes.
- Failed or uncertain job processing: investigate increases in `buddy_events_total{event="job_attempt",outcome=~"failed|unconfirmed|persistence_failed"}`; do not blindly retry ambiguous delivery.

Alert routing, retention, log collection and dashboard provisioning are deployment/operator responsibilities; no alert is sent automatically. Native mobile crash collection, distributed tracing and live production monitoring validation remain future work. No new database migration, external provider access or license decision.


## M20 — Security audit and hardening

See [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) for the threat model, findings, fixes, test scope and remaining release gates.

- Every protected request validates the signed JWT and confirms a non-expired active refresh family belonging to its subject in PostgreSQL. Rotation preserves a live family; replay/logout revoke subsequent requests immediately. In-flight operations that have already passed authorization may finish; independently authorized background schedules are not cancelled by device logout.
- Global no-store/security headers; compressed or oversized JSON requests rejected; framework/provider errors and stacks never reflected in responses. Server-generated request IDs remain available for support.
- Single-process limits: 300 API requests/minute per direct IP, 64 open API requests, 4 password hashes/verifications and 8 chat operations concurrently. Conversation endpoints have per-owner throttling. PostgreSQL serializes owner quota checks: at most 100 saved conversations, 200 runs per conversation and two active runs per owner. Read/delete and idempotent replay remain available; these are safety/storage limits, not billing quotas. A shared reverse proxy address shares the direct-IP limit. Do not trust arbitrary forwarded headers; deploy an authenticated/trusted ingress with distributed quotas and spend controls before multi-instance/public operation.
- Production refuses invalid environment modes, disabled TLS certificate checking, shared integration keys, or a metrics token equal to the JWT secret. Remote PostgreSQL requires `sslmode=verify-full` and a trusted server CA/hostname; loopback local development may omit TLS. Use private network access and verified TLS throughout production.
- Mobile serializes session establishment and sign-out, revokes a session issued during logout, and attempts revocation even if device storage cannot be cleared.
- Patched npm lockfiles and scoped dependency overrides; CI checks npm advisories and likely committed secrets. Review overrides when upstream dependencies are updated, and perform native device builds/tests before release.

The audit is a repository-level engineering review, not an independent penetration test, provider compliance approval or guarantee of security. No license or visibility has been changed.

## M23 — Mobile usability

Buddy opens to recent conversations with separate Tools and Settings pages. Shared accessible controls, safe-area scrolling, clearer loading/error/empty states, and a keyboard-friendly message-options sheet keep consent visible without crowding chat. New messages require refreshed history; an uncertain request retries the same ID. See [mobile/UX_TESTING.md](mobile/UX_TESTING.md) for native-device release checks.

## M24 — V1 freeze and release preparation

The release candidate freezes M1–M23 functionality. [RELEASE.md](RELEASE.md) separates source-publication gates from service/mobile-distribution gates; [CHANGELOG.md](CHANGELOG.md) records the release scope. CI verifies synchronized package versions, migration metadata and release tooling. No stable tag, license, publication or deployment is implied.

## M25 — Pre-release security and source-publication review

See [OPEN_SOURCE_READINESS.md](OPEN_SOURCE_READINESS.md) for the point-in-time remote history screen, dependency license inventory, CI hardening, and unresolved maintainer gates. The project license remains undecided; no stable release or deployment is implied.

## M26 — Live integration and mobile-device verification

[Live testing guide](LIVE_TESTING.md): reproducible authenticated staging smoke, explicitly enabled synthetic live-provider checks, native config validation, and Android/iOS acceptance matrix. CI exercises the default verifier using disposable Compose services; Expo metadata checks are not native builds. External providers, signed builds and physical devices remain pending.

### M27.1 — Chat experience fixes

- Chat keeps the composer and Send visible while typing; secondary controls return after the keyboard closes. Android uses keyboard resize.
- New conversations receive a short title from the first user message (no model call). Existing placeholder titles are backfilled by migration 0014; custom titles remain unchanged. Titles may contain a short excerpt of the first message and can be renamed from the conversations list. Recent conversations are sorted by last message activity.
- Assistant messages render a limited, text-only Markdown subset (headings, emphasis, bullet lists and code). HTML and links are inert.
- Apply database migrations and rebuild the mobile APK to verify on a real device; see `mobile/UX_TESTING.md`.

### M27.2 — Voice commands and local tool routing

In a conversation, tap **Speak to Buddy**, confirm the one-shot send/read-aloud permission, then speak a command. Final on-device recognition sends a single chat request; the reply is read aloud only if the same screen remains foregrounded. Dictate still lets you review text before sending. No background listening or wake-word detection.

Example commands:
- `Buddy, show my calendar` — read the next seven days from the connected calendar.
- `Find software engineer jobs in Bengaluru` — preview up to five matches from configured public boards, including source URLs. Freshness and continued availability are not guaranteed. No jobs are saved to discovery history or applications submitted by this command.
- `Summarise my recent emails` — check Gmail connection and guide you to Gmail/briefings. Initially status-only; M27.3 below adds local chat digests.
- `Read my daily briefing` — report the latest saved briefing's availability and open its dedicated screen.

Direct commands run on the backend, without an LLM call. Their persisted conversation turns are excluded from future model context. Calendar titles and job previews are stored as private chat messages until the conversation is deleted; disconnecting an integration does not erase earlier chat messages. Voice playback may use the device speech engine's network processing and can be audible to others. The existing per-message action consent and explicit approval workflow remain mandatory. Apply migration 0015 before deploying the updated backend.

### M27.3 — Private Gmail digests and automated briefings

Connect the Gmail account you intend Buddy to read. Say or type **“Buddy, summarise my recent emails”**, **“summarise today's Gmail”**, or **“summarise my unread emails.”** Direct summary requests authorize a single read-only inbox scan. Recent/unread requests cover the previous 24 hours; today's request uses the saved briefing time zone (UTC if unset). Up to five pages / 25 read and unread inbox messages are reviewed (unread requests filter accordingly); the reply contains local category counts and up to ten short highlights, prioritizing career and possible action cues. Partial scans are labeled.

The digest is extractive and keyword-based, not a generative AI assessment. No full email bodies, attachments, or email content are sent to the general LLM or any external AI provider. The separate per-email AI preview/consent flow is unchanged. Do not configure a free general model as the email analysis provider. No extra LLM API key is required for local digests. Security-related details and links are suppressed on a best-effort basis; verify original messages before acting.

In **Tools → Daily briefing**, enable Gmail and the new **Intelligent Gmail digest (local)** switch, choose the time and IANA time zone, optionally enable generic push, then authorize the recurring digest. Existing schedules stay metadata-only until explicitly changed. Expanded inbox coverage is separately opt-in (up to 250 messages per scheduled scan, with a partial result if limits or timeouts are reached). Previously authorized standard digests retain their 25-message bound. Unnumbered recent chat digests also count up to 250, with continuation when available. Calendar and Gmail outcomes remain independent; the previous 24-hour inbox digest is saved for up to 30 days. Say **“read my daily briefing”** to read the latest saved result. Disconnecting Gmail or disabling the digest invalidates new scheduled reads; delete history to erase saved briefings. Chat digest copies remain until their conversation is deleted. One-shot spoken playback is opt-in and may use the device speech engine. FCM delivery still requires configured credentials and live verification.

Apply migration 0016 before deploying the backend and rebuild the mobile APK before physical testing.

### M27.4 — Voice-controlled Calendar creation and custom reminders

Read-only remains the default. Apply migration `0017_calendar_event_approval` before deploying. To enable event proposals on a self-hosted backend, set `CALENDAR_WRITE_ENABLED=true` in its private environment, add the Google OAuth scope `https://www.googleapis.com/auth/calendar.events.owned` to the separate Calendar client's consent configuration, and restart the services. In Tools → Calendar, disconnect the old read-only connection and choose **Connect with event creation permission** using a test account. Finish the one-time proof. Rebuild the native app for the new consent/approval UI.

Set the IANA time zone in Daily briefing (default UTC). In chat Options, enable action proposals for the current message and type or use Speak to Buddy:
- `Schedule my OA tomorrow at 6 pm remind me 15 minutes before`
- `Create an event called Interview 2031-01-03 at 18:00 for 60 minutes remind me 30 minutes before`

Use today, tomorrow or YYYY-MM-DD, AM/PM or HH:MM, and a reminder in minutes (0–10080). If date is omitted, today is used; duration defaults to 30 minutes. Past reminders, ambiguous/missing DST times, invalid dates and unsupported formats are rejected. Review title, start/end, time zone and reminder in Approvals, then approve the exact proposal within ten minutes. No event is created by the LLM or before approval; read-only OAuth cannot write. This creates only a single primary-calendar event, without invitees, description, recurrence, edits, deletion or email. Google's owned-events scope technically permits broader operations, but Buddy does not implement them. Reminders are Google Calendar popup notifications, not Buddy FCM; delivery depends on Google Calendar/device settings.

A durable single-dispatch claim prevents automatic duplicate sends. If the outcome is unknown, check Google Calendar before making a new proposal. Existing read-only users need not reconnect unless they want write access. Disable the feature or disconnect at any time; Google events already created remain in Calendar. Live Google consent, event insertion, reminder delivery and native device testing remain required before release.

### M27.5 — Ranked discovery, official-board checks, voice monitoring

Configure up to five permitted Greenhouse/Lever boards via `JOB_DISCOVERY_SOURCES` (see M16 for the JSON shape); no search API key is required. For daily monitoring, enable the existing Redis/BullMQ worker with `JOBS_ENABLED=true`. Apply migration `0018_job_monitor_approval` before deployment. **Existing monitors need fresh authorization** because the source fingerprint now binds the matching-rule version too. Rebuild the mobile APK for new approval and verification controls.

Try typed or spoken commands:
- `Find SDE-1 jobs in Bengaluru`
- `Find new remote backend developer jobs in India`
- Enable Actions in chat Options: `Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me`
- `Show my job monitoring status`

Searches match whole normalized title/company/location tokens, use bounded common role/city aliases, prioritize titles and respect explicit junior/intern or senior criteria based on title evidence. These are deterministic relevance heuristics, not resume-fit scores or verified experience requirements. “New/latest/recent” chat commands filter out jobs in your retained saved discovery history, **not actual posting dates**; preview does not save or mark them seen. Open Discover jobs to save matches. Scheduled searches rank results and save up to 50 new distinct source IDs per run, refreshing existing matches independently. History retains at most 500 jobs for 30 days since last observation. First-time matches can be older listings; cross-board duplicates may remain.

Use **Check official board** on a saved result to check its configured source feed: observed, not returned by a complete feed, or unknown if unavailable/partial/source removed. Requests reuse the bounded process-local public feed cache (up to five minutes); no arbitrary URLs or personal filters are sent. Not listed is not proof a vacancy closed; check the employer page before applying.

Monitoring proposals use the Daily briefing IANA zone (UTC default), explicit daily time, exact role/location, board set and optional generic push. Review the schedule in Approvals; approval replaces the existing schedule, never auto-submits an application, and can be revoked in Job monitoring. Clearing history, disabling or manually replacing settings invalidates outstanding monitoring proposals. Schedule, storage and notification remain revision/lease-fenced. No new dependencies, provider keys, scraping or model calls. Live board, worker, push and native device checks remain release gates.

### M27.6 — Fact-grounded resume tailoring and approved submissions

Open a saved job under **Job applications**, enter its requirements and verified experience (one fact per line), and generate a draft. Buddy ranks the original facts by keyword overlap and preserves every fact, with a requirement checklist and editable cover note. Select and copy the tailored plain-text resume; this is not PDF/DOCX import or generation, and overlap is not proof of qualification. Review everything before applying.

Manual employer-page handoff remains the default. Optional single-job API submission requires an **employer-authorized** Greenhouse Job Board API key for that exact configured board (not a public discovery key). See [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html). Ordinary job seekers generally do not have these employer credentials. Configure only a board whose employer explicitly permits this integration:

```dotenv
APPLICATION_SUBMISSION_ENABLED=false
APPLICATION_SUBMISSION_BOARDS=[]
# Authorized staging example only; replace placeholder privately and enable deliberately:
# APPLICATION_SUBMISSION_BOARDS=[{"board":"example","apiKey":"REPLACE_WITH_EMPLOYER_KEY"}]
```

The board must also be present in `JOB_DISCOVERY_SOURCES` with provider `greenhouse`. Keep secrets on the backend; never commit them or package them in the APK. Apply migration `0019_application_dispatch_guard` before enabling. Supported forms accept name, email, plain-text resume and optional phone/cover note; incompatible/custom/consent/demographic questions, stale postings, and missing credentials require manual handoff. No browser autofill, CAPTCHA bypass, arbitrary form submission, bulk submission, or automatic schedule.

| Method | Path | Purpose |
|---|---|---|
| POST | /api/applications/:id/submission-review | Review exact payload; revision, contact, consent |
| POST | /api/applications/:id/submit | Exact reviewed revision, token, contact, consent and notPreviouslySubmitted=true |

Contact is entered for the individual application and not separately retained by Buddy. The preview fetch sends only public posting metadata; the employer receives the reviewed payload only after explicit approval. A 10-minute single-use proof binds the draft, destination, live form, exact payload and credential generation. A durable per-account/job dispatch guard precedes the provider call, limits to five attempts per rolling day and blocks duplicate API dispatch for 30 days even after draft deletion. The guard contains only account, job key, timestamp and outcome; account deletion cascades, and retention cleanup removes it. API acceptance is not proof of employer review; uncertain outcomes are never retried automatically. Check with the employer before taking further action. Rebuild the APK for the new screen. Conduct live testing only against explicitly authorized employer sandbox forms; native device, actual provider and integration CI checks remain release gates.

### M27.7.1 — Custom multi-time voice briefings

Under **Tools → Daily briefing**, choose one to six distinct daily HH:MM times in your IANA time zone (e.g. 08:00, 13:00, 19:00 in Asia/Kolkata). Choose Gmail headers or the consented inbox digest, Calendar, and/or recently saved job matches. All slots share the selected sources. Jobs are up to five matches saved in the previous 24 hours, not a new search or a claim that listings are open. Repeated slots use overlapping rolling 24-hour windows, so some information can repeat. Each slot has independent history; up to 180 recent records and 30-day retention.

Enable notifications on the device and backend first. Standard push stays generic; optional **Voice invitation** sends a fixed notification that opens an in-app Answer/Dismiss prompt for the latest recent briefing. No phone service, forced lock-screen activity, full-screen-intent permission, or background microphone/audio. With the app foregrounded, answer or choose **Listen to briefing** on history. Once playback finishes, ask a push-to-talk follow-up such as "repeat", "read my emails", "what is my schedule" or "read my jobs". Other questions can be reviewed in a new chat before sending; the briefing itself is not transferred to the model. Existing chat actions still require explicit authorization. Recognition requires supported offline on-device speech; playback uses the device's configured speech engine (choose an offline voice for privacy). No external telephony or new paid provider.

Apply migrations 0020 and 0021, rebuild the APK, and re-test FCM on the physical device. Existing single-time settings continue as one slot; pre-upgrade history remains readable, and an old queued briefing may be skipped during migration. Late/missed slots are not bulk replayed; coincident DST-gap times coalesce. Device notification delivery depends on Android/iOS settings and FCM availability.

### M27.7.2 — Unified mobile conversation

- Compact chat composer with keyboard resize/overlap handling, grouped voice and message controls, and a conversation management menu.
- Open **Commands** to insert editable Gmail, Calendar, jobs, briefing, reminder and monitoring requests. Connection checks read status only; choose the appropriate integration screen if setup is missing.
- Local job replies expose confirmed, canonical career-board links; other message links remain inert. Previously saved local results retain their tool metadata when reopened.
- Say or type “Schedule a generic reminder in 30 minutes” for a push reminder. Ordinary “Remind me” requests now propose a standalone device alarm (see R2 below). Enable Actions for the message and approve the exact reminder in Approvals. Wall times use the device time zone when available, otherwise the briefing time zone; ambiguous, past or out-of-range times are rejected. Push requires a configured worker, FCM and device permission. For named event reminders, use the Calendar event command.
- No new dependencies, permissions or database migrations. Physical Android/iOS keyboard, voice and live notification acceptance testing remains required; see [mobile/UX_TESTING.md](mobile/UX_TESTING.md).

### M27.8 — Final integration and release validation

Freeze features for the V1 candidate. Android Firebase configuration now checks the client JSON matches the configured package before native generation; account transitions serialize FCM token operations to prevent stale permission or registration results from reclaiming consent. Deployment CI verifies an end-to-end local reminder proposal/replay/rejection, automatic title and history metadata without paid AI calls or an actual reminder. See [LIVE_TESTING.md](LIVE_TESTING.md#m278--final-integration-and-single-rebuild) for the single-rebuild Windows and physical acceptance checklist, and [RELEASE.md](RELEASE.md) for separate source-publication and public-service gates. Live provider, FCM and on-device checks remain pending until observed. No license, visibility or stable tag is changed.

### M28.1 — Device contact lookup and voice-controlled dialing (Android)

In an authenticated native Android build, open **Tools → Call contacts**, or type/dictate “Buddy, call Mom” and send it from the conversation. Buddy routes a fresh, explicit call command locally before the API request. The call screen opens with the editable exact contact name; tap **Find contact**, allow Android Contacts access, then choose the matching number. **Open dialer** hands it to the system phone app, where you choose whether to place the call. Multiple numbers are never automatically selected. If the permission prompt interrupted the screen, tap Find contact again. Permission denial, absent contacts, revoked permission, malformed numbers and unsupported runtimes do not initiate a call.

This first step uses an autolinked local Kotlin Expo module, `READ_CONTACTS`, and `ACTION_DIAL` only; it does not require Firebase, extra API keys, a paid telephony provider, a backend change or a new database migration. Contact lookup/results are not transmitted, saved in conversation history, or exposed to model tools. Standard carrier charges can still apply. Only foreground user actions can open the dialer. No direct calls, incoming-call handling, call logs, recordings, background listening or default dialer replacement are implemented. Rebuild Android with the existing Firebase configuration and run the [device checklist](mobile/UX_TESTING.md#m281-device-contact-dialing). On iOS or without the native module the screen reports that it is unavailable.

### M28.2 — Incoming caller ID and foreground voice announcements (Android)

In a rebuilt Android 10+ native app, open **Tools → Incoming caller announcements** (also available in Settings). The optional Android caller-ID/screening role may replace another screening/spam-filter app. Buddy is allow-only: selecting it does not block spam or change your default phone/dialer app. Read the role warning, choose Buddy in the Android role prompt, grant Contacts access, and explicitly enable voice announcements for the signed-in session. Refresh status after permission/role dialogs if needed. Turn announcements off at any time; to restore your previous caller-ID app, open **Manage Android default apps** and select it again. The role is distinct from app-session consent and can remain assigned after sign-out.

Eligible incoming calls with an unambiguous saved contact may trigger “Incoming call from Mom”; unknown or ambiguous callers receive a generic announcement. Android may omit some calls, including hidden numbers. A name is never used as a command. No phone number is read aloud, no call details are sent to Buddy's backend/LLM or retained in history; device text-to-speech may use network processing, so select an offline voice if you want device-only synthesis. Audio is best-effort while Buddy is open, unlocked, foregrounded, not in silent/DND/another call or voice session. It is not a background or lock-screen call assistant. Sign-out/process restart ends consent; backgrounding discards pending events and cancels caller speech. Caller screening responds allow immediately even when announcements are off. No answer, reject, ringtone override, recording, call log, new API keys or provider service. See [M28.2 device checklist](mobile/UX_TESTING.md#m282-incoming-caller-announcements) before release.

### M29: public web search (optional)

Buddy can answer current public-information questions using explicit commands such as **Search the web for the latest Android SDK release**, **Buddy, search online for Bengaluru weather**, or **Look up React Native accessibility guidance online**. Choose **Commands → Search the web** to edit a typed query, or dictate the same command and send it. Ordinary chat never silently searches. Job-board discovery remains the separate job tool.

1. Create a Tavily account at https://app.tavily.com/ and obtain a key. A basic search uses one credit; the free plan currently includes 1,000 monthly credits (https://www.tavily.com/pricing). Keep paid upgrades/pay-as-you-go off if you need zero charges.
2. In the **backend root .env**, set `WEB_SEARCH_ENABLED=true` and `TAVILY_API_KEY=<your private key>`. Never put a key in the mobile environment, Git, APK, or chat. Restart/recreate the backend service(s) to apply changes.
3. Use the existing configured chat LLM. If it is unconfigured, rate limited, or fails citation checks, Buddy returns bounded retrieved excerpts instead of claiming a fresh AI answer.
4. Install an updated APK that understands the web command's response type and external source confirmation (older clients may reject that type).

Each explicit turn makes at most one basic search request (no automatic retries, advanced search, raw page retrieval, scraping, or arbitrary URL fetch). The backend sends only the current public query to the search provider; it passes that query and bounded retrieved excerpts with numbered IDs to the existing LLM, with zero tools. Private connections, saved memories, prior turns, and action proposals are not available in this branch, even when chat opt-ins are on. Obvious credentials and private-account queries are rejected, but this is not a general PII detector; public queries only. Providers may process or retain queries according to their terms. The user query and returned answer are stored in the authenticated conversation like other messages, and the marked turn is excluded from subsequent LLM history. Chat rate limits and idempotent request IDs apply. Free quota is managed by the provider, not guaranteed by Buddy.

A summary is accepted only when each claim references an actual retrieved source ID and includes a matching exact excerpt. This verifies citation provenance, not semantic accuracy, source credibility, publication time, or factual correctness. Buddy displays retrieval time and source links from the provider, never model-invented URLs. Sources open only after explicit user confirmation in the device browser. Search index coverage may be incomplete or stale; do not rely on it alone for high-stakes decisions, exact live prices, or availability.


### M30.1: unified agent routing

Typed requests and reviewed in-app voice transcripts enter the same bounded planner. Examples:

- “What emails did I get today?” — private digest using the connected account and configured local timezone.
- “What’s on my schedule?” — upcoming seven-day Calendar view.
- “Summarise my recent emails and show my calendar, then find backend engineer jobs in Bengaluru” — up to three independent read-only commands in one reply. No output is passed between adapters or to the chat LLM.
- “Show my job applications” — retained application titles, employers and statuses only, not resume facts; review and submission remain in the dedicated application workflow.
- “Are push notifications configured?” — backend configuration status, not proof of delivery or device registration.
- “Search the web for the Taj Mahal” — separate, explicit public search with M29 source validation.
- “Schedule OA tomorrow at 6 pm remind me 15 minutes before” — existing action opt-in and exact proposal review, never automatic creation.
- “Please call Mom” — device-local contact lookup and confirmation, not a cloud tool.

Recognized multi-command requests containing a write, call, public web search or unrecognized clause are rejected before dispatch. Ordinary chat still uses the configured LLM with its existing bounded tools. Private/tool turns (including batches) remain excluded from later model history. Batches show text results and tool navigation; use the individual job or web tool for tappable source links. This is a deterministic, bounded planner, not unrestricted model-selected tools or cross-turn task chaining. No new API key, migration or wake-word background permission is introduced. Rebuild the mobile client with the backend update to support the new run markers.

Physical-device, PostgreSQL integration and live-provider verification remain release gates.


### M30.2: conversational task context

Buddy can refine recent single-tool requests in the same conversation, including reviewed voice transcripts:

- “Find backend engineer jobs in Bengaluru” → “Same jobs in Pune” → “Only new ones” → “Monitor these jobs daily at 8 am and notify me”. Monitoring still requires fresh per-turn action opt-in and explicit approval of the exact schedule; repeating a proposal request does not approve it.
- “Find jobs” → “For software engineer in Bengaluru” supplies the missing search filters.
- “Summarise my recent emails” → “Only unread ones” → “What about today?” refines the private digest. “Last 24 hours” widens the time window without removing the unread filter.
- “Show my calendar” → “What about tomorrow?” uses the configured briefing timezone and local day boundaries.
- “Schedule a calendar event called OA” → “Tomorrow at 6 pm, remind me 15 minutes before” collects an explicitly named event and details across turns. The second turn must authorize proposals and the user must review the exact proposal; it does not schedule an event automatically.
- “Repeat that request” re-runs a supported read-only request; “Search the web again” re-runs only a preceding validated public query.
- “Reset task context” ends this chain; it does not delete chat history or durable memory.

Context is reconstructed from up to six preceding user messages and persisted run markers, at most 30 minutes old, under the authenticated conversation lock. It is not a cache of private tool results. Failed/cancelled turns, ordinary chat, batches, ambiguous replies and stale anchors break the chain. No previous assistant content, model output, message body, event title or job listing is used as an action parameter. All reads recheck the integration and all writes retain existing approval requirements. Vague confirmations never approve proposals. Contextual requests stay excluded from ordinary LLM history. No new migration, key, client schema or background permission is required.

This is bounded intent refinement, not arbitrary open-ended referential reasoning: “apply to the first job”, “schedule the event from my email” and similar result-dependent actions are not automatically executed. Use the dedicated tools and review workflow.

### M30.3: foreground conversational voice assistant

In a conversation, open **Voice → Start voice conversation**, read the disclosure, and explicitly choose **Start voice chat**. Buddy uses the existing on-device English recognizer (where supported) and the device speech engine. Each final transcript uses the same authenticated, replay-safe chat endpoint and M30.2 context; after a completed fresh response, Buddy speaks readable prose and listens again. The complete response, links and code remain in chat.

- Listen, process, speak and wait are separate phases; microphone capture and playback never overlap. A short gap follows playback, and **Interrupt reply** stops playback before listening again.
- End via **End voice chat** or the exact spoken command “End voice chat” (handled locally). Leaving chat, backgrounding, silence, errors, ambiguous network results, unavailable recognition, a pending retry, ten turns or ten minutes ends the session. Ending a session does not undo an already submitted request; its result may still be saved.
- Action proposals are off by default. While the microphone is listening, the user can explicitly enable **Allow action proposals this turn**; that permission is consumed by that transcript only. It never approves any proposal. Saved memory is off for automatic voice turns. Contact requests still open the existing device contact picker and end the voice session; no call is placed automatically.
- No additional speech API, audio upload, wake word, background microphone service, or permanent permission toggle is introduced. Device playback may use network speech processing and replies may be audible to others. Ordinary messages and public web searches use the existing backend/provider boundaries. Dictate, one-shot Speak and send, Read latest reply and normal text chat remain available.
- Android on-device support is limited to compatible API 33+ devices with a suitable installed language model; unavailable or denied recognition leaves text usable. iOS also requires a supporting native recognizer. The native APK must be rebuilt to use this new mobile UI; no backend migration or paid voice service is required.

See [LIVE_TESTING.md](LIVE_TESTING.md) for the physical-device acceptance procedure. Mocked native tests and JS builds are not evidence of successful real-device microphone or speech playback.

### M30.4: optional foreground “Hey Buddy” activation

Open an existing or new chat with loaded history and an empty draft. Choose **Voice → Arm Hey Buddy (optional)** and accept the session disclosure. This arms one foreground session only; the setting is off by default, is not persisted, and never automatically rearms. A visible **Hey Buddy armed** panel and **Disarm Hey Buddy** control remain available while armed.

Say **“Hey Buddy”** by itself, wait for the voice-chat listening indicator, then speak your command. M30.3 handles the subsequent conversation, including the same user-scoped agent, action proposal/approval boundaries and contact picker. The wake phrase itself never creates a message. “Hey Buddy, call Mom” in the same wake capture is intentionally not accepted; no trailing speech is queued or sent.

- This preview uses short windows of the existing compatible on-device English speech recognizer, not an always-on hardware wake-word model. There may be small gaps between windows; recognition, false activations and battery impact vary by device. Nonmatching final transcripts are discarded locally, without persistence or transmission to Buddy; the OS speech service processes audio. No audio files or recognition text are stored for wake detection.
- The first window requests microphone permission only after consent. Later windows check existing permission without prompting again. Listening is bounded to five minutes or 40 windows, with a short gap and a confirmed native end before another window or voice chat. Unsupported recognition, denied/revoked permission, native failure, leaving the chat, backgrounding or Android focus loss disarms. A system permission dialog may disarm the first attempt; return to chat and arm again after granting.
- Only one activation is allowed per armed session. The next voice conversation is separately subject to M30.3's limits, sends final user requests and may play replies through a network-enabled device speech engine. Anyone nearby could say the phrase; it is not voice authentication. Memory and action proposals start off, and wake activation cannot authorize or approve an action.
- No microphone foreground service, lock-screen activation, charging-mode listener, new SDK, API key or backend migration. Android requires a compatible API 33+ on-device recognizer and offline language model. Unsupported devices retain normal chat, manual Voice controls where available, and the existing tools; no cloud recognition fallback is enabled.
- Rebuild the native app to test this preview. See [LIVE_TESTING.md](LIVE_TESTING.md) for physical-device checks; recognition reliability and battery impact have not been measured. Locked-screen/charging-mode and system-assistant fallbacks remain separate follow-up work.

### M30.5: Android unlock-first assistant, Quick Settings and charging mode

**Hands-free assistant** is available from conversations and Settings. These options are independent; do not require replacing your existing system assistant to use normal Buddy chat.

- Android 10+ devices that offer Buddy as an assistant candidate: explicitly choose **Choose Buddy as device assistant**, review the Android role prompt, and use the available system assistant gesture/button. This may replace the previous assistant; restore it using **Manage default assistant**. The native ACTION_ASSIST entry checks actual role ownership, discards any supplied assist context and opens a generic unlock prompt when needed. Only after successful unlock is a short-lived, one-use local entry signal consumed by the authenticated app to open the Hands-free screen. No message, new conversation, microphone, call, or remote action is triggered by the system entry itself. Device/OEM support for the gesture or lock-screen invocation is not guaranteed.
- On Android 13+ the **Request Quick Settings tile** button requests the system's approval; on earlier compatible devices use the tile editor. The protected **Open Buddy** tile requires system unlock before launching a private activity, then opens the same Hands-free screen. Remove the tile with the tile editor. No role replacement is necessary.
- Choose **New voice chat**, or open an existing chat and use Voice. The existing M30.3 disclosure and M30.4 wake consent remain required. Shortcuts are not authenticated voice commands, do not bypass device/account authentication, and never grant action proposals or call approval.
- In an open chat select **Voice → Charging mode (optional)**, read the disclosure and enable while connected to power. The local Android module uses an Activity screen-awake flag for at most 15 minutes, not a wake lock, service or battery optimization exemption. It checks unlocked/foreground/power status and clears its own flag on unplug, screen off, activity pause/destruction, explicit stop or expiry. Use **Arm Hey Buddy** separately; M30.4's five-minute/40-window bound and M30.3's ten-minute/ten-turn bound still apply. Loss of the charging lease also ends a scoped wake-word or continuous voice session. Charging by itself does not arm the microphone. If a permission prompt backgrounds the activity, grant permission through the normal flow and re-enable the mode explicitly. Keeping a display awake uses power and can cause heat; turn off whenever not needed.
- No persistent microphone, lock-screen hotword recognition, speech while locked, background voice service, auto-rearm, or cloud ASR fallback. A locked phone must be unlocked before Buddy reads private data, speaks responses or lets the user start a voice session. Choosing an Android assistant role does not install a custom always-on hotword engine. Devices that do not offer the role, tile, or offline speech recognizer can still use the home-screen entry, keyboard, existing tools and supported manual voice. iOS retains the existing foreground voice features; the new native shortcuts and charging mode are Android-only.
- No new API key, paid service or backend migration. Native Android rebuild required. CI checks autolinking, compiles the local module and verifies actual merged manifests; real device/OEM role eligibility, gesture, unlock, tile, charging, battery/thermal and microphone behavior remain release gates. See [LIVE_TESTING.md](LIVE_TESTING.md).

### F1 — Semantic intent fallback

Recognized commands, specific clarifications and deterministic contextual follow-ups keep their original behavior and do not require a classification provider call. Generic read clarifications may be reconsidered only when the requested window passes independent validation. For a short unmatched personal-tool request, the backend can call the configured chat AI provider once (eight-second deadline), with only the current user-authored request and a classification prompt. No tools, account identifiers from storage, conversation history, saved memory, Gmail content or Calendar results are supplied. As with ordinary chat, avoid typing secrets into requests. No additional provider or API key is required.

Only a strict allowlist of read intents can dispatch Gmail digest, Calendar read, latest saved briefing or notification configuration status. The backend derives supported windows from the user's text; the model cannot choose an account, arbitrary query or write parameters. Unsupported or uncertain requests receive a clarification. Existing action proposal permissions and approvals continue unchanged; semantic Calendar event requests can ask for missing details but cannot create proposals. Existing reminder proposal routing is unchanged. Automatic web lookup and broader contextual execution are separate fixes.

For example, "Did any recruiter email me today?" and "Any interview emails today?" return a local career-category estimate from the bounded inbox scan, with unrelated highlights omitted. These are not sender searches. "Anything important in my inbox?" returns the existing prioritized digest, whose categories and action cues are keyword estimates. Semantic read and clarification turns remain excluded from subsequent model history; classification usage is recorded. Live provider behavior still needs verification.

### F2 — Automatic public web search

Public live sports scores, weather, news, changing prices/rates, software releases and public officeholders can route directly to the existing evidence-checked web service without saying "search the web". Other short public questions with freshness cues may use one isolated, validated AI intent classification. Only the original user-authored question is used as the search query. No generated search parameters, private-account tools, saved memory or conversation history are forwarded. Educational questions remain ordinary chat; ambiguous, private and mixed-action requests cannot authorize an automatic public search. The eligibility checks are conservative and are not a complete personal-information detector.

The same recognition works for authorized locked voice sessions only when Locked web search is enabled, within the existing lease and web-attempt limits. Web search still requires the configured Tavily key and enabled backend flag. If the classifier or search is unavailable, Buddy asks for a specific public lookup or reports the failure; retrieved evidence may be incomplete or outdated. Job automation, context expansion and other approval-controlled tools remain unchanged.

### F3 — Multi-turn task clarification

- Typed and in-app voice chat collect a Calendar event name, explicit date, exact time and reminder across separate turns. Example: “Schedule my interview” → “Tomorrow” → “Ten AM” → “15 minutes before.” The default duration is 30 minutes unless an explicit duration is supplied. Missing or ambiguous slots ask for clarification without contacting Calendar or the AI provider.
- The final request must still enable action proposals, have Calendar write authorization and pass the existing time, connection and approval checks. Review the exact proposal before creating the event or choosing a Buddy alarm. A completed, cancelled, expired, failed or interrupted draft is not reused. Relative dates that cross local midnight require a restated date.
- Context is reconstructed only from the last six completed user turns and server-owned route markers in the same authenticated conversation (30-minute freshness bound). Validated F1 private read and F2 public web routes can be refined or explicitly repeated. Gmail count refinements preserve the selected time and unread filters. Private results and draft text do not enter ordinary model history.
- Authorized locked Calendar sessions can collect the same details over multiple utterances in an ephemeral draft (up to two minutes, bounded by the existing lease). They still require the exact spoken confirmation of the presented preview; a new question, cancellation, expiry, rearm or revoked session clears pending state. The native client also discards pending state after locally handled interruptions. No Google event or alarm is created just by collecting details. Hands-free delivery and recognition remain subject to physical-device testing.
- This covers explicitly supported Calendar slots, bounded read refinements and public-search repeats; it does not infer missing values from AI responses or implement job applications, S3, or new background permissions.

### F4 — Private Gmail filtering and actionable summaries

Buddy can now understand explicit inbox requests such as **“Show my unread interview emails from yesterday”**, **“Show my emails from recruiter@example.test today”**, **“Show emails with subject `"Online assessment"` in the last seven days”**, **“Which emails need a reply today?”** and **“Show emails mentioning deadlines”**. Use a full sender email address, not a display name; subject filters are bounded literal phrases. Follow-ups such as **“Only interview emails”**, **“Only unread ones”**, **“What about today?”** retain the other active filters within the same conversation. Yesterday uses the device/briefing timezone; last seven days is a rolling 168-hour window.

Gmail is queried only for inbox candidates on the connected account, with sender/subject checked again against returned headers. At most five pages / 25 matched messages are reviewed; action/topic filters are local estimates over this bounded scan, applied before selecting ten highlights. Candidate search and partial scans are not proof that no other message matches. Dates, possible replies, confirmations, interview/assessment requests and deadlines are extracted as literal cues, not verified obligations, resolved timestamps or automatically scheduled actions. Security-related details are suppressed on a best-effort basis. No body, attachment, inbox text or filter is disclosed to the general model for these recognized local requests. The existing separately consented per-message AI analysis remains available without permission changes. Recurring opted-in digests use the same local extraction, with compact spoken timing cues and no new provider sharing. Private Gmail requests still require an unlocked/authorized session; locked public voice is unchanged.

### F5 — Natural-language Calendar scheduling

Say or type **“Schedule my interview next Friday at ten in the morning and remind me half an hour before”**, **“I have an interview the day after tomorrow at noon, remind me 15 minutes before”**, or **“Schedule my meeting at 6 pm on 3 January 2027 for an hour, remind me at the start time.”** The same bounded parser handles chat, explicit multi-turn Calendar drafts, and opted-in locked voice. The default duration remains 30 minutes. A reminder offset must be stated; an event-start reminder is zero minutes before.

Dates are resolved in the selected device/Calendar time zone. A bare weekday means its next occurrence strictly after today; “this Friday” means Friday in the current Monday–Sunday week; “next Friday” means Friday in the following week. Relative intervals (up to 366 days), named dates with an explicit year, and ISO dates are supported. Unsupported numeric date formats, missing years, bare ambiguous times, past reminders, invalid dates, DST gaps/overlaps, and mixed action requests do not silently schedule anything. Relative drafts crossing local midnight require restatement. Other phrases may require clarification rather than being guessed.

Buddy shows/speaks the exact resolved date, time zone, duration and reminder time. Chat requires action proposals and the existing Google Calendar write authorization, followed by approval in the app. Locked voice requires separately authorized Calendar capability and an exact “confirm event” for the current preview. An approved event can have a Google reminder and a Buddy device alarm; alarm delivery, voice recognition and background behavior must still be verified on a real device. No new Calendar scope, credentials, job automation or S3 storage is added.

### R1 — Outstanding original F4, F5 and F6 requirements

**Upgrade:** stop the API and worker, apply migration `0022_secondary_gmail_context` (`npm run db:migrate` in `backend`), restart both, then rebuild the mobile app. Existing Gmail connections are deliberately blocked until the user removes the old connection and explicitly authorizes a secondary address. Existing Calendar authorization and saved chat/briefing history are unchanged. Re-enable Gmail in Daily briefing after reconnecting if desired.

- In Tools → Gmail, enter and confirm the exact secondary address before starting OAuth. Google receives a login hint, but the backend also checks the actual account email before storing the read-only refresh token. A mismatch consumes the attempt and requests revocation; no message access occurs. Buddy cannot independently determine which address you regard as primary; only enter the address you want it to read. Old APKs cannot start new Gmail OAuth attempts without the explicit address/consent.
- Say **“Summarise all my emails”**, **“Show my emails from 2026-12-01 to 2026-12-15”**, **“Show my unread interview emails since 2026-12-01”**, or **“Show my emails from last 30 days.”** The inbox-only date window is bounded to 366 days (explicit dates are inclusive in the device or briefing timezone). An explicit all-date inbox request is also supported. Results are capped at five pages / 25 messages and ten highlights per response, with incomplete coverage labeled. Say **“More emails”** after a partial digest to resume the same fixed query, filters and authorized account. Gmail's result order/membership may change; page tokens are not an immutable mailbox snapshot. A stale/unavailable page requires a new search. No arbitrary Gmail syntax, spam/trash searching or mailbox switching is introduced into chat.
- After a digest with an interview or assessment cue, say **“Schedule that interview and remind me 15 minutes before”** and confirm the exact date/time. When multiple matching cues are displayed, name the ordinal (e.g. “schedule the second interview”). If the email states an explicit ISO date/time, the assistant can transfer those typed fields when requested: **“Schedule that interview using the email date and time in my timezone, remind me 15 minutes before.”** The timezone interpretation must be expressly requested; relative or ambiguous dates from messages are never guessed. Review the original email and the proposed exact time. Calendar write authorization, fresh action permission and approval are still required; no automatic event or alarm is created.
- The latest completed local result carries only bounded server-owned cursor/filter data and typed event cues, scoped to the conversation owner and Gmail connection, with the existing six-turn/30-minute context bounds. The cursor, email contents and source metadata do not enter ordinary model history or public web search. Disconnection invalidates pending analysis previews and stored result context. Previously saved chat and briefing copies can be deleted through their respective UI. Existing privacy limits for locked-screen sessions remain.

Physical-device Google consent and actual Calendar/reminder delivery still require live acceptance testing. Database-backed regression tests run in Backend CI.

### R2 — Standalone alarms and interactive briefing actions

- In chat or voice chat, “Remind me to prepare for my interview tomorrow at 10 AM”, “Set an alarm in 20 minutes”, or “Remind me in 30 minutes” proposes a standalone **device alarm**. Missing date/time and AM/PM can be collected in the same recent conversation. Existing explicit **generic reminder** requests use the background push job instead. Neither route executes without approval.
- Review and approve on the updated Android app. The server authorizes the exact time and label, but **only the phone registers the alarm**. Calendar & alarms shows its actual registration, permits manual standalone reminders with a local date/time, and cancels alarms. Standalone alarm registration does not require Calendar write access, FCM, or a background worker. Calendar disconnect only removes Calendar alarms; sign-out/account change clears all device alarms. Alarm labels stay private on the lock screen. A ringing standalone reminder can be snoozed for five minutes.
- Answer a briefing alarm, listen, then enable **Calendar and alarm proposals** in the open briefing. The separate local-only action conversation asks for missing details, shows the exact proposal, pauses listening while you approve or reject, and resumes a voiced session after the decision. It does not send briefing contents, grant memory, execute a model action, or authorize any other tool; general AI follow-ups are separate. Use Calendar consent and existing approval checks for Calendar events.
- Rebuild the Android APK and verify exact alarm and sound permissions. Scheduling does not prove delivery: verify on the actual phone with screen locked, offline, after reboot, after permission revocation, and after account change. Alarm sound/visibility are controlled by Android. Locked-screen wake activation and autonomous voice capture remain separate roadmap tasks.
