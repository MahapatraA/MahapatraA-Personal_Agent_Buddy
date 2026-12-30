# F20 immutable acceptance inventory

Source: Buddy-F20-audit.html, section 03, owner Library version 0; audited main aba5dd9eacb5865b1eec25a3a6a311e2d8e7741e. Verbatim recovered row titles, status, history and textual evidence (links represented by their original paths and lines). No reconstruction of unknown initiating prompts.

98 criteria: 50 FULFILLED, 37 PARTIAL, 1 MISSING, 0 PLATFORM_BLOCKED, 9 DEVICE_VERIFICATION_REQUIRED, 1 UNVERIFIED.

## F1.1 — Deterministic routing, replay and trace
**FULFILLED** History  #74, #91

send → ChatService.send → beginRun locks owner and reserves request/sequence before dispatch. Replay uses stored run and local route metadata. See F3.3 for input equivalence.
Implementation or record
mobile/src/App.tsx:402-514
backend/src/services/chat.service.ts:40-110
backend/src/repositories/conversation.repository.ts:88-155
Related tests
backend/tests/agents/planner.test.ts · L25 ↗
backend/tests/chat/chat.integration.test.ts · L39 ↗

## F1.2 — Semantic recovery of paraphrases using existing LLM
**PARTIAL** History  #74, #92

candidate gates resolveSemanticIntent on vocabulary. A clear recruiter query fell through to ordinary chat before any semantic call (Q1). Coverage of natural paraphrases is incomplete.
Implementation or record
backend/src/agents/semantic-intent.ts:32-49
backend/src/agents/semantic-intent.ts:99-130
backend/src/agents/planner.ts:69-116
Related tests
backend/tests/agents/semantic-intent.test.ts · L32 ↗
backend/tests/agents/natural-intent.test.ts · L59 ↗

## F1.3 — Strict intent schema, ambiguity, unsupported/destructive requests
**FULFILLED** History  #74, #91

blocked and validatedCommand constrain output. planRequest restricts batches and ToolExecutor.execute validates permitted tools. Unsupported high-risk intent cannot become a write merely from a classifier label.
Implementation or record
backend/src/agents/semantic-intent.ts:51-84
backend/src/agents/planner.ts:121-148
backend/src/tools/executor.ts:9-26
Related tests
backend/tests/agents/planner.test.ts · L25 ↗
backend/tests/agents/semantic-intent.test.ts · L32 ↗
backend/tests/agents/orchestrator.test.ts · L17 ↗

## F1.4 — Minimal model inputs and usage accounting
**PARTIAL** History  #74, #92

classifyBriefingFollowup projects counts and positions. Ordinary generation can resend twelve messages, memory and tool results in repeated rounds. Usage events depend on provider fields. No end-to-end budget or minimality proof (R6).
Implementation or record
backend/src/agents/orchestrator.ts:38-68
backend/src/agents/semantic-intent.ts:99-130
backend/src/briefings/semantic.ts:50-80
backend/src/repositories/conversation.repository.ts:110-112
Related tests
backend/tests/agents/orchestrator.test.ts · L17 ↗
backend/tests/briefings/semantic.test.ts · L10 ↗

## F2.1 — Explicit and automatic fresh public queries
**FULFILLED** History  #75

classifyWebCommand and classifyFreshness handle explicit search and guarded current public questions. Weather routed directly. Private-source prompts take separate paths.
Implementation or record
backend/src/integrations/web-search/command.ts:3-61
backend/src/integrations/web-search/freshness.ts:11-35
backend/src/services/chat.service.ts:64-113
Related tests
backend/tests/web-search/freshness.test.ts · L45 ↗
backend/tests/web-search/web-search.test.ts · L22 ↗

## F2.2 — User-grounded search, provenance, citations and limits
**PARTIAL** History  #75

publicQuery bounds the query. validatePoints checks attributed source text, while a supported quote can accompany an unsupported assertion. No independent entailment check (R7).
Implementation or record
backend/src/integrations/web-search/service.ts:17-29
backend/src/integrations/web-search/service.ts:82-119
backend/src/integrations/web-search/command.ts:3-22
Related tests
backend/tests/web-search/web-search.test.ts · L22 ↗

## F2.3 — Web outage and untrusted-source handling
**FULFILLED** History  #75

Provider uses abort and refuses redirects. answer has bounded fallback and gives the summarizer no tools. Tested for malformed results and failure. Accuracy is separate.
Implementation or record
backend/src/integrations/web-search/provider.ts:49-70
backend/src/integrations/web-search/service.ts:82-119
Related tests
backend/tests/web-search/web-search.test.ts · L22 ↗
backend/tests/web-search/freshness.test.ts · L45 ↗

## F3.1 — Clarify event and reminder slots over turns
**FULFILLED** History  #76, #86

planWithContext recovers user slots. stepReminderDraft and stepEventDraft ask for missing fields and return bounded proposals. Series editing has its own path (F18.5).
Implementation or record
backend/src/agents/context.ts:230-269
backend/src/agents/reminder-draft.ts:62-108
backend/src/integrations/calendar/draft.ts:62-140
Related tests
backend/tests/agents/context.test.ts · L12 ↗
backend/tests/agents/r2-reminders.test.ts · L26 ↗
backend/tests/calendar/draft.test.ts · L14 ↗

## F3.2 — Cancel, expire, roll over and invalidate drafts
**FULFILLED** History  #76, #86

Bounded prior turns, age checks, draftDayStillCurrent, explicit cancellation and finishRun context clearing cover ordinary chat rollover and supersession.
Implementation or record
backend/src/agents/context.ts:12-20
backend/src/agents/context.ts:230-269
backend/src/integrations/calendar/draft.ts:146-164
backend/src/repositories/conversation.repository.ts:160-186
Related tests
backend/tests/agents/context.test.ts · L12 ↗
backend/tests/calendar/draft.test.ts · L14 ↗

## F3.3 — Bind retry to same request, permissions and account
**PARTIAL** History  #76, #92, #97

beginRun checks user, text, flags and reference hash. With no briefing flags the hash is null, even for zone-sensitive ordinary input. Changed timezone can replay an old wall-time result (R4).
Implementation or record
backend/src/repositories/conversation.repository.ts:88-107
mobile/src/App.tsx:478-514
Related tests
backend/tests/chat/chat.integration.test.ts · L39 ↗
mobile/tests/api.test.ts · L17 ↗

## F4.1 — Persist bounded Gmail-to-Calendar references
**FULFILLED** History  #85, #92

gmailResultContext and cue store selected identifiers and bounded event evidence. Later proposals use user turns and server records. Timing grammar limits are in F4.4.
Implementation or record
backend/src/agents/tool-context.ts:12-21
backend/src/agents/tool-context.ts:40-64
backend/src/agents/context.ts:165-219
Related tests
backend/tests/agents/context.test.ts · L12 ↗
backend/tests/briefings/reference.test.ts · L7 ↗

## F4.2 — Fresh explicit queries replace old briefing references
**FULFILLED** History  #92, #97

getFreshContext checks owner, age, sequence, binding and consent. publicFreshView and planFreshReference expose only selectable fresh rows. Failures and supersession invalidate old selections.
Implementation or record
backend/src/briefings/fresh-context.ts:15-78
mobile/src/BriefingsScreen.tsx:189-244
Related tests
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
mobile/tests/briefing-query-context.test.ts · L7 ↗

## F4.3 — Pronouns, ordinals, named ambiguity and pagination across sources
**PARTIAL** History  #92, #94

