# Changelog

## 1.0.0-rc.1 — V1 release candidate

First feature-frozen candidate for Buddy.

- Backend: PostgreSQL/Drizzle migrations, session-based JWT authentication, provider-independent bounded agent, persistent conversations and chat lifecycle streaming.
- Mobile: Expo/React Native authentication, conversations, tools and settings, accessible controls, explicit consent, reviewed voice dictation and read-aloud.
- Integrations: read-only Gmail and Calendar access, separately consented email intelligence, optional approval-controlled Calendar event creation and FCM generic notifications.
- Automation: durable PostgreSQL job state, Redis/BullMQ workers, daily briefings, job discovery and opt-in monitoring.
- Safety: controlled memory, explicit approval of supported actions, private application drafts and manual external application handoff.
- Operations: structured redacted logging, metrics, security hardening, integration/E2E tests, Docker deployment and release verification.

Gmail writing/sending, unrestricted Calendar changes, unrestricted application submission, autonomous browsing and automatic memory extraction are not in V1. The optional supported submission path requires explicit approval and employer authorization; it is disabled pending live sandbox verification. Physical-device, live-provider and public-service deployment checks remain release gates. License and repository visibility remain owner decisions. See [RELEASE.md](RELEASE.md).

### M25 follow-up

- Hardened tracked-file secret checks; added local history screening and dependency license inventory.
- Pinned CI actions and disabled persisted checkout credentials.
- Recorded publication and security review findings without changing license, visibility or release version.

### M26 follow-up

- Added staging session/capability verification and opt-in synthetic live provider checks with cleanup.
- Hardened iOS transport metadata and disabled Android application backup; CI checks generated native metadata.
- Added device acceptance guide; external provider and physical-device results remain pending.


### M27 follow-up

- M27.1–M27.2: first-message conversation titles, keyboard-aware chat, native text Markdown and explicit local typed/voice command routing.
- M27.3–M27.5: bounded private Gmail digests; Calendar event/reminder proposals; ranked official-board job discovery and opt-in monitoring.
- M27.6: fact-grounded resume tailoring and separately gated, review-controlled application submission support for an authorized employer endpoint.
- M27.7: custom multi-slot daily briefings, consented in-app voice invitations and interactive follow-ups, compact unified conversation controls and local generic reminder proposals.
- M27.8: Android Firebase client configuration preflight, cross-account notification lifecycle fencing, local-agent Compose/staging smoke (no model call or external action), updated release scope and final acceptance procedure.

### M28.1 follow-up

- Android device-only exact contact lookup, typed/dictated contact commands, explicit number selection and system dialer handoff; no direct calls or call log permissions. Native rebuild and physical validation required.

### M28.2 follow-up

- Opt-in Android caller screening, immediate allow-only response, local caller ID and best-effort foreground voice announcements. No automatic answering, blocking or call log; native/device validation pending.

### M28.3 follow-up

- Added exact, one-shot, local English voice commands for answering or declining one eligible ringing audio call, with a short-lived single-use Telecom call grant and lifecycle cancellation. The protected InCallService is intentionally disabled (no default-dialer role request) until the complete phone UI and device acceptance are ready. This is a non-operational integration foundation, not shipped call handling.

### M28.4 follow-up

- Added configurable, session-local caller announcement defaults, contact-label exceptions, optional quiet hours and priority exceptions, with a text-only rule preview. Applying changes revokes announcement consent until explicitly re-enabled. Exact contact labels are not verified caller identities; no phone numbers, call history or cloud processing are added. All calls remain allowed and M28.3 call control remains disabled.

### M28.5 follow-up

- Added a native Android phone developer preview: ACTION_DIAL prefill and confirmed Telecom placement, explicit default-phone role selection, notification-based incoming/ongoing UI, touch call controls and one-shot on-device voice answer/decline for a sole eligible audio call. The preview is opt-in **debug only**; release manifest and readiness gate remain disabled. Native compilation/merged manifest CI and emulator/physical acceptance remain required. No call log, video/conference UI or emergency behavior validation yet.

Version remains RC.1 until the required acceptance checks and maintainer release decision.


### M30.1 follow-up

- Unified typed/reviewed voice requests through a bounded intent planner; added common paraphrases, up to three independent read-only tool requests, application status and notification configuration readouts.
- Preserved owner-scoped local adapters, explicit public web search, device-local call confirmation, action-proposal review, replay and private-history isolation. Compound writes, public search and mixed calls require separate requests. No hands-free or contextual multi-turn execution yet.


### M30.2 follow-up

