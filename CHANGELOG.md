# Changelog

## 1.0.0-rc.1 — V1 release candidate

First feature-frozen candidate for Buddy.

- Backend: PostgreSQL/Drizzle migrations, session-based JWT authentication, provider-independent bounded agent, persistent conversations and chat lifecycle streaming.
- Mobile: Expo/React Native authentication, conversations, tools and settings, accessible controls, explicit consent, reviewed voice dictation and read-aloud.
- Integrations: read-only Google Gmail/Calendar, separately consented email intelligence, optional FCM generic notifications.
- Automation: durable PostgreSQL job state, Redis/BullMQ workers, daily briefings, job discovery and opt-in monitoring.
- Safety: controlled memory, explicit approval of supported actions, private application drafts and manual external application handoff.
- Operations: structured redacted logging, metrics, security hardening, integration/E2E tests, Docker deployment and release verification.

Gmail/calendar writes, auto-submission, autonomous browsing and automatic memory extraction are not in V1. Physical-device, live-provider and public-service deployment checks remain release gates. License and repository visibility remain owner decisions. See [RELEASE.md](RELEASE.md).

### M25 follow-up

- Hardened tracked-file secret checks; added local history screening and dependency license inventory.
- Pinned CI actions and disabled persisted checkout credentials.
- Recorded publication and security review findings without changing license, visibility or release version.

### M26 follow-up

- Added staging session/capability verification and opt-in synthetic live provider checks with cleanup.
- Hardened iOS transport metadata and disabled Android application backup; CI checks generated native metadata.
- Added device acceptance guide; external provider and physical-device results remain pending.