Supports ordinals, pronouns and scoped pages via classifyBriefingFollowup and planFreshContinuation. Page, local and locked contexts differ. No universal last-entity transfer across those sessions. Within a session some valid continuations lose selection (Q5).
Implementation or record
backend/src/briefings/semantic.ts:50-80
backend/src/briefings/fresh-context.ts:64-86
mobile/src/BriefingsScreen.tsx:245-335
backend/src/voice/private-read.ts:40-102
Related tests
mobile/tests/briefing-followup.test.ts · L15 ↗
mobile/tests/briefing-query-context.test.ts · L7 ↗
backend/tests/voice/locked-private.test.ts · L43 ↗

## F4.4 — Contextual reminder and Calendar proposals
**PARTIAL** History  #85, #92

planBriefingReference and planEventReference propose from specific evidence. Explicit UTC and split timing can fail. An unzoned cue proposes fixed duration and lead without source evidence for either (Q4). Preview required.
Implementation or record
backend/src/briefings/reference.ts:13-51
backend/src/agents/tool-context.ts:12-21
mobile/src/BriefingsScreen.tsx:338-391
Related tests
backend/tests/briefings/reference.test.ts · L7 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗

## F4.5 — Callback references and explicit handoff
**FULFILLED** History  #92, #94

followup gates the selected missed-call reference, history availability and user confirmation before system Phone handoff. Requires the eligible build described in F9.5. Handoff does not establish a connected call.
Implementation or record
mobile/src/BriefingsScreen.tsx:307-324
mobile/src/briefing-context.ts:53-81
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyTelephonyModule.kt:125-158
Related tests
mobile/tests/briefing-context.test.ts · L6 ↗
mobile/tests/native-telephony.test.ts · L28 ↗

## F4.6 — Semantic action identity across legacy/current approvals
**PARTIAL** History  #92

semanticActionFingerprint and legacyEquivalentFingerprint cover evidence retained for briefing-bound proposals. propose uses a bounded recent scan conditional on the run hash. Equivalent ordinary requests can bypass semantic comparison. Distinct proposals can hit the scan ceiling (R5).
Implementation or record
backend/src/approvals/actions.ts:35-68
backend/src/approvals/repository.ts:65-115
backend/src/approvals/repository.ts:210-218
Related tests
backend/tests/approvals/approvals.test.ts · L14 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗

## F5.1 — Oldest unread ordering in the requested scope
**PARTIAL** History  #85, #92

oldestUnreadBatch partitions oldest first on initial sweep, including uncounted sender and subject searches. CommandRouter.execute sets oldestUnread only without an explicit limit. Counted requests can take the ordinary bounded path. Scheduled reconciliation alternates newest-arrival and historical passes. scanInboxPages iterates provider order and stops at its limit.
Implementation or record
backend/src/agents/commands.ts:199-230
backend/src/integrations/gmail-digest/incremental.ts:19-64
backend/src/integrations/google/service.ts:139-185
backend/src/integrations/gmail-digest/scan.ts:25-62
Related tests
backend/tests/gmail-digest/incremental.test.ts · L7 ↗
backend/tests/gmail-digest/f4.test.ts · L36 ↗

## F5.2 — Small configurable batches, efficient deterministic filtering
**PARTIAL** History  #92

incrementalUnread limits metadata reads to five in parallel with configurable small output. A small output did not imply small provider work. Q2 recorded 56 sequential list calls within a 25-second budget. The settings screen offers 5, 10, 15 or 25.
Implementation or record
backend/src/integrations/gmail-digest/incremental.ts:19-64
backend/src/integrations/google/service.ts:188-216
backend/src/briefings/service.ts:71-82
mobile/src/BriefingsScreen.tsx:487-494
Related tests
backend/tests/gmail-digest/incremental.test.ts · L7 ↗
backend/tests/gmail-digest/digest.test.ts · L9 ↗

## F5.3 — Durable owner/mailbox checkpoints, concurrency and deduplication
**FULFILLED** History  #92

knownUnread, storeManual and store fence owner, binding and prior revision and commit seen IDs with the snapshot. Competing runs may duplicate network reads. Committed identity is protected.
Implementation or record
backend/src/briefings/repository.ts:117-155
backend/src/briefings/repository.ts:162-188
backend/src/integrations/google/service.ts:188-216
Related tests
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
backend/tests/gmail-digest/incremental.test.ts · L7 ↗

## F5.4 — Historical reconciliation and invalid cursor recovery
**FULFILLED** History  #92

oldestUnreadBatch restarts expired or repeating pages, skips durable IDs, and revisits historic unread in later sweeps. Eventual discovery requires successful subsequent runs. No delivery deadline.
Implementation or record
backend/src/integrations/gmail-digest/incremental.ts:19-64
backend/src/briefings/repository.ts:143-155
Related tests
backend/tests/gmail-digest/incremental.test.ts · L7 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗

## F5.5 — Previously summarized vs new unread
**PARTIAL** History  #92

collect distinguishes fetched, known and newly received. All batch IDs advance regardless of highlight or narration. No separate record of previously summarized unread (Q3, R8). briefingNarration labels partial speech and reads at most five highlights in the Gmail section. That warning does not restore the omitted IDs.
Implementation or record
backend/src/briefings/service.ts:71-82
backend/src/briefings/repository.ts:162-188
backend/src/integrations/gmail-digest/digest.ts:54-70
mobile/src/briefing-voice.ts:19-39
Related tests
backend/tests/gmail-digest/digest.test.ts · L9 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗

## F5.6 — Sender, subject and natural date ranges
**PARTIAL** History  #77, #85, #94

parseHistorySuffix and CommandRouter.execute support explicit dates, sender/subject constraints and bounded relative spans. Last month elicited clarification. Variants such as emailed me can miss Gmail entirely (Q1).
Implementation or record
backend/src/integrations/gmail-digest/history.ts:8-48
backend/src/agents/commands.ts:199-230
backend/src/voice/private-read.ts:59-136
Related tests
backend/tests/gmail-digest/r1.test.ts · L34 ↗
backend/tests/gmail-digest/f4.test.ts · L36 ↗
backend/tests/voice/locked-private.test.ts · L43 ↗

## F5.7 — Historical pagination, continuation and truthful limits
**PARTIAL** History  #85, #92

continuation and planFreshContinuation carry bounded cursor and window. A capped aggregate or exhausted scan budget does not always yield a resumable position for omitted highlights. Completion describes retrieval (Q3).
Implementation or record
backend/src/agents/tool-context.ts:40-64
backend/src/briefings/fresh-context.ts:78-86
backend/src/integrations/google/service.ts:139-185
Related tests
backend/tests/gmail-digest/r1.test.ts · L34 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
mobile/tests/briefing-query-context.test.ts · L7 ↗

## F5.8 — Interview, assessment, priority, deadline and action evidence
**PARTIAL** History  #77, #85, #92

extractActions and classifyDigestMessage detect career, assessment, important and action cues with limited clause timing. Equal action priority can drop an interview after routine reviews. No cross-clause deadline guarantee (Q3–4).
Implementation or record
backend/src/integrations/gmail-digest/understanding.ts:26-44
backend/src/integrations/gmail-digest/digest.ts:25-70
Related tests
backend/tests/gmail-digest/f4.test.ts · L36 ↗
backend/tests/gmail-digest/digest.test.ts · L9 ↗

## F5.9 — Revocation, retries, partial data and provider errors
**FULFILLED** History  #85, #92

