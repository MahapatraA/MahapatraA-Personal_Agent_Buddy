# Testing Buddy

Automated tests run on synthetic data; no real email, calendar, job applications, notifications, tokens, or paid model calls are needed.

## Local verification

From the repository root, with Node.js 24 and Docker Compose installed:

```bash
npm ci --prefix backend
npm ci --prefix mobile
docker compose -f docker/docker-compose.yml up -d --wait
# First run only: create a separate test database.
docker compose -f docker/docker-compose.yml exec postgres createdb -U buddy buddy_test
cd backend
DATABASE_URL=postgresql://buddy:change_me@127.0.0.1:5432/buddy_test npm run db:migrate
npm test
npm run typecheck
npm run build
npm run db:check
TEST_DATABASE_URL=postgresql://buddy:change_me@127.0.0.1:5432/buddy_test \
TEST_REDIS_URL=redis://127.0.0.1:6379 REQUIRE_TEST_REDIS=true npm run test:integration
cd ../mobile
npm run typecheck
npm test
```

Use the configured local PostgreSQL password if different. Integration tests require an explicit loopback `TEST_DATABASE_URL` with a database name ending in `_test`; they never fall back to `DATABASE_URL`. Use only a disposable local database and Redis instance. `TEST_REDIS_URL` may be omitted for local development (real queue tests are skipped); CI requires it. The suite blocks external fetch and clears live provider credentials before app initialization. Do not run against shared or production infrastructure.

## End-to-end coverage

| Workflow | Assertions |
| --- | --- |
| Authentication | Session restoration, rotation, replay/logout revocation, owner isolation |
| Chat and memory | Real HTTP client, conversation persistence, explicit recall consent, tool approval and replay, SSE and failure handling |
| Google integrations | Read-only Gmail/Calendar OAuth, proof binding, email preview/consent, encrypted credentials, revocation |
| Jobs and notifications | Device registration, public board discovery, review-bound manual application handoff, clearing and monitor disable |
| Scheduled workflows | Mobile configuration and approval, durable dispatcher, briefing/monitor/reminder processing, generic push, duplicate delivery, ownership, clearing |

The workflow harness uses the production mobile API client, Express routes, services and PostgreSQL repositories. Provider transports return synthetic fixtures. The deterministic dispatcher path runs without Redis; CI additionally exercises the real BullMQ queue and worker with a unique queue prefix. CI checks both packages, migrations, build and dependency/security checks.

## Container smoke tests

Deployment CI validates production Compose/Caddy configuration, builds the non-root image, starts the local PostgreSQL/Redis/API/worker stack, reruns migrations and schedules a synthetic reminder through HTTP. With no FCM credentials, the worker must finish the job as failed after exactly one attempt. See [DEPLOYMENT.md](DEPLOYMENT.md). The container smoke also runs the default authenticated staging verifier (capability status, login/refresh/logout and revoked access). No production services or live notifications are used.

## Mobile UX checks

Mobile unit tests cover chat send/retry gating, consent summaries and important palette contrast pairs. Typecheck, Expo dependency checks and Android/iOS bundle exports are automated; [mobile/UX_TESTING.md](mobile/UX_TESTING.md) lists manual native-device checks.

## Release gates not replaced by automation

- Run Android and iOS device smoke tests, including voice permissions, OAuth browser handoff, push delivery, app lifecycle, accessibility and offline/error states.
- Verify Google OAuth, model, FCM and job-board contracts using dedicated development credentials/accounts and approved sources; never use personal or production data.
- Validate deployment configuration, backup/restore, operational monitoring, load and independent security review before public production exposure. Passing tests do not guarantee absence of defects.

## M26 staging and native verification

Follow [LIVE_TESTING.md](LIVE_TESTING.md) for a dedicated staging account, optional synthetic live-provider checks, and the device acceptance matrix. CI checks resolved Expo native metadata as well as JavaScript exports; real signed builds, provider credentials and physical-device evidence are still required.
