# F20 current criterion ledger

Baseline is immutable in [F20_BASELINE.md](F20_BASELINE.md). Unchanged rows retain baseline evidence; status changes require dated evidence in RELEASE_ACCEPTANCE.md.

| ID | Requirement | Original | Current |
|---|---|---|---|
| F1.1 | Deterministic routing, replay and trace | FULFILLED | FULFILLED |
| F1.2 | Semantic recovery of paraphrases using existing LLM | PARTIAL | FULFILLED |
| F1.3 | Strict intent schema, ambiguity, unsupported/destructive requests | FULFILLED | FULFILLED |
| F1.4 | Minimal model inputs and usage accounting | PARTIAL | FULFILLED |
| F2.1 | Explicit and automatic fresh public queries | FULFILLED | FULFILLED |
| F2.2 | User-grounded search, provenance, citations and limits | PARTIAL | FULFILLED |
| F2.3 | Web outage and untrusted-source handling | FULFILLED | FULFILLED |
| F3.1 | Clarify event and reminder slots over turns | FULFILLED | FULFILLED |
| F3.2 | Cancel, expire, roll over and invalidate drafts | FULFILLED | FULFILLED |
| F3.3 | Bind retry to same request, permissions and account | PARTIAL | FULFILLED |
| F4.1 | Persist bounded Gmail-to-Calendar references | FULFILLED | FULFILLED |
| F4.2 | Fresh explicit queries replace old briefing references | FULFILLED | FULFILLED |
| F4.3 | Pronouns, ordinals, named ambiguity and pagination across sources | PARTIAL | FULFILLED |
| F4.4 | Contextual reminder and Calendar proposals | PARTIAL | FULFILLED |
| F4.5 | Callback references and explicit handoff | FULFILLED | FULFILLED |
| F4.6 | Semantic action identity across legacy/current approvals | PARTIAL | FULFILLED |
| F5.1 | Oldest unread ordering in the requested scope | PARTIAL | FULFILLED |
| F5.2 | Small configurable batches, efficient deterministic filtering | PARTIAL | FULFILLED |
| F5.3 | Durable owner/mailbox checkpoints, concurrency and deduplication | FULFILLED | FULFILLED |
| F5.4 | Historical reconciliation and invalid cursor recovery | FULFILLED | FULFILLED |
| F5.5 | Previously summarized vs new unread | PARTIAL | FULFILLED |
| F5.6 | Sender, subject and natural date ranges | PARTIAL | FULFILLED |
| F5.7 | Historical pagination, continuation and truthful limits | PARTIAL | FULFILLED |
| F5.8 | Interview, assessment, priority, deadline and action evidence | PARTIAL | FULFILLED |
| F5.9 | Revocation, retries, partial data and provider errors | FULFILLED | FULFILLED |
| F6.1 | Secondary Gmail restriction and identity matching | PARTIAL | FULFILLED |
| F6.2 | OAuth state, PKCE, scope, credential storage and revocation | FULFILLED | FULFILLED |
| F6.3 | Read-only access, no automatic read flags, explicit model consent | FULFILLED | FULFILLED |
| F7.1 | Flexible event dates, speech, time, duration and reminders | PARTIAL | PARTIAL |
| F7.2 | Timezone, DST and ambiguous or past time | FULFILLED | FULFILLED |
| F7.3 | Write OAuth, exact approval, idempotent Calendar creation | FULFILLED | FULFILLED |
| F7.4 | Event-linked local alarm handoff | PARTIAL | FULFILLED |
| F8.1 | Conversational reminders and standalone ringing without Calendar | FULFILLED | FULFILLED |
| F8.2 | Manual, chat and voice proposals and explicit approval | PARTIAL | FULFILLED |
| F8.3 | Server reminder jobs vs native registration and error truth | FULFILLED | FULFILLED |
| F9.1 | Concurrent structured aggregation and on-demand refresh | FULFILLED | FULFILLED |
| F9.2 | Today/upcoming, recurring, all-day, cancelled and timezones | PARTIAL | PARTIAL |
| F9.3 | Deadline extraction and scheduling conflicts | PARTIAL | PARTIAL |
| F9.4 | Pending reminders and standalone alarms in briefing | FULFILLED | FULFILLED |
| F9.5 | Missed-call authorization, availability, unknown callers | PARTIAL | PARTIAL |
| F9.6 | Missed-call details, repetitions, privacy and new/seen tracking | PARTIAL | PARTIAL |
| F9.7 | Cross-source matching, provenance and ambiguity | PARTIAL | PARTIAL |
| F9.8 | Urgency, chronology, grounded concise spoken narrative | PARTIAL | PARTIAL |
| F9.9 | Multiple schedules, delivery, snooze, dismiss | FULFILLED | FULFILLED |
| F9.10 | Partial-source failure and independent controls | FULFILLED | FULFILLED |
| F9.11 | Continuous authorized follow-ups and semantic tools | FULFILLED | FULFILLED |
| F9.12 | Real examples including interview, second email, next meeting and sleep window | PARTIAL | PARTIAL |
| F10.1 | Preference storage, same-session restore and origin isolation | FULFILLED | FULFILLED |
| F10.2 | Revocation, write failure, deletion and stale retries | PARTIAL | FULFILLED |
| F10.3 | Memory usage, retrieval, deletion and history boundaries | PARTIAL | PARTIAL |
| F11.1 | System assistant role entry, protected service, no assist payload | FULFILLED | FULFILLED |
| F11.2 | Explicit foreground arming, local wake, stop and expiry | FULFILLED | FULFILLED |
| F11.3 | Persistent listening and role-loss behavior under OS control | PARTIAL | PARTIAL |
| F12.1 | Exclusive mic, recognition/TTS and interruption fencing | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F12.2 | Bounded retry, stalled capture and safe recovery | FULFILLED | FULFILLED |
| F12.3 | Battery, charging-only, status, background restart limits | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F13.1 | Public locked multi-turn session, scoped quotas, stop/rearm | FULFILLED | FULFILLED |
| F13.2 | Locked web, Calendar, reminders and standalone create | FULFILLED | FULFILLED |
| F13.3 | Explicit private scopes, auth-per-use and owner/session binding | FULFILLED | FULFILLED |
| F13.4 | Private Gmail/Calendar historical filters, pages and references | PARTIAL | FULFILLED |
| F13.5 | Private device reads, memory and reminder consent | PARTIAL | DEVICE_VERIFICATION_REQUIRED |
| F13.6 | Authenticated unlocked fallback and no unintended submission | FULFILLED | FULFILLED |
| F13.7 | Private session expiry, revocation and interruption | PARTIAL | DEVICE_VERIFICATION_REQUIRED |
| F13.8 | Actual locked speech and authentication behavior | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F14.1 | Local natural contact resolution and ambiguous names/numbers | FULFILLED | FULFILLED |
| F14.2 | Contextual contact references and callback | FULFILLED | FULFILLED |
| F14.3 | Exact single-use approval, revalidation and outgoing routing | FULFILLED | FULFILLED |
| F14.4 | Real outgoing contact permission, SIM and role behavior | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F15.1 | Incoming call identification, local rules and announcement | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F15.2 | Authorized ringing-call answer/reject, one shot and revoke | PARTIAL | PARTIAL |
| F15.3 | Production gating, safe default Phone fallback and role handling | FULFILLED | FULFILLED |
| F15.4 | Real incoming-call lifecycle | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F16.1 | Call interruption and invalidation of pending/private actions | FULFILLED | FULFILLED |
| F16.2 | Busy to stable idle, same-grant rearm and conversation resumption | FULFILLED | FULFILLED |
| F16.3 | Physical audio focus, repeated calls and failures | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F17.1 | Push opt-in, encrypted registration and account boundaries | FULFILLED | FULFILLED |
| F17.2 | Token rotation, invalidation and stale retry fencing | FULFILLED | FULFILLED |
| F17.3 | Durable bounded backoff, ambiguity and duplicate prevention | FULFILLED | FULFILLED |
| F17.4 | Device receipt vs provider acceptance and posting diagnostics | FULFILLED | FULFILLED |
| F17.5 | Locked notification privacy, channels and legacy fallback | FULFILLED | FULFILLED |
| F17.6 | Real FCM foreground/background/terminated delivery | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F18.1 | Exact alarm permission, diagnostics and notification controls | FULFILLED | FULFILLED |
| F18.2 | Reboot, package, timezone, clock and permission recovery | FULFILLED | FULFILLED |
| F18.3 | Snooze, dismissal, duplicates, missed occurrences | FULFILLED | FULFILLED |
| F18.4 | Daily/weekday conversational series creation and zone | FULFILLED | FULFILLED |
| F18.5 | Ordinary edits, contextual cancellation and stale protection | PARTIAL | FULFILLED |
| F18.6 | Locked edit consent, local preview, exact fresh proof | FULFILLED | FULFILLED |
| F18.7 | Locked commit revalidation, rollback, cancellation and fallback | FULFILLED | FULFILLED |
| F18.8 | Foreground Calendar follow with original offset and exact binding | FULFILLED | FULFILLED |
| F18.9 | Scoped background grant, scheduler, offline and cancellation | PARTIAL | PARTIAL |
| F18.10 | Physical delivery, ringing, reboot and Doze behavior | DEVICE_VERIFICATION_REQUIRED | DEVICE_VERIFICATION_REQUIRED |
| F19.1 | Unit, regression, API/database and queue coverage | FULFILLED | FULFILLED |
| F19.2 | Cross-tool interview, approval and briefing integration | PARTIAL | PARTIAL |
| F19.3 | Security, owner change, provider failures and negative cases | PARTIAL | PARTIAL |
| F19.4 | Mobile/native F11–F16 integrated mic and call recovery | MISSING | MISSING |
| F19.5 | F17–F18 integrated retry, reconciliation and alarm lifecycle | PARTIAL | PARTIAL |
| F19.6 | Exact revision CI and reproducibility | PARTIAL | PARTIAL |
| F19.7 | Completeness of original subrequirement recovery | UNVERIFIED | UNVERIFIED |