access invalidates rejected refresh grants and dependent state. Safe reads have bounded retries and abort. collect reports unavailable or truncated sources. Transient errors need not disconnect the whole account.
Implementation or record
backend/src/integrations/google/service.ts:111-137
backend/src/integrations/google/oauth-client.ts:78-109
backend/src/briefings/service.ts:68-99
Related tests
backend/tests/google/google.test.ts · L23 ↗
backend/tests/google/google.integration.test.ts · L30 ↗
backend/tests/briefings/briefings.test.ts · L17 ↗

## F6.1 — Secondary Gmail restriction and identity matching
**PARTIAL** History  #77, #85

start and complete bind the user-declared secondary address to the provider profile and explicit choice. No independent proof the selected address is secondary to the owner’s other Google accounts. Keep the declaration qualification.
Implementation or record
backend/src/routes/google.routes.ts:14-50
backend/src/integrations/google/service.ts:37-49
backend/src/integrations/google/service.ts:65-94
Related tests
backend/tests/google/google.integration.test.ts · L30 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F6.2 — OAuth state, PKCE, scope, credential storage and revocation
**FULFILLED** History  #85, #92

authorizationUrl, complete and access bind state, PKCE, owner and scope. Protected refresh storage and grant rejection cleanup are present. Live provider revocation propagation and deployed key custody remain unmeasured.
Implementation or record
backend/src/integrations/google/oauth-client.ts:23-45
backend/src/integrations/google/service.ts:37-137
Related tests
backend/tests/google/google.test.ts · L23 ↗
backend/tests/google/google.integration.test.ts · L30 ↗

## F6.3 — Read-only access, no automatic read flags, explicit model consent
**FULFILLED** History  #77, #85

listIds and read use read-only Gmail access. No flag mutation in the inspected flow. preview and analyze separately gate message analysis with consent and binding. Chat retention is a distinct control.
Implementation or record
backend/src/integrations/google/client.ts:45-72
backend/src/integrations/email-intelligence/service.ts:45-79
backend/src/integrations/google/oauth-client.ts:23-45
Related tests
backend/tests/email-intelligence/service.test.ts · L41 ↗
backend/tests/google/google.integration.test.ts · L30 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F7.1 — Flexible event dates, speech, time, duration and reminders
**PARTIAL** History  #78, #86, #92

normalizeEventRequest, parseEventRequest and stepEventDraft handle a range of spoken dates, duration and offsets. Contextual scheduling accepts a narrower date grammar and fixed defaults (Q4).
Implementation or record
backend/src/integrations/calendar/event.ts:64-100
backend/src/integrations/calendar/draft.ts:62-143
backend/src/briefings/reference.ts:13-36
Related tests
backend/tests/calendar/event.test.ts · L15 ↗
backend/tests/calendar/draft.test.ts · L14 ↗
backend/tests/voice/locked-tools.test.ts · L33 ↗

## F7.2 — Timezone, DST and ambiguous or past time
**FULFILLED** History  #78, #86

resolveWallTime and validateEvent reject invalid or ambiguous wall times and stale drafts. This checks a resolved timezone, separate from its omission from ordinary replay identity.
Implementation or record
backend/src/integrations/calendar/event.ts:17-60
backend/src/integrations/calendar/draft.ts:146-164
Related tests
backend/tests/calendar/event.test.ts · L15 ↗
backend/tests/calendar/draft.test.ts · L14 ↗

## F7.3 — Write OAuth, exact approval, idempotent Calendar creation
**FULFILLED** History  #78, #92

createApproved checks write capability and approved payload. createVoice and createManual have distinct confirmation paths. Provider identity and terminal uncertain outcomes bound retries for the same operation. See R5 for separate request IDs.
Implementation or record
backend/src/integrations/calendar/service.ts:37-50
backend/src/integrations/calendar/service.ts:128-185
backend/src/approvals/repository.ts:132-212
backend/src/integrations/calendar/client.ts:37-58
Related tests
backend/tests/calendar/calendar.integration.test.ts · L43 ↗
backend/tests/approvals/approvals.integration.test.ts · L38 ↗
backend/tests/approvals/r2.integration.test.ts · L24 ↗

## F7.4 — Event-linked local alarm handoff
**PARTIAL** History  #86, #95, #97

decideWithAlarm requests separate local registration after server success and reports failure. Production current-state wiring diverges from the revocation regression (R2). No atomic device/server commit. The optional approval-screen alarm is fixed. CalendarScreen separately offers explicit Follow Calendar consent.
Implementation or record
mobile/src/ApprovalsScreen.tsx:32-46
mobile/src/approval-alarm.ts:16-42
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:238-250
mobile/src/event-alarm.ts:50-62
mobile/src/CalendarScreen.tsx:109-150
Related tests
mobile/tests/approval-alarm.test.ts · L20 ↗
mobile/tests/calendar-alarm-reconciliation.test.ts · L6 ↗

## F8.1 — Conversational reminders and standalone ringing without Calendar
**FULFILLED** History  #79, #86, #96

parseReminderRequest → proposal → decideWithAlarm → addStandalone or addRecurring supports ringing without Calendar. Delivery is F18.10.
Implementation or record
backend/src/agents/reminder-draft.ts:62-108
backend/src/agents/commands.ts:38-61
mobile/src/approval-alarm.ts:16-42
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:224-238
Related tests
backend/tests/agents/r2-reminders.test.ts · L26 ↗
backend/tests/agents/recurring-alarm.test.ts · L8 ↗
mobile/tests/event-alarm.test.ts · L5 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗

## F8.2 — Manual, chat and voice proposals and explicit approval
**PARTIAL** History  #86, #96, #97

Explicit preview and consent exist for manual, chat and scoped voice flows. Per-turn and persistent Actions differ between preview and commit, including a silent return. R2.
Implementation or record
mobile/src/App.tsx:409-457
mobile/src/ApprovalsScreen.tsx:32-46
backend/src/voice/locked-voice.ts:230-282
backend/src/approvals/repository.ts:132-193
Related tests
mobile/tests/approval-alarm.test.ts · L20 ↗
mobile/tests/voice-conversation.test.ts · L42 ↗
backend/tests/voice/locked-tools.test.ts · L33 ↗

## F8.3 — Server reminder jobs vs native registration and error truth
**FULFILLED** History  #86, #95

createReminder and decide separate a durable job from device-only registration. decideWithAlarm reports device failure separately. A successful approval alone is insufficient evidence of ringing.
Implementation or record
backend/src/jobs/repository.ts:18-35
backend/src/approvals/repository.ts:177-212
mobile/src/approval-alarm.ts:16-42
Related tests
backend/tests/jobs/repository.integration.test.ts · L24 ↗
backend/tests/approvals/r2.integration.test.ts · L24 ↗
mobile/tests/approval-alarm.test.ts · L20 ↗

## F9.1 — Concurrent structured aggregation and on-demand refresh
**FULFILLED** History  #86, #92

run and fresh use settings, quotas, revision and concurrent collect. startVoice joins current device-only information at playback. Fresh generation requires enabled settings. The server snapshot intentionally lacks phone data.
Implementation or record
backend/src/briefings/service.ts:20-67
backend/src/briefings/service.ts:101-151
mobile/src/BriefingsScreen.tsx:101-166
mobile/src/briefing-local.ts:34-61
Related tests
backend/tests/briefings/briefings.test.ts · L17 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
mobile/tests/briefing-context.test.ts · L6 ↗

## F9.2 — Today/upcoming, recurring, all-day, cancelled and timezones
**PARTIAL** History  #86, #92

Calendar list expands occurrences and excludes cancellations in the selected window. allDayOverlaps maps timed entries to phone-local dates while the source window can use a different zone. Boundary error possible (R9).
Implementation or record
backend/src/briefings/service.ts:101-125
backend/src/integrations/calendar/client.ts:62-80
mobile/src/briefing-context.ts:7-30
Related tests
backend/tests/calendar/calendar.test.ts · L23 ↗
backend/tests/briefings/briefings.test.ts · L17 ↗
mobile/tests/briefing-context.test.ts · L6 ↗

