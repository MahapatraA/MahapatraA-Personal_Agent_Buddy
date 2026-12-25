# Contributing to Buddy

Buddy is being developed incrementally. Read [README](README.md) and [DESIGN](DESIGN.md) before proposing a change. The project is preparing for open-source release; its license has not yet been selected.

## Development setup

- Node.js 24, npm and Docker Compose.
- Copy `.env.example` to `.env` and configure a local database and random JWT secret. Never commit `.env` or real credentials.
- Start PostgreSQL: `docker compose -f docker/docker-compose.yml up -d`.
- From `backend/`, run `npm ci`, `npm run db:migrate`, then `npm run dev`.

For the full containerized development stack, migration lifecycle and production configuration, see [DEPLOYMENT.md](DEPLOYMENT.md). Keep credentials out of images and CI logs.

## Mobile development

Start the backend, then run `cd mobile && npm ci`. Copy `.env.example` in that directory to `.env` and set the reachable backend origin (see [README](README.md#m6--mobile-application-foundation)). Run `npm start` with a compatible Expo runtime. For mobile PRs, run `npm run typecheck`, `npm test`, `npm run check:expo`, `npm run export:android` and `npm run export:ios` from `mobile/`. Do not commit signing keys, generated native build outputs or real credentials.

## Google integration development

Use a test Google Cloud project and test accounts for live verification; never commit OAuth credentials, encryption keys, tokens or real email content. Automated tests mock Google HTTP responses. See the [M7 setup](README.md#m7--google-oauth-and-read-only-gmail) and run the PostgreSQL integration suite before merging schema changes. Do not expand scopes or grant Gmail tools to the model without review of Google data policy and user consent. Email intelligence is disabled by default, uses a separate provider configuration, and tests must mock Gmail and the model. Never use real email data for test fixtures.

## Notification development

FCM is optional. For native tests follow the [M9 setup](README.md#m9--push-notifications-fcm). Never commit Firebase project files, service account keys, device tokens or APNs credentials. Mock FCM in automated tests; physical-device smoke tests use a dedicated development Firebase project. Bundle exports alone are not native notification tests.

## Background job development

Use the [M10 setup](README.md#m10--redis-bullmq-and-background-job-scheduling). Run the API and worker separately. Set `TEST_REDIS_URL` to a dedicated Redis test instance when running the integration suite; never run queue tests on production. Add regression tests for duplicate delivery, lease recovery, owner isolation and retry safety. Job payloads must not contain tokens or private content. For M11, test time zones/DST, duplicate schedules, revocation, owner isolation and retention. Mock Gmail and FCM; never use personal mail in fixtures.

## Changes and review

1. Open or discuss an issue before substantial changes. Keep each PR focused on one milestone or bug.
2. Branch from current `main`; follow the existing route/controller/service/repository boundaries.
3. Validate inputs, scope data and tools to the authenticated user, and make consequential actions require explicit approval.
4. Add regression tests; mock providers and external services. Never use real personal data, account tokens or paid services in tests.
5. Run `npm test`, `npm run typecheck`, `npm run build` and `npm run db:check`. Run `npm run test:integration` using the explicit local test database and Redis configuration in [TESTING.md](TESTING.md). Install mobile dependencies before backend typechecking.
6. Update documentation and migrations as needed. Describe the change, test results, security implications and tradeoffs in the PR.

Use respectful, constructive communication. Submit only code and assets you have permission to contribute; do not assume redistribution rights while licensing remains undecided.

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md); do not open public vulnerability issues.

For M12, use synthetic memory fixtures, assert owner isolation, explicit consent, replay behavior, bounded recall and deletion. Never put private memory or chat contents in logs or test fixtures.

For M13, add regression tests for denied tool grants, immutable preview fingerprints, expiry, ownership, approval races, replay, action rollback and terminal payload redaction. Never add an external action to the internal transactional executor; design separate authorization and execution fencing first.

For M14, mock Google OAuth and Calendar API responses. Test scope isolation, one-time proof, revocation, primary calendar windows, all-day/recurring events, pagination, source-specific consent and revision fencing. Use a separate test OAuth project; never use real personal events or credentials in fixtures.

For M15, use synthetic text and mocked native voice events. Test permission refusal, unavailable offline recognition, no automatic sending, session exclusivity, cancellation/late events and foreground lifecycle. Rebuild native apps for permission/config changes; device-test both platforms before release. Do not put real recordings or transcripts in fixtures.

For M16, use synthetic public board responses. Test source allowlisting, redirect/URL rejection, bounded responses, incomplete sources, owner isolation, duplicate observations, cooldown, capacity, retention and clear/revision races. Never include real applicant details or poll unapproved boards in tests.

For M17, use synthetic job snapshots and experience text. Test owner isolation, bounded facts, no invented claims, exact review binding, expiry, stale/replayed tokens, concurrent approval, manual-only submission status and deletion. Never test by submitting a real application or using a real résumé.

For M18, mock permitted public job feeds and use a dedicated PostgreSQL/Redis test environment. Test consent and source-set changes, concurrent schedulers, missed occurrences, duplicate delivery, stale leases, clear/disable fencing, shared manual/scheduled deduplication and ambiguous notifications. Never poll real boards or send live notifications in automated tests.

For M19, keep every telemetry category and metric label bounded and allowlisted. Never add raw exceptions, request URLs, user identifiers, prompts, provider payloads, tokens or personal content to telemetry. Use synthetic inputs and test unauthorized metrics access, correlation, error/abort accounting, replay suppression, and log sink failures. Keep the scrape secret separate from application credentials.


### M20 security regression checks

Run `node scripts/check-repository-secrets.mjs` at the repo root and `npm audit` in both packages. CI rejects moderate-or-higher known advisories; do not use forced package downgrades. Before adding dependency overrides, verify the patched transitive version and applicable upstream compatibility. Run unit and dedicated PostgreSQL integration tests (with Redis for scheduling); synthetic route fixtures mock only the live session check, never integration tests. Maintain authorization on every protected route, bounded workloads, no-store responses, and generic errors for unknown failures. Do not add real credentials to fixtures.