## Current feature counts

| Feature | Fulfilled | Partial | Missing | Platform blocked | Device | Unverified | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| F1 | 4 | 0 | 0 | 0 | 0 | 0 | 4 |
| F2 | 3 | 0 | 0 | 0 | 0 | 0 | 3 |
| F3 | 3 | 0 | 0 | 0 | 0 | 0 | 3 |
| F4 | 6 | 0 | 0 | 0 | 0 | 0 | 6 |
| F5 | 9 | 0 | 0 | 0 | 0 | 0 | 9 |
| F6 | 3 | 0 | 0 | 0 | 0 | 0 | 3 |
| F7 | 3 | 1 | 0 | 0 | 0 | 0 | 4 |
| F8 | 3 | 0 | 0 | 0 | 0 | 0 | 3 |
| F9 | 5 | 7 | 0 | 0 | 0 | 0 | 12 |
| F10 | 2 | 1 | 0 | 0 | 0 | 0 | 3 |
| F11 | 2 | 1 | 0 | 0 | 0 | 0 | 3 |
| F12 | 1 | 0 | 0 | 0 | 2 | 0 | 3 |
| F13 | 5 | 0 | 0 | 0 | 3 | 0 | 8 |
| F14 | 3 | 0 | 0 | 0 | 1 | 0 | 4 |
| F15 | 1 | 1 | 0 | 0 | 2 | 0 | 4 |
| F16 | 2 | 0 | 0 | 0 | 1 | 0 | 3 |
| F17 | 5 | 0 | 0 | 0 | 1 | 0 | 6 |
| F18 | 8 | 1 | 0 | 0 | 1 | 0 | 10 |
| F19 | 1 | 4 | 1 | 0 | 0 | 1 | 7 |
| Total | 69 | 16 | 1 | 0 | 11 | 1 | 98 |

Software/evidence gaps (PARTIAL + MISSING): 17. P1 exact-head PR #99 verified and merged. P2 seven assigned criteria implemented and verified: PR #100 merged at 09f5b03fb3ce3fa3656654701f5b47a03302e4ba; [all four exact-head workflows](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/100#issuecomment-8244943309) passed on e15c21b03c5b30692b05ced7ba2f27beb69c0a36. Owner accepted declared-secondary/provider identity boundary for F6.1. P3 adds F1.2, F2.2, F4.3 and F4.4 to the earlier F1.4 and F13.4 transitions. See the 2026-12-31 P3 entry in [RELEASE_ACCEPTANCE.md](RELEASE_ACCEPTANCE.md) and the [PR #101 verification record](https://github.com/MahapatraA/MahapatraA-Personal_Agent_Buddy/pull/101#issuecomment-8257459738) for the controlling commit and checks. The 11 device criteria and one unrecovered criterion remain separate. No scope changes, deferrals or automatic P4.