## F9.3 — Deadline extraction and scheduling conflicts
**PARTIAL** History  #92

conflictPairs, allDayOverlaps and possibleEmailConflicts distinguish evidence levels. Extraction is limited to retained highlights and recognizable timing. Split clauses, zones and omitted pages can hide conflicts (Q3–4).
Implementation or record
mobile/src/briefing-context.ts:10-52
backend/src/integrations/gmail-digest/understanding.ts:26-44
mobile/src/briefing-timing.ts:1-29
Related tests
mobile/tests/briefing-context.test.ts · L6 ↗
backend/tests/gmail-digest/f4.test.ts · L36 ↗

## F9.4 — Pending reminders and standalone alarms in briefing
**FULFILLED** History  #92, #95

pendingReminders is owner-filtered. collectLocalBriefing includes scheduled future alarms for an authorized playback and reports unavailable device access.
Implementation or record
backend/src/briefings/repository.ts:156-160
backend/src/briefings/service.ts:123-147
mobile/src/briefing-local.ts:52-61
Related tests
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
mobile/tests/briefing-context.test.ts · L6 ↗

## F9.5 — Missed-call authorization, availability, unknown callers
**PARTIAL** History  #88, #92, #94

historyRole and callAllowed enforce candidate, role, permission and live state. Unknown identities degrade safely. Ordinary Assistant selection alone cannot use this implementation even where the installer could allow it. Preserve dialer isolation (R10).
Implementation or record
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyTelephonyModule.kt:19-29
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyTelephonyModule.kt:125-161
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceLocalReads.kt:22-54
mobile/modules/buddy-telephony/android/build.gradle:9-29
Related tests
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/MissedCallPolicyTest.kt · L7 ↗
mobile/tests/native-telephony.test.ts · L28 ↗
mobile/tests/dialer-preview-config.test.js · L9 ↗

## F9.6 — Missed-call details, repetitions, privacy and new/seen tracking
**PARTIAL** History  #92

summarizeMissedCalls groups counts, time and allowed identity locally. collectLocalBriefing stores seen IDs before speech succeeds. An interrupted first narration can incorrectly turn new calls into old ones (R8).
Implementation or record
mobile/src/missed-calls.ts:1-24
mobile/src/briefing-local.ts:34-51
mobile/src/BriefingsScreen.tsx:101-166
Related tests
mobile/tests/briefing-context.test.ts · L6 ↗
mobile/tests/briefing-voice.test.ts · L6 ↗
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/MissedCallPolicyTest.kt · L7 ↗

## F9.7 — Cross-source matching, provenance and ambiguity
**PARTIAL** History  #92

entityMatch and priorityTimeline keep provenance and require unique compatible evidence. Conservative matching leaves differently worded related entities separate. A title/time resemblance alone is insufficient evidence of a commitment.
Implementation or record
mobile/src/briefing-entity-match.ts:1-27
mobile/src/briefing-context.ts:173-231
Related tests
mobile/tests/briefing-context.test.ts · L6 ↗
mobile/tests/briefing-semantic.test.ts · L12 ↗

## F9.8 — Urgency, chronology, grounded concise spoken narrative
**PARTIAL** History  #92

priorityTimeline orders retained urgent and chronological items. An item omitted before ranking cannot be recovered by narration. Q3 shows the upstream loss. No human speech-quality validation.
Implementation or record
mobile/src/briefing-context.ts:173-231
mobile/src/briefing-voice.ts:1-44
backend/src/integrations/gmail-digest/digest.ts:40-70
Related tests
mobile/tests/briefing-voice.test.ts · L6 ↗
mobile/tests/briefing-context.test.ts · L6 ↗
backend/tests/gmail-digest/digest.test.ts · L9 ↗

## F9.9 — Multiple schedules, delivery, snooze, dismiss
**FULFILLED** History  #80, #86, #95

configure and schedule support multiple times. arm, snooze, restoreSnooze, dismiss and answer manage occurrences with invitation validation. Physical behavior is F18.10.
Implementation or record
backend/src/briefings/repository.ts:22-75
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:125-192
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:273-334
Related tests
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
mobile/tests/briefing-alarm.test.ts · L9 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/BriefingAlarmPolicyTest.kt · L9 ↗

## F9.10 — Partial-source failure and independent controls
**FULFILLED** History  #86, #92

collect isolates provider failures and opt-outs. sessionSnapshot checks current access for follow-ups. Local failure leaves server content available. Stored history has a separate lifecycle (R6).
Implementation or record
backend/src/briefings/service.ts:60-151
mobile/src/briefing-local.ts:34-61
backend/src/briefings/repository.ts:95-111
Related tests
backend/tests/briefings/briefings.test.ts · L17 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
mobile/tests/briefing-context.test.ts · L6 ↗

## F9.11 — Continuous authorized follow-ups and semantic tools
**FULFILLED** History  #80, #92, #93

followup refreshes authorization and routes bounded local/remote actions. classifyBriefingFollowup constrains model selections. Conversation ends on interruption or budget. Natural example coverage is F9.12.
Implementation or record
mobile/src/BriefingsScreen.tsx:189-335
backend/src/briefings/semantic.ts:50-80
mobile/src/voice-conversation.ts:82-151
Related tests
mobile/tests/briefing-followup.test.ts · L15 ↗
mobile/tests/briefing-semantic.test.ts · L12 ↗
mobile/tests/voice-conversation.test.ts · L42 ↗
backend/tests/briefings/semantic.test.ts · L10 ↗

## F9.12 — Real examples including interview, second email, next meeting and sleep window
**PARTIAL** History  #92

contextualRead, missedCallsInRange and followup cover second message, more unread, selected interview and callbacks. Sleep question gets a broader explicitly labelled interval or clarification. Next meeting may be any timed event. More work is needed to distinguish appointments and real sleep windows without guessing.
Implementation or record
mobile/src/briefing-context.ts:58-81
mobile/src/briefing-context.ts:118-163
mobile/src/BriefingsScreen.tsx:245-391
Related tests
mobile/tests/briefing-context.test.ts · L6 ↗
mobile/tests/briefing-query-context.test.ts · L7 ↗
backend/tests/briefings/reference.test.ts · L7 ↗

## F10.1 — Preference storage, same-session restore and origin isolation
**FULFILLED** History  #84, #89, #93

PreferencesController.open restores validated owner and origin preferences only after restoration. signIn clears previous consent before saving a new session. The refresh credential itself has a separate origin gap (R1).
Implementation or record
mobile/src/preferences.ts:1-48
mobile/src/session.ts:13-22
mobile/src/api.ts:218-234
mobile/src/App.tsx:783-793
Related tests
mobile/tests/preferences.test.ts · L15 ↗
mobile/tests/api.test.ts · L17 ↗

## F10.2 — Revocation, write failure, deletion and stale retries
**PARTIAL** History  #89, #93, #97

change serializes writes and applies revocation immediately, falling back to clearing or invalidation. mayRetryWithPreferences fences stale retries. No equivalent live Memory disarm was found alongside revokePrivateAlarmEdits. Approval wiring differs from its test (R2–3). Foreground navigation cleanup normally stops wake. A stop failure or inactive transition is a residual risk, not a demonstrated disclosure.
Implementation or record
mobile/src/preferences.ts:49-84
mobile/src/App.tsx:403-415
mobile/src/App.tsx:783-791
mobile/src/HandsFreeScreen.tsx:32-42
mobile/src/ApprovalsScreen.tsx:32-46
mobile/src/HandsFreeScreen.tsx:62-71
mobile/src/HandsFreeScreen.tsx:103-108
Related tests
mobile/tests/preferences.test.ts · L15 ↗
mobile/tests/approval-alarm.test.ts · L20 ↗
mobile/tests/api.test.ts · L17 ↗

