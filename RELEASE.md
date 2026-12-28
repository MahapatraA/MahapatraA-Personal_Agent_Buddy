# V1 release preparation

**Candidate:** `1.0.0-rc.1` (native version `1.0.0`). Feature freeze, not a stable release or a production certification. Keep bug fixes, documentation, security patches and release validation in scope; defer new features.

## Frozen scope

See [CHANGELOG.md](CHANGELOG.md). The frozen candidate includes private Gmail digests, local voice/typed command routing, multi-slot briefings, explicit Calendar event creation with reminders, public-board job discovery/monitoring, and fact-grounded application drafting. Calendar creation and the supported employer-authorized submission path remain separately gated and approval-controlled. The latter is deliberately disabled until authorized sandbox verification; manual browser handoff remains available. Gmail writing/sending, unrestricted Calendar mutations, arbitrary browser automation, unsolicited application submission, automatic memory extraction and unrestricted agent tools are out of scope. Keep optional integrations disabled until their applicable gates pass.

**M28.2:** optional caller identification and foreground voice announcements require the Android screening role and explicit session consent. Review the role tradeoff and complete the [device checklist](mobile/UX_TESTING.md#m282-incoming-caller-announcements); no incoming-call control or background audio is provided.

**M28.1:** Android contact dialing is an optional extension to the candidate, requiring a new native build, Contacts permission review and the [device checklist](mobile/UX_TESTING.md#m281-device-contact-dialing). It opens the system dialer, not direct/automatic calls.

**M27.8:** verify the updated candidate, not the original M24 build. Follow the [final integration checklist](LIVE_TESTING.md#m278--final-integration-and-single-rebuild). A valid configuration, passing mock tests or a successful bundle is not live-provider/device evidence.

## M32.7 release stabilization

Use the [V1 device acceptance runbook](V1_DEVICE_ACCEPTANCE.md) for a single consistent backend and Android APK rebuild, installed APK preflight and prioritized real-device/live integration tests. The merged M32.6 PR passed Backend, Mobile, Deployment and native Android preview CI. M32.7 adds the local physical-device record and 28-row gate, including single-utterance wake and call-aware rearm. Use `--record` only for the actual installed APK check and run `node scripts/device-acceptance.mjs check --apk <path>` after recording observations. This is a maintainer evidence consistency gate, not automated physical proof or a stable release approval. These are automated checks, not evidence of live providers or a physical device. The ordinary release still disables default-dialer control; keep hands-free/device-specific functions optional until proven on the intended device. Retain RC metadata and do not tag/distribute a stable release until the gates pass.

## Repository and CI gates

- [ ] Merge the release-candidate PR only after Backend, Mobile and Deployment CI pass on the reviewed head. Do not bypass failed or skipped checks.
- [ ] Review [TESTING.md](TESTING.md), [SECURITY_AUDIT.md](SECURITY_AUDIT.md), and dependency advisory reports; resolve critical release blockers, document remaining limitations.
- [ ] From a fresh clone, verify the documented setup with example configuration and no real credentials. Confirm migrations on an empty database and rehearse upgrades from a backed-up existing database.
- [ ] Verify release metadata with `node scripts/check-release.mjs` and `node --test scripts/check-release.test.mjs scripts/device-acceptance.test.mjs` from the root. Run the tracked-file secret guard separately.

## Source-publication approval (maintainer decision)

See [OPEN_SOURCE_READINESS.md](OPEN_SOURCE_READINESS.md) for M25 findings. Reconfirm these gates even if the repository is already visible publicly.

- [ ] Select a license and record the decision; review third-party code/assets and dependency license obligations (both package lockfiles). No license has been selected in M24.
- [ ] Inspect the complete remote Git history/all refs, tags, release assets, PRs, issues, comments and available Actions artifacts/logs for credentials, private information and unpublished content. Use a history-aware secret scanner in addition to the tracked-file guard; revoke/rotate any exposed credentials before publication. The guard and a local snapshot are not a full history audit.
- [ ] Confirm owner-approved public contact/reporting channels, maintainer access and branch protection/required checks. Review [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
- [ ] Approve the source publication explicitly. Only the owner changes visibility or creates a public release/tag after reviewing the above. Keep package manifests private unless separately deciding to publish npm packages.

## Before running a public service or distributing native builds

These are additional gates, not a claim that publishing source requires running a service. Use [LIVE_TESTING.md](LIVE_TESTING.md) to execute and record external staging and native-device verification; prepared automation is not a pass.

- [ ] Provision HTTPS, managed PostgreSQL/Redis, restricted credentials and backups, run migration/restore and rollback rehearsals, monitor worker health, scheduler and API error/latency signals. Follow [DEPLOYMENT.md](DEPLOYMENT.md).
- [ ] Configure abuse protection, shared rate limits/quotas where necessary, capacity/load testing, operational incident handling and logging/retention. Review independent security testing before exposing real user data.
- [ ] Establish a privacy notice, consent and account/data deletion process for the deployment; implement and verify self-service account deletion before public service launch. V1 does not expose an account-deletion endpoint.
- [ ] Verify live LLM provider behavior and privacy settings, Google OAuth consent/verification and minimal scopes, optional analysis consent, FCM credentials/delivery, disconnect/revocation, and failure recovery using dedicated test accounts. Do not enable features that have not passed their gates.
- [ ] Complete the Android/iOS physical-device, accessibility, voice and push checks in [mobile/UX_TESTING.md](mobile/UX_TESTING.md); verify signed native builds, app store configuration and platform privacy disclosures before distributing them.
- [ ] Approve stable version metadata and changelog, create a release tag from the reviewed green commit, and preserve a rollback target. No tag or release is created by this milestone.

## Data lifecycle notes

- Conversations and explicitly saved memories persist until deleted; deletion does not remove prior provider copies, in-flight operations or existing backups.
- Refresh families expire after 30 days; scheduled maintenance removes expired tokens, stale push registrations, terminal job records, expired approvals and expired email-analysis consent metadata. Job discovery and private application drafts have a 30-day retention window (from last observation / last edit or status change respectively). See [README.md](README.md) for individual limits.
- Google OAuth and push credentials are protected by configured encryption; disconnect/revocation and provider-side retention are separate from database record deletion. Protect encryption keys and backups.
- A deployment must define operator access, backup retention, deletion verification and provider data-handling policy. The repository does not establish privacy or provider compliance by itself.

## Release policy

Keep stable releases traceable to a reviewed commit and passing checks. Record known limitations, migration/rollback instructions and changes to data/scope in the changelog. If a gate fails, halt that release path, fix and re-run; do not describe the candidate as bug-free or certified.
