# M20 — Security audit and hardening

Scope: repository code, dependency manifests/lockfiles, auth/session rotation, owner isolation, API boundaries, Google read-only integrations, explicit model/approval consent, job scheduler, notifications, observability, and mobile session storage/lifecycle. This is a source and local regression review on a pre-release project, not an independent penetration test. No real user accounts, mail, employer sites, cloud credentials or live provider endpoints are used in tests.

## Threat model

Treat request bodies, headers, IDs, model output, email content, job feeds and tool results as untrusted. Protect account credentials, private conversations, memory, email/calendar content, approval payloads, OAuth/FCM credentials and the service's availability. The backend operator, private secret store, database and worker are trusted infrastructure; a compromised operator or database is outside the guarantees of application authorization. User authorization for a background schedule is distinct from a device login; logout does not revoke independent schedule consent.

## Findings and mitigations

| Priority | Finding | M20 mitigation |
|---|---|---|
| High | Already-issued JWTs remained usable after family revocation | Require signed issuer/audience/expiry/identity/session claims and live owner-bound PostgreSQL family lookup on every authenticated request. Old unbound access tokens require refresh or login. Rotations preserve the family; revoked/expired/mismatched families fail closed. |
| High | Known vulnerable runtime and development dependencies | Patched backend transitive dependencies, patched mobile gRPC/minimatch and development esbuild with scoped overrides rather than forced downgrades. Full npm advisory audit for both packages is a CI gate (moderate or greater). |
| High | Inconsistent cache/error protections | Global no-store, anti-framing, content-type, CSP/referrer headers; production HSTS; no ETags; generic framework/unknown errors and no stacks in any environment. |
| High | Unbounded concurrent resource usage and conversation growth | Reject compressed JSON; limit body size, HTTP request-header/read timers, per-IP admission, concurrent open requests and actual password/chat work. Owner-locked conversation count, run count and active-run limits; replay remains idempotent. |
| High | Unsafe operator configuration | Require verified TLS for production remote PostgreSQL; prohibit disabled TLS checks, invalid NODE_ENV and shared encryption/consent keys or metrics/JWT secret reuse. Existing Redis production configuration requires authenticated TLS. |
| Medium | Mobile session operations could overlap and leave a late session or fail to revoke when local deletion failed | Serialize sign-in/restore/logout, reject overlapping establishment, wait and revoke a late session, attempt server revocation even on secure-storage failure and clear failed restore state. |
| Medium | Accidental exposure when opening repo | Added tracked-file high-confidence secret guard and dependency updates; scan complete remote history privately before visibility change. |

## Reviewed existing controls

- **Auth/ownership:** Argon2id password hashes, opaque hashed rotating refresh tokens, family replay revocation; parameterized Drizzle queries and owner filters. Existing cross-owner tests cover conversations, approvals, memory, jobs, notifications and other resources. Live session check is not mocked in PostgreSQL integration tests.
- **OAuth:** Read-only Google scopes, separate Calendar client/key, PKCE, hashed expiring state/proof, owner-bound authenticated encryption, fixed HTTPS endpoints, redirect denial, bounded responses and no token disclosure to mobile. Email analysis has exact preview/consent and single consumption before configured model disclosure. Provider policy must be verified by operator.
- **Tools/automation:** Strict schemas, allowlisted tool names, bounded steps, no arbitrary network execution, proposed actions only, owner/revision/fingerprint/expiry checking and explicit approval. External/high-risk actions remain disabled. Model text is never authorization. Job source allowlist and canonical official URLs limit destinations; no applications are submitted; FCM payloads are generic.
- **Persistence/telemetry:** Database uniqueness/transaction locks protect idempotency; scheduled jobs use claimed leases, attempt IDs and generation/revision fences. Bounded log labels exclude user data and raw exceptions; metrics are opt-in authenticated. No new database migration in M20.
- **Mobile:** SecureStore refresh credential, in-memory access token, HTTPS release URL, validated response schemas and explicit confirmations. Native networking/secure storage behavior must be independently verified on devices.

## Release gates / residual risk

- Review real hosting TLS, certificate validation and secret separation, egress controls, encrypted storage/backups/restore, deployment identity and least-privilege database roles. No secret values in CI logs or proxy query logs (OAuth callback URLs contain one-time values). Keep metrics private.
- Private full-history and all-branch secret scanning, GitHub secret scanning/push protection where available, rotate any historically exposed credential before publication. The current source guard only checks tracked files up to 5 MB for selected high-confidence signatures and credential filenames; it cannot certify history or find every secret.
- Enforce verified email/account recovery, session management and account export/deletion, documented retention, consent/privacy policy and abuse controls before onboarding public users. Registration still reveals duplicate account email; local throttles reduce abuse but are not an anti-enumeration guarantee. Private data in normal database rows is not end-to-end encrypted.
- Deploy trusted ingress and distributed IP/account quotas, connection limits and provider spending/billing quotas before horizontal scaling or anonymous internet exposure. Process-local limits reset on restart, shared proxy addresses share IP limits; open-request admission releases on disconnect, actual password/chat slots release only on work completion. Logout blocks subsequent requests, not external side effects already in progress. Background scheduling remains user-authorized independently.
- Verify real Redis/BullMQ, provider OAuth revocation and scopes, push, native iOS/Android keychain/storage/networking and release builds; JS exports alone cannot prove native security. Scoped npm overrides outside upstream declared ranges require revalidation and removal when compatible upstream fixes ship.
- Independent threat-model review and penetration test against an authorized staging deployment, including business-logic abuse and concurrency; no claim of compliance or absence of vulnerabilities. M21 covers broader integration/E2E and M22 deployment.

## References

- [OWASP API Security Top 10 (2023)](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
- [OAuth 2.0 Security Best Current Practice, RFC 9700 §4.14](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14) — refresh-token replay/family revocation background (Buddy issues its own application sessions).
- npm advisory identifiers originally reported: GHSA-27r3-jxmh-p828, GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f, GHSA-6pq8-jhm2-2vcw, GHSA-m9gg-hp2v-232j, GHSA-f596-whhp-79r4, GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-67mh-4wv8-2f99. Findings are snapshot results; re-run audits as advisory data changes.

## M25 follow-up

The follow-up remote history/dependency screen and CI hardening are documented in [OPEN_SOURCE_READINESS.md](OPEN_SOURCE_READINESS.md). Existing independent deployment and security review gates remain applicable.