## F10.3 — Memory usage, retrieval, deletion and history boundaries
**PARTIAL** History  #84, #93

recall, remove and clear are owner-scoped. Disabling retrieval or deleting a memory does not remove its text from prior chats or exclude prior memory-influenced replies from history (R6).
Implementation or record
backend/src/memory/repository.ts:13-39
backend/src/repositories/conversation.repository.ts:110-112
backend/src/agents/orchestrator.ts:39-49
backend/src/services/chat.service.ts:112-142
Related tests
backend/tests/memory/memory.integration.test.ts · L28 ↗
backend/tests/chat/history.test.ts · L8 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F11.1 — System assistant role entry, protected service, no assist payload
**FULFILLED** History  #82, #93

onReady suppresses assist data and screenshots. onShow checks selection before invoking an armed lease or foreground handoff. onShutdown ends role-bound use. Role selection alone grants no listening.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BuddyVoiceInteractionService.kt:12-59
mobile/modules/buddy-assistant/android/src/main/AndroidManifest.xml:1-55
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/AssistantPolicyTest.kt · L7 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗

## F11.2 — Explicit foreground arming, local wake, stop and expiry
**FULFILLED** History  #82, #87, #93

arm and startAuthorized require visible user consent. attempt uses a local engine or supported recognition. handleDetection, retry and end enforce the lease, visible stop and task removal.
Implementation or record
mobile/src/HandsFreeScreen.tsx:103-171
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:116-175
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:413-462
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:501-554
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
mobile/tests/wake-word.test.ts · L32 ↗
mobile/tests/wake-handoff.test.ts · L5 ↗

## F11.3 — Persistent listening and role-loss behavior under OS control
**PARTIAL** History  #82, #93

durationMs and leaseAllowed bound listening and stop on role loss. The implementation provides finite leases, without persistent reacquisition after process death. Expiry is product policy. Restrictions on silent starts are narrower (P1).
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicy.kt:8-45
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:246-290
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:304-315
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BuddyVoiceInteractionService.kt:25-33
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
mobile/tests/charging-mode.test.ts · L17 ↗

## F12.1 — Exclusive mic, recognition/TTS and interruption fencing
**DEVICE_VERIFICATION_REQUIRED** History  #81, #93, #94

listen, finishedSpeaking, releaseMic and reserve implement ownership and interruption fences. Actual engine release, overlap with TTS and other apps need a physical microphone.
Implementation or record
mobile/src/voice-conversation.ts:69-151
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/CallMicInterlock.kt:8-38
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:129-217
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:315-334
Related tests
mobile/tests/voice-conversation.test.ts · L42 ↗
mobile/tests/voice-window.test.ts · L4 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗

## F12.2 — Bounded retry, stalled capture and safe recovery
**FULFILLED** History  #93, #94

monitorCall checks stalled offline capture. awaitWorkerRelease, retryCapture and retry bound recovery and stop after repeated failure. Device timing is separate.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:334-383
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:385-423
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:537-553
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:159-216
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PublicVoicePolicyTest.kt · L7 ↗
mobile/tests/voice-window.test.ts · L4 ↗

## F12.3 — Battery, charging-only, status, background restart limits
**DEVICE_VERIFICATION_REQUIRED** History  #93

powerAllowed and leaseAllowed recheck battery, charging, mute and notification status. Charging transitions, drain and OEM process management have no measured evidence.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:61-115
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:304-344
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicy.kt:8-21
mobile/src/HandsFreeScreen.tsx:103-157
Related tests
mobile/tests/charging-mode.test.ts · L17 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗

## F13.1 — Public locked multi-turn session, scoped quotas, stop/rearm
**FULFILLED** History  #82, #93, #94

issue, heard, answerResult, endConversation and resetConversation constrain owner, session, time, history, turns and rearm. Leases are process-local and expire on restart.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:254-312
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:598-704
backend/src/voice/locked-voice.ts:79-137
backend/src/voice/locked-voice.ts:192-232
Related tests
backend/tests/voice/locked-voice.test.ts · L19 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PublicVoicePolicyTest.kt · L7 ↗

## F13.2 — Locked web, Calendar, reminders and standalone create
**FULFILLED** History  #87, #93, #96

Explicit independent scopes gate web, Calendar and reminder tools. answerResult requires confirmation for writes. createVoice and addStandaloneFromVoice handle separate effects. Authorized public speech alone cannot establish a speaker’s identity.
Implementation or record
mobile/src/HandsFreeScreen.tsx:155-174
backend/src/voice/locked-voice.ts:195-333
backend/src/integrations/calendar/service.ts:154-169
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:288-313
Related tests
backend/tests/voice/locked-tools.test.ts · L33 ↗
backend/tests/voice/locked-voice.test.ts · L19 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗

## F13.3 — Explicit private scopes, auth-per-use and owner/session binding
**FULFILLED** History  #93, #97

prepare uses Android Keystore with per-use authentication. challenge, authorize and privateAnswer bind fresh proof, nonce, family, scope, time and turn count. The server trusts the registered client key and makes no hardware attestation claim.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceAuthentication.kt:50-76
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceAuthentication.kt:93-149
backend/src/voice/private-authorization.ts:17-71
backend/src/voice/locked-voice.ts:144-178
Related tests
backend/tests/voice/locked-private.test.ts · L43 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateVoicePolicyTest.kt · L7 ↗

## F13.4 — Private Gmail/Calendar historical filters, pages and references
**PARTIAL** History  #94

answer and referenceIndex retain per-source pages, named and numbered references and exact filters. unsupportedFilter explicitly excludes last month, last year and named prior weekdays. Calendar last week becomes a rolling seven days. Clarification is preferable to silently expanding scope.
Implementation or record
backend/src/voice/private-read.ts:40-135
backend/src/voice/private-read.ts:136-232
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:472-502
Related tests
backend/tests/voice/locked-private.test.ts · L43 ↗
backend/tests/gmail-digest/r1.test.ts · L34 ↗

## F13.5 — Private device reads, memory and reminder consent
**PARTIAL** History  #93, #94, #97

Local calls and alarms require a current scope. Server reminders and saved memories require source grants. Filtering future memory selections does not visibly revoke an armed grant when the preference is disabled (R3). Foreground navigation cleanup normally stops wake. A stop failure or inactive transition is a residual risk, not a demonstrated disclosure.
Implementation or record
mobile/src/HandsFreeScreen.tsx:32-42
mobile/src/App.tsx:783-791
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceLocalReads.kt:22-98
backend/src/voice/private-read.ts:210-226
mobile/src/HandsFreeScreen.tsx:62-71
mobile/src/HandsFreeScreen.tsx:103-108
Related tests
backend/tests/voice/locked-private.test.ts · L43 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateVoicePolicyTest.kt · L7 ↗
mobile/tests/preferences.test.ts · L15 ↗

## F13.6 — Authenticated unlocked fallback and no unintended submission
**FULFILLED** History  #93, #94

privateHandoff → offer → onPostResume → consume → privateVoiceDraft. Generic alert and owner-bound unlocked draft keep submission separate from authentication.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:591-598
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceEntry.kt:23-55
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceEntry.kt:66-98
mobile/src/App.tsx:842-860
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateVoicePolicyTest.kt · L7 ↗
mobile/tests/wake-handoff.test.ts · L5 ↗

