# V1 release acceptance ledger (F1–F21)

**Audit baseline (2026-12-29):** main `37f2bdd221fae832df0793ada31e9d3bafaa7474` (through R4); R5 head `19d991969293094b89878e252412e70301260d3e` is reviewed separately because PR #89 was open at audit time; all four of its workflows passed. The changes accompanying this ledger are **proposed**, not yet in main. No release readiness is claimed. PR #89 subsequently merged into main (`2bce8ebce42cd15fdd75b2fa7dd97f67b4bc176b`); historical baseline statuses are retained below.

## Immutable original roadmap

The following task titles were recovered from the original 21-item remediation roadmap. Titles are reproduced verbatim. The nine underlying audit findings are summarized below; the 21 tasks are the remediation roadmap, not 21 separate audit findings. Later F/R milestone labels drifted from these IDs. Do not replace or renumber the original rows.

| ID | Original task |
|---|---|
| F1 | Intelligent semantic intent recognition and reliable tool routing |
| F2 | Automatic web search recognition for real-time questions |
| F3 | Multi-turn task execution and clarification of missing information |
| F4 | Shared conversational context across Gmail, Calendar, alarms and tools |
| F5 | Gmail summarization coverage, pagination and date-based retrieval |
| F6 | Secondary Gmail account restriction and authorization |
| F7 | Flexible natural-language Calendar scheduling |
| F8 | Conversational reminder creation and standalone alarms |
| F9 | Continuous interactive daily briefing conversations |
| F10 | Persistent, account-specific Memory and Actions preferences |
| F11 | Persistent, consent-controlled Hey Buddy listening |
| F12 | Microphone lifecycle, battery optimization and background recovery |
| F13 | Continuous locked-screen conversations and automatic rearming |
| F14 | Natural-language contact resolution and outgoing calls |
| F15 | Authorized incoming-call answering and rejection |
| F16 | Reliable microphone recovery and automatic rearming after calls |
| F17 | Firebase notification delivery diagnostics and recovery |
| F18 | Alarm reliability, reboot recovery and timezone handling |
| F19 | End-to-end integration and regression testing |
| F20 | Comprehensive repository, architecture and security audit |
| F21 | Physical-device acceptance, remaining bug fixes and V1 release preparation |

## PR provenance

