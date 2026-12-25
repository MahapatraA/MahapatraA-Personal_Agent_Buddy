# Security policy

Buddy is pre-release software. The latest development branch is the focus of security fixes; stable release support is not yet defined. Do not deploy it for sensitive production workloads without independently assessing its controls.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting under the repository's **Security** tab if enabled. If unavailable, contact the maintainer privately through the repository owner's [GitHub profile](https://github.com/MahapatraA) before sharing technical details.

Please include the affected version or commit, impact, reproducible steps using test accounts and a suggested mitigation if available. Do not include real credentials, personal messages, access tokens, or private account data. Do not test against other people's accounts or production systems.

We aim to triage reports as promptly as feasible. No response-time SLA is currently established. Coordinate disclosure with the maintainer.

## Design safeguards

- Secrets belong in private environment configuration, not source control.
- Access is scoped to authenticated user ownership; external tool actions are denied by default unless explicitly permitted.
- Treat model output and external content as untrusted. Never rely only on instructions for authorization.
- Deployment requires HTTPS, hardened credential handling, monitoring, operational backup and recovery, and distributed throttling before horizontal scaling.


## Security review and release policy

See [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) for the current repository-level review, mitigations and remaining deployment gates. Before changing visibility, scan the full remote history privately and rotate any exposed material; the tracked-file CI guard is intentionally limited. Report findings privately, not in ordinary public issues. Dependency overrides are reviewed against advisories, migration/build checks and native-device release tests. Do not run development tooling against production credentials or expose test servers publicly.

## Pre-release screening

[OPEN_SOURCE_READINESS.md](OPEN_SOURCE_READINESS.md) records the M25 snapshot and residual risks. Run the history screen privately on a complete clone or mirror; it is not a substitute for reviewing all remote refs, GitHub metadata and retained logs or for independent testing.