## F13.7 — Private session expiry, revocation and interruption
**PARTIAL** History  #93, #94, #97

privateAnswer checks before and after access. close and reset clear private context and expire pending work. Immediate Memory preference withdrawal has weaker wiring than session expiry or edit withdrawal (R3). Foreground navigation cleanup normally stops wake. A stop failure or inactive transition is a residual risk, not a demonstrated disclosure.
Implementation or record
backend/src/voice/locked-voice.ts:99-178
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:685-724
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:324-348
mobile/src/App.tsx:783-793
mobile/src/HandsFreeScreen.tsx:62-71
Related tests
backend/tests/voice/locked-private.test.ts · L43 ↗
backend/tests/voice/locked-voice.test.ts · L19 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateVoicePolicyTest.kt · L7 ↗

## F13.8 — Actual locked speech and authentication behavior
**DEVICE_VERIFICATION_REQUIRED** History  #93, #94, #97

launch, onAuthenticationSucceeded, beginPrivate and askPrivate are connected. Keyguard, actual prompt, credential fallback, audibility and owner presence require physical checks.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceAuthentication.kt:117-149
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:423-502
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceEntry.kt:78-98
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateVoicePolicyTest.kt · L7 ↗
backend/tests/voice/locked-private.test.ts · L43 ↗

## F14.1 — Local natural contact resolution and ambiguous names/numbers
**FULFILLED** History  #83, #88, #94

parseContactCommand and resolveCandidates keep contact lookup local. rank uses conservative name matching. Ambiguous numbers require selection or refusal. No automatic best-guess dial.
Implementation or record
mobile/src/telephony.ts:5-58
mobile/src/ContactsScreen.tsx:50-92
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/ContactMatchPolicy.kt:9-24
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/LockedCall.kt:28-52
Related tests
mobile/tests/telephony.test.ts · L5 ↗
mobile/tests/native-telephony.test.ts · L28 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/LockedCallPolicyTest.kt · L7 ↗

## F14.2 — Contextual contact references and callback
**FULFILLED** History  #92, #94

handleCall supports context and numbered choices within the active grant. followup uses the selected missed-call reference separately. No unrelated cross-session reuse.
Implementation or record
mobile/src/App.tsx:462-479
mobile/src/BriefingsScreen.tsx:307-324
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:350-421
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/LockedCallPolicyTest.kt · L7 ↗
mobile/tests/briefing-context.test.ts · L6 ↗
mobile/tests/telephony.test.ts · L5 ↗

## F14.3 — Exact single-use approval, revalidation and outgoing routing
**FULFILLED** History  #88, #94

handleCall re-queries and checks mayConfirmOptions, expiry and exact number. place checks live permissions, phone state and emergency classification before Telecom dispatch. Ordinary dial opens Phone.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:350-398
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/LockedCall.kt:23-59
mobile/src/ContactsScreen.tsx:74-100
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/LockedCallPolicyTest.kt · L7 ↗
mobile/tests/native-telephony.test.ts · L28 ↗

## F14.4 — Real outgoing contact permission, SIM and role behavior
**DEVICE_VERIFICATION_REQUIRED** History  #88, #94

ready and place are statically reachable. Real SIM selection, role changes, denial, UI recovery and actual connection are untested.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/LockedCall.kt:14-59
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyTelephonyModule.kt:33-96
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/LockedCallPolicyTest.kt · L7 ↗
mobile/tests/native-telephony.test.ts · L28 ↗

## F15.1 — Incoming call identification, local rules and announcement
**DEVICE_VERIFICATION_REQUIRED** History  #83, #88, #94

sourceAuthorized, permitted, lookup and incoming apply local policy. Actual screening callback timing, unknown callers, speech and OEM background behavior need handset evidence.
Implementation or record
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/CallerAnnouncements.kt:83-151
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/CallerAnnouncements.kt:156-236
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:332-368
Related tests
mobile/tests/caller-rules.test.ts · L5 ↗
mobile/tests/caller-announcements.test.ts · L28 ↗
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/CallerAlertPolicyTest.kt · L9 ↗

## F15.2 — Authorized ringing-call answer/reject, one shot and revoke
**PARTIAL** History  #88, #94

eligible and perform bind a single live ringing call and consume before Telecom. Only the explicitly enabled candidate has this path. General incoming voice control is absent from the ordinary build by design. Keep the gate (R10).
Implementation or record
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:39-115
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:408-467
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/DialerPolicy.kt:7-32
mobile/modules/buddy-telephony/android/build.gradle:9-30
Related tests
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/DialerPolicyTest.kt · L8 ↗
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/CallLifecyclePolicyTest.kt · L7 ↗
mobile/tests/incoming-call-control.test.ts · L25 ↗

## F15.3 — Production gating, safe default Phone fallback and role handling
**FULFILLED** History  #88, #94

Build types isolate preview and candidate. roleHeld plus foreground/consent checks preserve default Phone behavior in the ordinary build. Manifest checks are part of native CI.
Implementation or record
mobile/modules/buddy-telephony/android/build.gradle:9-30
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyTelephonyModule.kt:19-35
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:39-60
Related tests
mobile/tests/dialer-preview-config.test.js · L9 ↗
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/DialerPolicyTest.kt · L8 ↗

## F15.4 — Real incoming-call lifecycle
**DEVICE_VERIFICATION_REQUIRED** History  #88, #94

onCallAdded, onCallRemoved, onDestroy and perform issue Telecom requests. Transition success, role loss, simultaneous calls, route changes and disconnect require an eligible controlled device.
Implementation or record
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:344-392
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:408-467
Related tests
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/CallLifecyclePolicyTest.kt · L7 ↗
mobile/tests/incoming-call-control.test.ts · L25 ↗

## F16.1 — Call interruption and invalidation of pending/private actions
**FULFILLED** History  #94, #97

pauseForCall closes capture and local conversation. resetConversation explicitly clears sensitive history and pending writes before permitted public resumption. Failed verification stops.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:315-348
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:685-724
backend/src/voice/locked-voice.ts:99-140
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
backend/tests/voice/locked-voice.test.ts · L19 ↗
backend/tests/voice/locked-private.test.ts · L43 ↗

## F16.2 — Busy to stable idle, same-grant rearm and conversation resumption
**FULFILLED** History  #94

CallPausePolicy.update requires observed busy and stable idle. monitorCall checks interlock, offline worker, unchanged lease and resetAfterCall before scheduling. Only bounded public history survives.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicy.kt:75-89
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:334-383
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:22-34
backend/src/voice/locked-voice.ts:99-137
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
backend/tests/voice/locked-voice.test.ts · L19 ↗

## F16.3 — Physical audio focus, repeated calls and failures
**DEVICE_VERIFICATION_REQUIRED** History  #94

reserve, release, monitorCall and Telecom callbacks need real audio focus, repeated interruptions, delayed idle and Bluetooth transitions. Separate missing integration tests are F19.4.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/CallMicInterlock.kt:8-38
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:334-383
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:344-391
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/CallLifecyclePolicyTest.kt · L7 ↗

## F17.1 — Push opt-in, encrypted registration and account boundaries
**FULFILLED** History  #89, #95

registerCurrent, register and requireSession gate opt-in and bind installation, encrypted token, family and owner. Removal and inactive-session checks are independent of the provider.
Implementation or record
mobile/src/push-manager.ts:154-196
backend/src/integrations/notifications/repository.ts:19-85
backend/src/integrations/notifications/service.ts:24-62
Related tests
mobile/tests/push-manager.test.ts · L25 ↗
backend/tests/notifications/repository.integration.test.ts · L24 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F17.2 — Token rotation, invalidation and stale retry fencing
**FULFILLED** History  #95