| PR | Status at baseline | Actual scope, irrespective of title |
|---|---|---|
| [#85](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/85) R1 | Merged: `bec761f` | Secondary-email OAuth binding, historical date/search pagination, typed Gmail tool context and Calendar proposal handoff (F3–F7). Migration 0022 and owner isolation. |
| [#86](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/86) R2 | Merged: `163125c` | Standalone reminder drafts and approvals, native device alarms, action-enabled briefing follow-ups (F3, F7–F9, F18). |
| [#87](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/87) R3 | Merged: `d6dab52` | Historical Gmail aggregation, locked standalone alarms, unified briefing conversation, bounded native recovery (F4–F5, F8–F9, F12–F13, F18). |
| [#88](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/88) R4 | Merged: `37f2bdd` | Contact disambiguation, caller announcements, gated dialer candidate and post-call recovery (F14–F16). |
| [#89](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/89) R5 | Open: `19d9919` | Account/origin-bound settings, fail-closed stale retries, Firebase registration repair, alarm reconciliation and timezone diagnostics (F10, F17–F18). Not main until merged. |

## Requirement-by-requirement evidence

Status definitions: **Implemented** means source and regression coverage support the scoped capability, not that a live OAuth/phone/provider test passed. **Partial** means an implementation limitation or a remaining integration/device gate. **Missing** means no required independent acceptance evidence. **Proposed** is code in this PR only. Paths below are repository-relative; native assistant/telephony references are under their respective `mobile/modules/buddy-*/android/src/main/java/com/mahapatraa/buddy/*/` (matching test files are in `src/test/java`).

| ID | Status on baseline including separately indicated R5 | Source and test evidence | Remaining limitation / action |
|---|---|---|---|
| F1 | Implemented, bounded | Existing `backend/src/agents/semantic-intent.ts`, `natural-intent.ts`, `planner.ts`, `backend/src/services/chat.service.ts`; `backend/tests/agents/semantic-intent.test.ts`, `natural-intent.test.ts`, `planner.test.ts`. #85/#86/#87 extend deterministic Gmail and calendar/reminder routing. | Structured semantic fallback is allowlisted and rejects ambiguous/multi-intent, destructive and unsupported requests. It is not a guarantee of every possible English phrasing; clarify rather than silently guess or write. |
| F2 | Implemented, live verification pending | Existing `backend/src/integrations/web-search/freshness.ts`, `service.ts`, `backend/src/services/chat.service.ts`; `backend/tests/web-search/freshness.test.ts`, `web-search.test.ts`, locked search tests in `backend/tests/voice/locked-tools.test.ts` (#87 integrates locked scope). | Freshness classification, enabled provider, source verification; evidence failure is reported honestly. Real scores/current questions and grounded citations need a live provider test. |
| F3 | Implemented, bounded | #85–87 `backend/src/agents/context.ts`, `planner.ts`, `reminder-draft.ts`, `backend/src/integrations/calendar/draft.ts`; `backend/tests/agents/context.test.ts`, `r2-reminders.test.ts`, `backend/tests/calendar/draft.test.ts`. | Context is limited to the immediately preceding valid turns and a TTL. Failed/unrelated turns clear drafts. No blanket ability to execute arbitrary sequential side effects. |
| F4 | Partial → improved here | #85 `backend/src/agents/tool-context.ts`, `context.ts`, `commands.ts`, migration 0022; #86/#87 `mobile/src/briefing-followup.ts`. `backend/tests/gmail-digest/r1.test.ts`, `backend/tests/chat/chat.integration.test.ts`, `mobile/tests/briefing-followup.test.ts`. | Before: typed Gmail interview/assessment → Calendar, no typed Gmail → standalone alarm follow-up; briefing local topics not shared with model. **Proposed:** typed Gmail → standalone alarm (explicit time, same binding, proposal), snapshot-specific email follow-ups; no raw email context in LLM. Arbitrary cross-tool reference resolution is still intentionally bounded. |
| F5 | Partial → expanded here | #85/#87 `backend/src/integrations/gmail-digest/{scan,history,digest,service}.ts`, `backend/src/agents/commands.ts`; `backend/tests/gmail-digest/{r1,digest,f4}.test.ts`. `backend/src/briefings/service.ts` previously still used older cap. | **Proposed:** unnumbered recent/unread/date requests aggregate up to 250; recurring digest expansion is separately opted in via 0023, old consent stays at 25; ten saved highlights plus spoken follow-ups. Above 250/timeout, label partial; chat continuation available where provider cursor exists. Gmail paging is not a snapshot; combined counts can overlap if mailbox changes. Subjects/snippets and local estimates, not full-message AI analysis; separate existing email analysis consent is unchanged. |
| F6 | Implemented; live OAuth pending | #85 `backend/src/integrations/google/service.ts`, `oauth-client.ts`, `backend/src/routes/google.routes.ts`, `mobile/src/GmailScreen.tsx`, migration 0022; `backend/tests/google/google.integration.test.ts`, `google.test.ts`. #89 UI lifecycle. | User declares the exact secondary mailbox; Google identity must match, and each connection gets its own binding. The software cannot independently know which mailbox is personally considered primary. Disconnect/reconnect and verify mismatched account rejection on fixtures. |
| F7 | Implemented, device/provider pending | #85/#86 `backend/src/integrations/calendar/{date-time,draft,event,event-speech,service}.ts`, `backend/src/agents/context.ts`, `backend/src/approvals/actions.ts`; #87 `backend/src/voice/locked-voice.ts`, `locked-tools.ts`; `backend/tests/calendar/{draft,event,calendar.integration}.test.ts`, `backend/tests/voice/locked-tools.test.ts`. | Needs Calendar write OAuth + exact preview approval, scoped spoken confirmation while locked. Reject ambiguous dates, past times, invalid DST. No silent writes. |
| F8 | Implemented, device pending | #86 `backend/src/agents/reminder-draft.ts`, `backend/src/approvals/actions.ts`, `mobile/src/approval-alarm.ts`, native `EventAlarm.kt`/`EventAlarmPolicy.kt`; #87 native `PublicVoiceSession.kt` and `backend/src/voice/locked-voice.ts`; `backend/tests/agents/r2-reminders.test.ts`, `backend/tests/approvals/r2.integration.test.ts`, `mobile/tests/{event-alarm,approval-alarm}.test.ts`, native EventAlarmPolicyTest. | Separate Calendar-independent locked and unlocked device alarms; verify real ringing, snooze and dismissal, network loss, reboot, permission denial and confirmed-versus-cancelled requests. |
| F9 | Partial → improved here | #86/#87 `mobile/src/BriefingsScreen.tsx`, `briefing-followup.ts`, `briefing-voice.ts`, `backend/src/services/chat.service.ts`, native `BriefingAlarm.kt`; `mobile/tests/{briefing-followup,briefing-voice,briefing-alarm}.test.ts`. | **Proposed:** answer focused/numbered/remaining email questions locally against the accepted snapshot, maintain scoped chat follow-ups and approvals. Does not expose snapshot/raw email to a model, or infer arbitrary actions from saved email. Native alarm answer/unlock, mic/TTS and real follow-up conversation remain unverified. |
| F10 | Partial on main / implemented in proposed #89 | `mobile/src/preferences.ts`, `App.tsx`, `session.ts`, `mobile/tests/preferences.test.ts` (#89). | Restores on same account/origin and session restart; explicit sign-in/sign-out, failed persistence, scope revocation fail closed. Does not restore authorization grants. Verify on phone after R5 merge. |
| F11 | Partial → expanded here | #87 native `HandsFreeWake.kt`, `PublicVoiceSession.kt`; `mobile/src/HandsFreeScreen.tsx`, `backend/src/voice/locked-voice.ts`; native `HandsFreeWakePolicyTest.kt`, `backend/tests/voice/locked-voice.test.ts`. | Before: 15/30 min battery, up to 240 min charging. **Proposed:** explicitly arm up to 480 minutes in either power mode; default stays 15 min; 120 total AI requests/resets and scoped write/search limits unchanged. No silent renewal/automatic restart after reboot/process death; device power policies may interrupt it; physical overnight test pending. |
| F12 | Partial | #87 `HandsFreeWake.kt`, `OfflineWakeEngine.kt`, `PublicVoiceSession.kt`, `HandsFreeWakePolicy.kt`; `mobile/src/native-voice.ts`, `voice-conversation.ts`, `voice-window.ts`; native `HandsFreeWakePolicyTest.kt`, `mobile/tests/{voice,voice-conversation,voice-window}.test.ts`. | Bounded recognition retries, mic ownership/generation, battery diagnostics and user-directed Android setting fallback. Foreground service uses START_NOT_STICKY; no mic silently restarts after process termination, revoked consent or reboot. Samsung/OEM recovery and battery policy require real-device testing. |
| F13 | Partial → improved here | #87 `HandsFreeWake.kt`, `PublicVoiceSession.kt`, `PublicVoicePolicy.kt`, `backend/src/voice/locked-voice.ts`; native `PublicVoicePolicyTest.kt`, `backend/tests/voice/locked-voice.test.ts`. #88 post-call behavior. | Multiple turns, wake-prefix single utterance, reset/auto-rearm within original grant. Proposed longer grant does not remove safety quotas. Locked Gmail/memory reads still require unlock; public questions and separately scoped writes allowed. Real locked mic/TTS/auto-rearm test pending. |
| F14 | Implemented, device pending | #88 native `LockedCall.kt`, `LockedCallPolicy.kt`, `PublicVoiceSession.kt`; `mobile/src/telephony.ts`, `mobile/src/native-telephony.ts`; native LockedCallPolicyTest, `mobile/tests/{telephony,native-telephony}.test.ts`. | Resolve saved names/ambiguity locally, speak exact choice, require confirmation; no raw/emergency dialing through voice. Verify device role/contact permission, native SIM/Telecom behavior. |
| F15 | Partial / release blocker for this optional feature | #88 `mobile/modules/buddy-telephony/android/build.gradle`, `src/dialerPreview/AndroidManifest.xml`, native `BuddyInCallService.kt`, `BuddyDialerActivity.kt`, `DialerPolicy.kt`, `mobile/src/IncomingCallControlScreen.tsx`, `scripts/check-dialer-merged-manifests.py`; native DialerPolicyTest, `mobile/tests/dialer-preview-config.test.js`, `incoming-call-control.test.ts`. | Authorized candidate supports answer/reject and native role. Ordinary release deliberately disables replacement dialer; no verified physical call behavior, full phone/emergency/unsupported call-type lifecycle acceptance. DO NOT remove gating or enable by default before separate candidate physical acceptance and review. Not fulfilled by a normal release APK. |
| F16 | Partial | #88 native `LockedCall.kt`, `PublicVoiceSession.kt`, `LockedCallPolicy.kt`; #87 `HandsFreeWake.kt`/`HandsFreeWakePolicy.kt`; native `LockedCallPolicyTest.kt`, `HandsFreeWakePolicyTest.kt`, telephony `CallLifecyclePolicyTest.kt`. | Pause mic during observed call; require actual busy→stable idle, unexpired consent and backend reset; otherwise stop. Verify real incoming and outgoing calls, second call, SIM cancellation and expiry. |
| F17 | Partial on main / diagnostics improved in #89 | `backend/src/integrations/notifications/{fcm,service,repository}.ts`, `mobile/src/native-push.ts`, `mobile/src/push-manager.ts`, `mobile/src/NotificationsScreen.tsx`, `mobile/tests/push-manager.test.ts`, `backend/tests/notifications/service.test.ts`. #89 repair and status/failure handling. | Correlates device-observed receipt, not just FCM acceptance; local channel tests and token replacement. Must physically test foreground/background/locked; backend acceptance is not delivery proof. |
| F18 | Partial on main / reconciliation improved in #89 | #86/#87 native `EventAlarm.kt`, `BriefingAlarm.kt`, `EventAlarmPolicy.kt`, `BriefingAlarmPolicy.kt`; #89 `mobile/src/alarm-reconciliation.ts`, `event-alarm.ts`, `briefing-alarm.ts`; `backend/src/briefings/schedule.ts`, `backend/tests/briefings/briefings.test.ts`, `mobile/tests/alarm-reconciliation.test.ts`, native alarm policy tests. | Reboot/timezone handling, permission/status reconciliation and explicit stale cancellation implemented. Exact alarm permission, local/UTC scheduling, DST, reboot, time changes and sound/lock screen need device tests. No guaranteed ringing if system suppresses alerts. |
| F19 | Partial | Prior PRs #85–88 passed their four CI workflows; #89 open at audit. `backend/tests/e2e/{mobile,worker}.integration.test.ts`, `backend/tests/chat/chat.integration.test.ts`, `backend/tests/security/security.test.ts`, `.github/workflows/{backend-ci,mobile-ci,native-dialer-ci,deployment-ci}.yml`, `scripts/device-acceptance.mjs` and test. | New local backend/mobile and script regression suites passed; database/Redis integration, release export/native compilation and CI of new branch must pass. Live device/provider end-to-end is not complete. |
| F20 | Partial / independent audit outstanding | This ledger captures the original roadmap audit and checks actual source/tests against all rows; `SECURITY_AUDIT.md`, `OPEN_SOURCE_READINESS.md`, `backend/src/agents/semantic-intent.ts`, `backend/src/voice/locked-voice.ts`, `backend/src/integrations/google/service.ts`, `backend/tests/security/security.test.ts`, `scripts/check-repository-secrets.mjs`. | Existing review is not a new independent technical sign-off, penetration test, all-history secret scan or production deployment verification; those remain gates. Keep monolith. |
| F21 | Missing physical acceptance evidence | #87–88 `V1_DEVICE_ACCEPTANCE.md`, `scripts/device-acceptance.mjs`, `scripts/verify-android-device.mjs`, corresponding tests. | No physical device/API credentials in this environment. Keep RC; after #89 and follow-up PR merge + green CI, build one signed candidate, execute all 32 rows with observed evidence, then fix failures. No stable release now. |

## Nine original audit themes (paraphrased, not invented additional roadmap IDs)

1. Phrase-sensitive routing and real-time questions → F1–F3.
2. Short lock-screen wake leases → F11–F13 (eight-hour option added here, not yet device-proven).
3. Locked natural-language scheduling, missing fields, precise approval → F3/F7/F8.
4. Disabled incoming-call control in ordinary release → F14–F16; candidate gating retained.
5. One-shot briefing and weak follow-up context → F4/F9.
6. Gmail scan/highlight caps, date/history, secondary account → F5/F6; expanded opt-in, still bounded.
7. Limited job sources, no broad job autofill/auto-apply → user explicitly deferred job application automation/S3. Existing discovery remains unchanged.
8. Resetting Memory/Actions toggles → F10 (#89).
9. FCM acceptance ≠ receipt; physical alarms, phone/wake and ringing unverified → F12/F15–F21.

## Release gate and implementation decisions

- No automatic approval, raw Gmail-to-model sharing, unbounded reads, background microphone renewal, or silent call placement. Existing secondary-only read-only OAuth and scope-specific permissions are retained. Expanded scheduled Gmail coverage is a new opt-in, migration defaults false, and disabling/revoking clears it. The expanded digest uses the existing bounded scan and redacts the saved highlights; 250 is a per-scan cap, not a promise to summarize an unlimited mailbox. Older app builds need upgrading to display expanded digest counts.
- The original 15-minute default wake authorization is preserved. User explicitly chooses longer durations; per-session action, search, and AI limits do not grow with the 8-hour duration. Android may stop listening early. Check actual overnight performance.
- No job automation, S3, new services or data storage providers added. No ordinary-release dialer enablement until physical candidate validation.
- Local verification: backend typecheck/build/migration metadata check and 514 unit tests; mobile typecheck and 252 unit tests; 28 script tests (unit/synthetic, no device); native config metadata/autolinking checks passed (not a native compilation). PostgreSQL/Redis integration, deployment, native compilation and real device/provider evidence must come from CI and physical testing; never mark these as done without results.
- Merge review order: #89 has merged into main; this separate follow-up depends on its changes to mobile files and targets main. Rerun checks against this exact head. Do not merge automatically.
- Next work follows these original F IDs: collect F12/F13/F15/F16/F17/F18 device evidence, finish F19 and independent F20, then F21. No more renumbered R tasks and no stable release prep on the basis of green unit tests alone.

## Expanded F4/F5/F9 acceptance checklist (implementation baseline 2dbdc03)

This checklist is recorded before source changes. PR #91 is merged; historical statuses above retain their original baseline. No new implementation is presumed complete.

- [ ] G1: oldest unread within scope, configurable bounded batches, durable account/binding checkpoint and cross-run deduplication; distinguish new vs already summarized.
- [ ] G2: deterministic interview, assessment, deadline and actionable priority; historical dates, sender filters, pagination, read-only secondary OAuth; no automatic read marking; compact context and honest partial/failure status.
- [ ] C1: permission-gated native missed-call history, name/number where permitted, time/count, local new-vs-seen history; unknown/denied/unavailable; reusable interface; no ordinary dialer enablement.
- [ ] R1: today's/upcoming Calendar, deadlines/conflicts, pending Buddy reminders and standalone alarms; recurring/all-day/cancelled/timezone; existing write approval.
- [ ] B1: four-source structured briefing, concurrent independent reads, cross-source deduplication, urgency/relevance/time ordering and grounded narration.
- [ ] B2: multiple schedules, fresh on-demand, alarm delivery/notification/snooze/dismissal, independent source failures.
- [ ] F1: ongoing authorized session; detail interview, missed callers, next meeting, second email, other unread, relative interview alarm, Calendar creation, callback; stable reference resolution and reusable lock-screen boundary.
- [ ] F2: existing LLM semantic routing; deterministic schema-validated permission-checked execution; exact explicit approval for writes/calls; no raw private content in model.
- [ ] S1: account isolation, OAuth, Memory/Actions consent, injection resistance, expired/revoked credentials, retries/partial results, idempotency, mic/alarm/notification regression.
- [ ] T1: unit/integration/regression for all new paths, backend/mobile/database/native/deployment CI; distinguish physical/live validation.
- [ ] D1: evidence and limitations, separate unmerged PR, monolith, no new paid dependencies, job applications/S3/unrelated changes or local APK required.