- Added owner-locked, bounded same-conversation intent reconstruction and contextual Gmail, Calendar, job-search, monitoring and explicit public-search follow-ups, including two-turn named Calendar proposals. Added a context reset and fresh approval gating for monitoring; no private tool output is reused as an action parameter.
- No new persistence schema or credentials; existing run markers isolate tool turns from generic model history. Database integration and real-device/provider verification remain pending.

### M30.3 follow-up

- Added opt-in foreground conversational voice sessions over the existing serial on-device recognition and native speech engine, with automatic contextual turn-taking, readable narration, deliberate interruption, exact local stop commands, per-turn action-proposal opt-in, and session/time limits.
- Preserved text, reviewed dictation, one-shot voice, contact confirmation, and approvals. Navigation, backgrounding, failures and uncertain request outcomes stop automatic listening. No wake word or background capture yet; native device acceptance remains pending.

### M30.4 follow-up

- Added session-only, explicitly armed foreground “Hey Buddy” activation in chat using the existing on-device recognition adapter.
- Exact wake phrase, no ambient transcript storage or API transmission, bounded recognition windows, shared voice lock, and safe handoff to M30.3; no implicit action approval or dialing.
- Added visible disarm controls, permission rechecks, lifecycle cancellation, keyboard/manual voice fallbacks, regression tests and physical-device acceptance steps.
- This is an ASR-based foreground preview, not a dedicated always-on keyword engine. Locked-screen support, battery measurements and real-device wake recognition remain pending.

### M30.5 follow-up

- Android optional system-assistant activity and protected Quick Settings tile, both unlock-first; sanitized, one-use entry to authenticated Hands-free UI without automatic capture or actions.
- Independent optional charging-screen lease (foreground + unlocked + plugged, 15-minute bound, native teardown on power/lock/background), preserves M30.3/M30.4 consent and limits.
- Keyboard and manual voice fallbacks for unsupported devices, default-assistant revocation and tile removal guidance, native compile/manifest CI and lease tests.
- No always-on locked-screen keyword recognition, no background microphone service, and no new backend credentials. Native compile and physical device/OEM behavior remain to be verified.

### F1 — Validated semantic intent routing

- Preserve deterministic commands, contextual follow-ups, specific clarifications and existing approval gates.
- For unmatched, short, personal-tool requests, classify the current user message with the configured AI provider. Strictly validate the result, ground supported date windows in user text, and dispatch only existing owner-scoped read operations. No model-selected writes, web search, jobs or credentials.
- Add local career-focused inbox questions and priority digest paraphrases. Career matches use bounded keyword estimates, not verified sender or interview status.
- Persist semantic read/clarification provenance with the completed run, exclude those turns from later model history and account for classification usage. Clarify on invalid output, timeout or unsupported filters.

### F2 — Automatic search for current public information

- Recognize public current-information questions in chat and opted-in locked voice, preserving deterministic local tools and approval gates.
- For unmatched public freshness cues, use a bounded strict intent classification and the original user-authored query; never generate search strings from private history or model output. Keep existing evidence and source validation.
- Cover live scores, weather, news, prices/rates, software releases and officeholders, and test private/mixed inputs, failure, cancellation, consent, provenance and replay.

### F3 — Multi-turn task execution and clarification

- Collect Calendar event fields from sequential explicit user turns, with local clarification, cancellation, stale-context isolation and relative-date rollover checks. Final chat proposals and locked-screen preview confirmations retain the existing permission boundaries.
- Restore validated semantic read/web context without a second classifier call; refine Gmail counts without expanding the selected time window. Added regression coverage for multi-turn slots, permission, idempotency, owner isolation, ambiguous inputs and locked lease expiry.

### F4 — Gmail intelligence
- Add bounded inbox sender/subject filters, yesterday/rolling seven-day windows, and action, deadline, reply, interview, assessment, offer, finance and importance focus.
- Preserve filters in contextual refinements, validate Gmail candidates locally, and extract literal action/timing evidence before ranking highlights.
- Surface action cues in written and spoken opted-in briefings without new OAuth scopes, model disclosure, or automatic writes.

### F5 — Natural Calendar scheduling
- Resolve supported relative days, weekdays, explicit named dates, spoken times and fractional duration/reminder phrases through shared validated Calendar parsing.
- Reuse bounded multi-turn drafts and approval-controlled chat/locked voice, with exact timezone-aware reminder previews, no inferred missing date or time, and no new permissions. Clarify unsupported or ambiguous inputs and test rollover, DST, consent and mixed requests.