sync serializes rotation. claimRetry rechecks current token, family, tracked state and source under locks. prune is token-bound. A provider request already accepted cannot be recalled.
Implementation or record
mobile/src/push-manager.ts:114-130
mobile/src/push-manager.ts:197-248
backend/src/integrations/notifications/repository.ts:132-154
backend/src/integrations/notifications/repository.ts:186-194
Related tests
mobile/tests/push-manager.test.ts · L25 ↗
backend/tests/notifications/repository.integration.test.ts · L24 ↗

## F17.3 — Durable bounded backoff, ambiguity and duplicate prevention
**FULFILLED** History  #95

nextDeliveryRetry, finish, claimRetry and retryDelivery implement durable bounded scheduling for explicit eligible rejections. Pending unknown outcomes are intentionally not blindly replayed. At-most-once attempts can lose a delivery (R12).
Implementation or record
backend/src/integrations/notifications/retry-policy.ts:6-22
backend/src/integrations/notifications/repository.ts:91-154
backend/src/integrations/notifications/service.ts:53-105
backend/src/jobs/processor.ts:18-50
Related tests
backend/tests/notifications/retry-policy.test.ts · L6 ↗
backend/tests/notifications/repository.integration.test.ts · L24 ↗
backend/tests/notifications/service.test.ts · L36 ↗
backend/tests/e2e/worker.integration.test.ts · L110 ↗

## F17.4 — Device receipt vs provider acceptance and posting diagnostics
**FULFILLED** History  #95

registerBackgroundPushHandler → receive reserves before posting → loadReceipts → receipts. A tracked, bound client reports observation and post status. This is neither proof of user attention nor remote attestation.
Implementation or record
mobile/index.ts:1-5
mobile/src/native-push.ts:22-36
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PushReceipts.kt:47-71
mobile/src/push-manager.ts:59-87
backend/src/integrations/notifications/repository.ts:156-176
mobile/src/NotificationsScreen.tsx:54-66
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PushReceiptPolicyTest.kt · L7 ↗
mobile/tests/push-manager.test.ts · L25 ↗
backend/tests/notifications/repository.integration.test.ts · L24 ↗

## F17.5 — Locked notification privacy, channels and legacy fallback
**FULFILLED** History  #89, #95

send and post use generic content and private visibility on tracked Android. captureOpen and consumeOpen validate a local nonce. Legacy notification delivery has weaker diagnostics and requires a separate test.
Implementation or record
backend/src/integrations/notifications/fcm.ts:35-85
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PushReceipts.kt:75-119
mobile/src/native-push.ts:22-38
Related tests
backend/tests/notifications/service.test.ts · L36 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PushReceiptPolicyTest.kt · L7 ↗
mobile/tests/push-manager.test.ts · L25 ↗

## F17.6 — Real FCM foreground/background/terminated delivery
**DEVICE_VERIFICATION_REQUIRED** History  #95

trackedReceipt, receive and sync are wired. No observed real token renewal, locked display, background/terminated delivery, tap or later receipt synchronization.
Implementation or record
mobile/src/native-push.ts:22-38
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PushReceipts.kt:47-71
mobile/src/push-manager.ts:197-231
Related tests
mobile/tests/push-manager.test.ts · L25 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PushReceiptPolicyTest.kt · L7 ↗

## F18.1 — Exact alarm permission, diagnostics and notification controls
**FULFILLED** History  #79, #95

exact, canNotify, fullscreen and status distinguish registration, channel and display capability. Denial has a settings/recheck path. Physical permission behavior is F18.10.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:55-72
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:203-219
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:65-110
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/BriefingAlarmPolicyTest.kt · L9 ↗
mobile/tests/event-alarm.test.ts · L5 ↗

## F18.2 — Reboot, package, timezone, clock and permission recovery
**FULFILLED** History  #95, #96

Receiver onReceive and restore recalculate valid registrations, expire stale entries and advance recurrence in its saved zone on relevant broadcasts. Credential-encrypted state waits for unlock.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:168-197
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:495-504
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:159-192
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:345-352
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarmPolicy.kt:39-58
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/BriefingAlarmPolicyTest.kt · L9 ↗
mobile/tests/alarm-reconciliation.test.ts · L5 ↗

## F18.3 — Snooze, dismissal, duplicates, missed occurrences
**FULFILLED** History  #95, #96

receive, snooze, dismiss and recurringAdvance bind occurrence identity, limit late rings and protect the next scheduled occurrence. OS callbacks remain device cases.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:417-479
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarmPolicy.kt:39-68
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:192-252
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:273-319
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/BriefingAlarmPolicyTest.kt · L9 ↗
mobile/tests/briefing-alarm.test.ts · L9 ↗

## F18.4 — Daily/weekday conversational series creation and zone
**FULFILLED** History  #96

recurringClock and nextRecurringTime feed explicit proposals. addRecurring and nextRecurringAlarm use a saved zone. Daily and Monday/Wednesday examples routed successfully in Q1.
Implementation or record
backend/src/agents/recurring-alarm.ts:9-32
backend/src/agents/reminder-draft.ts:62-108
backend/src/voice/locked-voice.ts:236-280
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:224-238
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarmPolicy.kt:39-54
Related tests
backend/tests/agents/recurring-alarm.test.ts · L8 ↗
backend/tests/voice/locked-tools.test.ts · L33 ↗
mobile/tests/approval-alarm.test.ts · L20 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗

## F18.5 — Ordinary edits, contextual cancellation and stale protection
**PARTIAL** History  #96, #97

parseAlarmMutation and resolveAlarmReference reach preview, editRecurring and cancelRecurring. Two-stage ordinal then AM/PM loses the choice (Q5). An independent consent mismatch affects spoken confirmation (R2).
Implementation or record
mobile/src/recurring-alarm-conversation.ts:27-67
mobile/src/App.tsx:409-457
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:342-371
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:400-410
Related tests
mobile/tests/recurring-alarm-conversation.test.ts · L5 ↗
mobile/tests/approval-alarm.test.ts · L20 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗

## F18.6 — Locked edit consent, local preview, exact fresh proof
**FULFILLED** History  #97

Separate alarm_edit scope, PrivateAlarmDialogue.turn, privateAlarmEditTurn and authenticateAlarmEdit bind the exact local preview, fresh authentication, nonce, owner, session, expiry and turn budget. Backend never receives the local inventory.
Implementation or record
mobile/src/HandsFreeScreen.tsx:32-42
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateAlarmEditPolicy.kt:106-152
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:503-549
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceAuthentication.kt:93-165
backend/src/voice/locked-voice.ts:180-191
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateAlarmEditPolicyTest.kt · L22 ↗
backend/tests/voice/locked-private.test.ts · L43 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F18.7 — Locked commit revalidation, rollback, cancellation and fallback
**FULFILLED** History  #97

commitPrivateAlarm → applyPrivateRecurring revalidates capability, consumes proof and matches the old snapshot. replaceRecurring rolls back caught registration errors. Cancel removes that series. privateHandoff remains available. Process death between persistence and registration is untested.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PublicVoiceSession.kt:550-598
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:357-398
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/PrivateVoiceAuthentication.kt:157-165
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateAlarmEditPolicyTest.kt · L22 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F18.8 — Foreground Calendar follow with original offset and exact binding
**FULFILLED** History  #95, #96

refreshCalendar, reconcileFollowingAlarms, alarmChanges and reconcileCalendarRecord preserve the original lead and compare owner, connection and previous instance. Missing or unavailable data cannot silently mean cancellation.
Implementation or record
mobile/src/App.tsx:893-910
mobile/src/event-alarm.ts:74-101
mobile/src/calendar-alarm-reconciliation.ts:5-32
backend/src/integrations/calendar/service.ts:198-217
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:267-285
mobile/src/CalendarScreen.tsx:109-150
Related tests
mobile/tests/calendar-alarm-reconciliation.test.ts · L6 ↗
backend/tests/calendar/alarm-state.test.ts · L5 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗

## F18.9 — Scoped background grant, scheduler, offline and cancellation
**PARTIAL** History  #96, #97

renewBackgroundWatch and configure use a finite, encrypted, exact-event grant. onStartJob rechecks grant, revision and session. An interrupted subset can still be marked checked. Offline and incomplete checks lack reliable per-item recovery diagnostics (R11).
Implementation or record
mobile/src/event-alarm.ts:114-128
backend/src/routes/calendar.routes.ts:27-32
backend/src/routes/calendar.routes.ts:46-56
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/CalendarAlarmWatch.kt:76-90
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/CalendarAlarmWatch.kt:109-174
backend/src/integrations/calendar/service.ts:198-217
Related tests
backend/tests/calendar/alarm-watch.test.ts · L5 ↗
mobile/tests/calendar-alarm-watch.test.ts · L12 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗

## F18.10 — Physical delivery, ringing, reboot and Doze behavior
**DEVICE_VERIFICATION_REQUIRED** History  #95, #96, #97

receive, post, restore and onStartJob need physical timing, ringing, Doze, reboot, channel, timezone and credential-unlock observations. No guaranteed delivery conclusion.
Implementation or record
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:439-504
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/BriefingAlarm.kt:223-291
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/CalendarAlarmWatch.kt:109-174
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/EventAlarmPolicyTest.kt · L7 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/BriefingAlarmPolicyTest.kt · L9 ↗
mobile/tests/calendar-alarm-watch.test.ts · L12 ↗

## F19.1 — Unit, regression, API/database and queue coverage
**FULFILLED** History  #91, #97

Backend CI provisions data services, migrates, runs unit and integration suites. createJobsRuntime has queue and repository checks. Independent local reruns cover TypeScript and unit/script suites. See revision record.
Implementation or record
.github/workflows/backend-ci.yml:51-63
.github/workflows/mobile-ci.yml:26-33
backend/src/jobs/runtime.ts:10-35
.github/workflows/backend-ci.yml:26-35
Related tests
backend/tests/db/connectivity.integration.test.ts · L14 ↗
backend/tests/jobs/redis.integration.test.ts · L19 ↗
backend/tests/e2e/worker.integration.test.ts · L110 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗
mobile/tests/api.test.ts · L17 ↗

## F19.2 — Cross-tool interview, approval and briefing integration
**PARTIAL** History  #92, #97

Separate account, provider, briefing and approval tests stop short of one user journey from retrieved interview through followup, actual approved event, relative reminder and native effect. No same-identity end-to-end assertion (R13).
Implementation or record
backend/tests/e2e/mobile.integration.test.ts:46-117
backend/tests/briefings/briefings.integration.test.ts:31-120
mobile/src/BriefingsScreen.tsx:189-391
Related tests
backend/tests/e2e/mobile.integration.test.ts · L26 ↗
backend/tests/briefings/briefings.integration.test.ts · L31 ↗
backend/tests/approvals/r2.integration.test.ts · L24 ↗
mobile/tests/briefing-followup.test.ts · L15 ↗

## F19.3 — Security, owner change, provider failures and negative cases
**PARTIAL** History  #93, #94, #97

HTTP scopes, refresh, disconnect and logout are exercised. The supplied current predicate has a check absent from the actual screen. Origin migration and live Memory withdrawal need integration evidence (R1–3).
Implementation or record
backend/tests/e2e/mobile.integration.test.ts:119-161
mobile/tests/approval-alarm.test.ts:66-80
mobile/src/ApprovalsScreen.tsx:32-46
mobile/src/session.ts:3-11
Related tests
backend/tests/auth/auth.integration.test.ts · L56 ↗
backend/tests/security/security.test.ts · L11 ↗
backend/tests/e2e/mobile.integration.test.ts · L26 ↗
mobile/tests/preferences.test.ts · L15 ↗
mobile/tests/approval-alarm.test.ts · L20 ↗

## F19.4 — Mobile/native F11–F16 integrated mic and call recovery
**MISSING** History  #94, #97

No connected test found driving actual service lifecycle, public/private session, Telecom callbacks, audio interlock and rearm in one sequence. The listed policy and JS tests are adjacent coverage. No tracked androidTest suite.
Implementation or record
.github/workflows/native-dialer-ci.yml:38-65
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/HandsFreeWake.kt:324-383
mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt:344-383
Related tests
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/HandsFreeWakePolicyTest.kt · L7 ↗
mobile/modules/buddy-telephony/android/src/test/java/com/mahapatraa/buddy/telephony/CallLifecyclePolicyTest.kt · L7 ↗
mobile/tests/voice-conversation.test.ts · L42 ↗

## F19.5 — F17–F18 integrated retry, reconciliation and alarm lifecycle
**PARTIAL** History  #95, #96, #97

Worker and HTTP tests cover durable state and capabilities. A 200 from privateAlarmEditTurn proves authorization only. No full FCM→receipt or scheduled job→persisted alarm→OS delivery trace. Crash windows remain. The device-record tests use synthetic observations and correctly reject an APK-only claim.
Implementation or record
backend/tests/e2e/worker.integration.test.ts:110-116
backend/tests/e2e/mobile.integration.test.ts:119-161
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/CalendarAlarmWatch.kt:138-170
mobile/modules/buddy-assistant/android/src/main/java/com/mahapatraa/buddy/assistant/EventAlarm.kt:387-399
scripts/device-acceptance.test.mjs:19-44
scripts/device-acceptance.test.mjs:88-93
Related tests
backend/tests/notifications/repository.integration.test.ts · L24 ↗
mobile/tests/calendar-alarm-reconciliation.test.ts · L6 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PrivateAlarmEditPolicyTest.kt · L22 ↗
mobile/modules/buddy-assistant/android/src/test/java/com/mahapatraa/buddy/assistant/PushReceiptPolicyTest.kt · L7 ↗

## F19.6 — Exact revision CI and reproducibility
**PARTIAL** History  #97

All four completed on PR head. Only three push runs on the merge. Native is PR-path/manual. File equivalence gives strong indirect evidence. No native execution verified with the merge SHA.
Implementation or record
.github/workflows/native-dialer-ci.yml:1-17
.github/workflows/backend-ci.yml:51-63
.github/workflows/mobile-ci.yml:26-33
.github/workflows/deployment-ci.yml:25-52
Related tests
backend/tests/e2e/mobile.integration.test.ts · L26 ↗
backend/tests/e2e/worker.integration.test.ts · L110 ↗

## F19.7 — Completeness of original subrequirement recovery
**UNVERIFIED** History  #91, #97

All nineteen original titles recovered. No complete set of verbatim initiating prompts or historical subcriterion IDs was available, especially F1–3 and F6–8. The checklist indexes the recovered obligations. Unknown original wording and thresholds cannot be certified.
Implementation or record
RELEASE_ACCEPTANCE.md:5-31
RELEASE_ACCEPTANCE.md:419-459
Related tests
Source-history limitation. Automated tests cannot recover the missing text.
