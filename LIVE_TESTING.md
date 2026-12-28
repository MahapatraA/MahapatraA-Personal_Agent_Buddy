# M26 — Live integration and native-device verification

**Status:** automated verification prepared; actual third-party provider calls, signed native builds and physical-device results are pending. Do not mark a gate passed based on fixture tests, JavaScript exports or provider configuration alone.

## Isolation first

Use a disposable Buddy backend and dedicated fixture account, separate database/Redis, Google test projects/mailbox/calendar, a low-quota model key and test Firebase project. No real personal mail, calendar, job applications, production credentials or data. Follow [DEPLOYMENT.md](DEPLOYMENT.md) for setup, TLS and migration. Use a trusted TLS certificate on staging; do not disable certificate verification or weaken release network security. Provider keys stay in ignored backend environment files/private secret storage, never in the mobile app, chat, commit, issue or Actions logs.

## Automated staging smoke

From the repository root with Node 24, create a dedicated Buddy fixture account through the mobile app or the documented register API. Set `BUDDY_STAGING_ORIGIN` to its HTTPS origin (no path/query), `BUDDY_STAGING_EMAIL` and `BUDDY_STAGING_PASSWORD` privately in the local environment, plus `BUDDY_STAGING_ACK=disposable-test-account`. Do not paste a password into a command-line argument or shell history.

For Windows PowerShell, for example:

```powershell
$env:BUDDY_STAGING_ORIGIN = "https://your-staging-host.example"
$env:BUDDY_STAGING_EMAIL = Read-Host "Dedicated Buddy fixture email"
$env:BUDDY_STAGING_PASSWORD = [System.Net.NetworkCredential]::new("", (Read-Host "Fixture password" -AsSecureString)).Password
$env:BUDDY_STAGING_ACK = "disposable-test-account"
node scripts/verify-staging.mjs
Remove-Item Env:BUDDY_STAGING_PASSWORD
```

For a disposable local Compose stack only, explicitly set `BUDDY_STAGING_ALLOW_LOOPBACK=1` and use `http://127.0.0.1:3000` (or its mapped port). The default smoke verifies health/readiness, anonymous rejection, login, owner identity, conversation list, integration capability endpoints, refresh rotation and logout/revocation. It performs no third-party data reads, model calls, scheduling or push. Configuration status is not evidence of a live provider.

Re-enter fixture credentials privately for optional individual live checks:

| Flag | Setup / expected result |
|---|---|
| `--live-gmail` | Connect only the test mailbox via the mobile OAuth flow; seed one plain-text email with subject and body `Buddy-M26-Fixture`. Verify exact search/detail without writing mail. |
| `--live-calendar` | Connect the separate Calendar OAuth test project and seed a primary-calendar event named `Buddy-M26-Fixture` within the next seven days (first page). Verify a valid read-only event. |
| `--live-chat` | Configure the test model/key and a small provider budget. A synthetic prompt invokes the provider, verifies persisted messages and idempotent replay, and deletes its fixture conversation. This may incur a limited model charge. No memory or action consent is granted. |
| `--live-jobs` | Configure approved public boards; set `BUDDY_STAGING_JOB_QUERY` to a known current matching title/company. Verify all configured feeds are available and a match exists. Results may remain in fixture discovery history; no push or application submission. |

Example: `node scripts/verify-staging.mjs --live-gmail`. Flags are off by default; run them only against authorized fixture integrations. A failure is not an empty successful result. The script outputs only check labels and capability booleans, follows no redirects, bounds responses and attempts cleanup/logout even on failure. If cleanup cannot be confirmed, inspect staging privately. Provider retention is not undone by local deletion.

CI runs the default verifier against the disposable real Compose API, database and worker; optional live flags are not run by CI. The separate E2E suite uses synthetic provider transports.

## Native Android / iOS

1. Start a disposable backend and configure `mobile/.env` (only public API origin and optional test Firebase file paths). Prefer staging HTTPS on any device. For Android USB debugging with the loopback-only Docker mapping, use `adb reverse tcp:3000 tcp:3000` and `EXPO_PUBLIC_API_URL=http://127.0.0.1:3000` in a debug build; use the actual mapped port if changed. Remove the reverse mapping after testing. A physical phone cannot reach a host-only Docker port via the host LAN IP. Use HTTPS staging on iOS and for release builds; do not relax ATS/certificate checks to make local HTTP work.
2. Install dependencies in `mobile/` using `npm ci`; run `node ../scripts/check-native-config.mjs` to inspect credential-free native metadata.
3. Use Android Studio/SDK and a connected authorized device (Android 13+ for offline dictation). Run `npx expo prebuild --platform android` then `npx expo run:android --device`. For iOS use macOS with Xcode, a signed test build and `npx expo prebuild --platform ios` / `npx expo run:ios --device`. Use the test Firebase configuration only for FCM tests. A native rebuild is required when native configuration changes. Do not commit generated native projects or config files.
4. Use the [mobile UX checklist](mobile/UX_TESTING.md) on both platforms. Expo Go, config introspection, JS exports and emulators do not establish actual native voice, push, accessibility or secure-storage behavior.

## Live device acceptance matrix

Record candidate commit, platform/version, device class, test date, result and sanitized observation. Keep screenshots and logs with only synthetic content privately; do not share tokens, proofs, account identifiers, provider responses or real messages.

| Gate | Expected evidence | Current state |
|---|---|---|
| Staging smoke and login/session lifecycle | Default smoke; restore after app restart; logout/revoked token rejected; offline/reconnect | CI default smoke; external staging pending |
| Gmail/Calendar | Test OAuth consent scopes, callback/proof, fixture reads, disconnect, revoked provider access | Pending live |
| Model / email analysis | Synthetic chat and replay; separate exact-preview consent before any email analysis; decline, expiry and failure | Pending live |
| FCM / APNs | Test project; permission deny/allow, test push received on device, generic text only, disable/logout and token refresh | Pending live |
| Background worker | Authorized briefing/reminder/job monitor on staging; schedule, inspect stored result, cancel/disable, verify recovery and no duplicate push | Pending live |
| Job feeds/application | Configured source results, deduplication, review/expiry, manual browser handoff; no external submission | Pending live |
| Android/iOS native | Signed/test build installs, SecureStore session, real microphone permission/offline recognition/cancel, reviewed transcript, read-aloud, backgrounding, accessibility and offline error states | Pending device |
| Cleanup | Disconnect test OAuth, disable schedules/push, revoke sessions, remove fixture data and dispose of staging credentials/database | Pending live |

See [RELEASE.md](RELEASE.md) for other launch gates. Public repository source publication and live service/native distribution are separate decisions.

### M27.6 — Application workflow (native + authorized sandbox)

- With submission disabled, create a saved-job draft, check fact ranking and selectable resume text, edit the cover note, and verify browser handoff remains manual.
- Use a dedicated employer-authorized Greenhouse test board and synthetic applicant details only. Check that the preview shows exactly the recipient, contact, resume and optional cover note; cancel, edit, background the app, or expire the proof and confirm no API submission occurs.
- Verify unsupported/changed forms and disabled credentials fail closed. Approve one supported sandbox application, verify API acceptance independently, then replay or recreate the draft and confirm no duplicate request. Simulate a lost response in an isolated test transport and confirm unknown status and no retry.
- Verify account isolation, deletion/retention behavior and no private payload in logs, Redis or notification text. Do not use production employer boards for destructive or duplicate tests.

### M27.7.1 — Multiple scheduled and voice briefings

- Configure two or more near-future separate HH:MM slots in the device time zone. Verify each stores a separate snapshot, one notification per completed slot, and refresh/worker restart does not duplicate it. Verify disable, edits, source disconnect, duplicate time rejection and clearing history.
- Select jobs-only, Gmail-only and Calendar-only; verify only selected sources appear, saved jobs are labeled historical, and incomplete/unavailable responses remain distinguishable.
- On a native Firebase build, test ordinary notification, voice invitation foreground receipt, background tap and cold-start tap. Answer, repeat, ask separate Gmail, Calendar and jobs questions, then end; dismiss must never speak or request microphone permission. Test disabled settings, expired notification, app background during playback/dictation, denied mic, no offline recognizer, sign-out and account switch. Other spoken requests must enter chat only after explicit choice and stay unsent until confirmed. No notification should reveal private briefing content; this older push-only path does not use full-screen call permissions (see M31.1 for the separate optional alarm path).

### M27.8 — Final integration and single rebuild

**Do not publish a stable tag yet.** Record the reviewed green commit and distinguish the evidence below. Configuration validation is not delivery, and a JavaScript bundle is not a signed APK.

#### Before rebuilding on Windows

- Update both the backend checkout and the short-path mobile checkout to the same reviewed commit. Use `git status`, `git fetch origin`, `git pull --ff-only` on main in each. If local tracked changes block updating, review them; do not discard signing material, environment files or any user changes. Generated native directories are ignored.
- Keep the root backend `.env`, mobile `.env`, Firebase Android client JSON and backend service account key private/local. Use a secondary mailbox and dedicated fixture data. Verify that the two Firebase JSON files refer to the same project without printing credentials. Example (substitute your external paths):
  ```powershell
  $client = Get-Content "D:\buddy-config\google-services.json" -Raw | ConvertFrom-Json
  $server = Get-Content "D:\buddy-config\fcm-service-account.json" -Raw | ConvertFrom-Json
  if ($client.project_info.project_id -ne $server.project_id) { throw "Firebase project mismatch" }
  if (-not ($client.client.client_info.android_client_info.package_name -contains "com.mahapatraa.buddy")) { throw "Android package mismatch" }
  "Firebase project and package match"
  ```
  The token encryption key must stay stable across restarts. Never copy the service account JSON into mobile, expose it through public Expo variables, or commit it. Use a narrowly scoped FCM service account.
- Back up the existing database; from the original backend repository root run `docker compose --env-file .env -f docker/docker-compose.yml -f docker/compose.dev.yml up --build -d --wait`. Verify migration exit success, API readiness and worker health. No volume deletion. Check both API and worker have valid FCM configuration using the following command (repeat with `worker` instead of `api`):
  ```powershell
  docker compose --env-file .env -f docker/docker-compose.yml -f docker/compose.dev.yml exec -T api node -e "console.log(require('./dist/integrations/notifications/config.js').fcmConfig() ? 'FCM configuration valid' : 'FCM disabled')"
  ```
- Keep the private HTTPS test proxy reachable on the phone; keep the backend loopback-bound, do not expose a public tunnel. In the mobile checkout, set the ignored `.env` to the HTTPS origin and Android client config path (as documented in README). Use `npm ci`, `npx expo-doctor`, then `npx expo config --type public`. The app config rejects missing/malformed Android client JSON, package mismatch and accidental service-account credentials before prebuild.
- Preserve any custom Android signing configuration outside the generated project. For the generated development/test project: `npx expo prebuild --platform android --clean`, then from `android/` run `.\gradlew.bat :app:assembleRelease --max-workers=2 --console=plain`. Verify the APK signature and install privately on an authorized device. This test APK is not public distribution signing; never distribute a debug-key-signed or private-URL build as a production release. Do not disable TLS or system permission controls.

#### Acceptance matrix (record real results, not assumptions)

| Check | Evidence required |
|---|---|
| Automated | Backend, Mobile, Deployment CI green on reviewed head; new local-agent smoke verifies no LLM calls, titles, no unconsented proposals, exactly one replayed proposal and explicit rejection |
| Chat and UX | Login/refresh, old/new conversations, first-message title, retry without duplicate request; Samsung keyboard composer/Send visible, large font and navigation |
| FCM | Enable in Buddy, OS permission acceptance, test notification actually received; foreground/background, deny/disable/sign-out, switch account and re-enable; no private data in notifications |
| Voice | Dictation review, explicit speak-and-send, read aloud, cancel/background, no stale send; call-style briefing answer/dismiss |
| Gmail | Secondary test mailbox, connected read-only, local recent digest, no model sharing; disconnect and consent revocation |
| Calendar | Read events, optionally enable separate write consent, propose/reject then approve synthetic event, verify reminder in Google Calendar |
| Jobs | Approved public boards, fresh/new-to-history labels, exact official links, monitor results/notifications; resume tailoring uses only supplied facts |
| Scheduled workflows | Two near-future briefing slots, local generic reminder with approval, worker completion and at-most-once push; disable after test |
| Optional submission | Disabled unless authorized sandbox, exact proof/consent, acceptance, replay and unknown-outcome check |
| Release | Clean source and history checks, license decision, green PR, backup, sanitized evidence and outstanding limitations |

Optional staging smoke: `node scripts/verify-staging.mjs --local-agent` after configuring the disposable test account environment described above. This creates and deletes a fresh conversation, checks two local reminder turns (Actions off/on), replays the same request, rejects the exact pending proposal, and checks persisted title/provenance. It does not schedule a reminder, call the LLM or send a push. Deployment CI exercises it on disposable Compose. Run live flags and physical tests separately. No stable tag, public visibility change or license selection is performed by M27.8.

### M30.3 foreground conversational voice acceptance (pending physical device)

Use an isolated test account, non-sensitive synthetic data and a compatible Android native release build. Do not connect private mail solely for these checks.

1. Open a chat; confirm the microphone stays idle before explicit consent. Choose Voice → Start voice conversation → Start voice chat. Deny the microphone permission and verify text stays usable. Re-enable permission in OS settings and retry; verify the listening indicator and OS microphone indicator.
2. Say “Show my calendar”, then after playback and the short gap say “What about tomorrow?”. Confirm the second turn reuses the same conversation, the microphone is inactive while the response is processing/playing, the reply is saved exactly once, and neither playback nor environmental noise generates a request. Repeat with test Gmail and public job sources if configured.
3. Interrupt a long reply and verify speech actually stops before listening resumes. Say “End voice chat”; verify no message is sent for that phrase. Try stopping before a final transcript, during a network request and during playback; no subsequent capture or read-aloud may occur. Already submitted requests can still finish.
4. Start with action proposals off; say an event or monitoring request. Verify no approval is created. In a fresh listening turn explicitly enable the per-turn toggle and repeat a supported request; verify only an approval proposal appears and approval occurs solely through the existing review screen. Verify the toggle resets for the next turn. Never approve a real event or schedule for this test.
5. Background, lock, navigate away, sign out, switch conversations or receive an incoming call during capture/processing/playback. Verify no background capture or stale reply, and that shared audio is not overlapped. If an unsupported recognizer or speech engine fails, confirm the session stops and keyboard chat remains usable.
6. Simulate offline/timeout/ambiguous API response: session must stop; use manual retry with the same request ID, not a duplicate automatic voice turn. Verify ten-turn and ten-minute limits. Check large font and small screen layout, TalkBack/VoiceOver controls, and source/career links in text.
7. Record OS/API level, device, installed offline language, APK commit, each pass/fail, logs without secrets, and any observed microphone/recognition, playback or lifecycle failure. Repeat on another supported device before considering the feature physically verified.

### M30.4 foreground wake-word acceptance (pending physical device)

Use a signed private test APK, non-sensitive synthetic data and a supported device with an installed offline English recognizer.

1. Confirm no microphone indicator on login or ordinary chat by default. In an empty, loaded chat choose Voice → Arm Hey Buddy (optional). Cancel consent, then deny microphone permission; verify no capture and keyboard/manual controls remain available. Grant only the required permission on a fresh attempt; if the OS permission UI disarms the attempt, explicitly arm again.
2. Arm, speak unrelated non-sensitive phrases and verify no messages or LLM requests appear; speak “Hey Buddy, call Mom” as one utterance and verify no activation or dialing. Say “Hey Buddy” alone; verify native recognition ends before the normal voice chat starts, then wait for Listening and ask a simple question. Only the subsequent question should be saved. Check Actions off/Memory off, spoken answer, and end voice chat. Verify that it never automatically rearms.
3. Disarm during permission, capture, inter-window gap and handoff; test opening a source link, navigating away, switching chat, opening the notification shade, backgrounding, locking and signing out. Confirm no stale activation, background capture, or late request. If the platform cannot confirm microphone shutdown, use the existing Cancel voice control; verify no further voice session starts until the shared lock is released.
4. Revoke permission between recognition windows and simulate unavailable/offline-model missing or native busy/error states. Confirm no fallback to network speech recognition, no repeated permission prompt, and text remains usable after teardown. Try competing device speech playback; verify no overlapping recognition or playback and no unrelated audio cancellation.
5. Check five-minute/40-window bounds, repeated silence, noisy room, false activation by another speaker, recognition delay/gaps, microphone indicator, battery and thermal impact. Document OS version, offline recognizer, APK commit, measured detection rates and battery differences rather than claiming always-on reliability. Never treat “Hey Buddy” as identity verification.
6. Repeat on an unsupported device and with TalkBack/large fonts. Confirm normal chat/tools remain usable. Do not test locked-screen wake as a supported feature yet.

### M30.5 Android unlock-first and charging-mode acceptance (pending physical device)

Use a private test APK, disposable account, and synthetic data. Record the APK commit, device/OS, power source, role state and observed results; do not disable device lock, Android permission controls or battery safeguards.

1. Normal login and chat must work without enabling any shortcut. Open Hands-free from home/Settings. Test denied assistant role, role unavailable, accepted role, switch back to original assistant through Android settings. Verify the actual held role shown after refresh. Trigger the OS gesture/button with the screen unlocked and, if the OEM exposes it, locked. Cancel or fail unlock: no open chat, audio, or action; after successful unlock the generic Hands-free page opens. No copied screen context, conversation or microphone request from an external intent. Sign out and retest: authentication stays required.
2. Request/add the Open Buddy Quick Settings tile, deny once, add from edit UI if needed, and remove it. Try unlocked and locked tile activation; failed/cancelled unlock must not open the React UI. Verify Android 14+ pending-intent path and an older supported Android if available. On an unsupported device use ordinary app icon/manual voice or keyboard. No replacement of the default assistant is necessary for tile use.
3. Open an empty chat, tap Voice → Charging mode. Deny/cancel and verify normal screen timeout. Attempt while unplugged; native refusal must be visible. Connect charger, enable, verify screen stays awake but microphone remains idle. Arm Hey Buddy separately, check M30.4 exact wake phrase, M30.3 turn/permission limits and no auto-approval. Measure display/microphone power and device temperature; discontinue if hot.
4. Unplug, lock/power off, background, navigate away, sign out, expire the 15-minute lease or turn off during wake capture, handoff and spoken conversation. Verify the flag is released, voice stops, late results are not submitted and no automatic rearming. Check replug does not re-enable. An already submitted request can finish but cannot start another voice turn. Test on a device where screen-off/charging behavior is constrained; normal chat remains usable.
5. Verify native CI compilation/unit tests and actual merged debug/release manifest checks. On real Android test the system permission dialogs, revocation, role availability, lock screen and tile behavior, charger detection, large fonts and TalkBack. On iOS or builds without the module verify the fallback text and manual voice paths. Do not mark continuous locked-screen hotword as supported: neither this preview nor the tile recognizes speech with the screen locked.

## M31 — Physical-device defect batch

These source changes address the reported Samsung device failures together. The release remains a device-test candidate: unit tests and a Metro export do not prove that Kotlin compiles, that a particular speech recognizer works, or that an FCM message is delivered.

- Voice: wait for native modal dismissal; avoid requesting already-granted microphone permission; prefer an installed English recognition model (including en-IN); report errors. Hey Buddy remains locally recognized, foreground-only and explicitly armed. To support devices without offline recognition, optional Android system dictation explicitly warns that the device speech provider may process audio remotely and returns only a reviewable draft. Test Dictate, Speak and send, voice chat, wake word and background cancellation individually.
- Chat options: memory and action proposal choices remain enabled across chats during the same sign-in session. They reset on sign-out/app restart; continuous voice turns retain separate consent. Approval remains required for writes.
- Gmail: test “summerise my latest gmails”, “give me a summary of my inbox”, and “Buddy, summarise my last 5 emails”. Counted queries are bounded to 25 inbox results in provider order, not an asserted chronological sort. Local digest uses subjects/snippets from the explicitly connected account and does not send mail content to the LLM. Unnumbered recent requests use the last 24 hours.
- Web: test an explicit web lookup, malformed/fenced model JSON, and unsupported evidence. Retry malformed summaries once within the same deadline; render readable timestamps and excerpts, never substitute fabricated facts or links.
- Scheduling: select the phone's time zone; verify an entered 21:57 is shown as 9:57 PM in Asia/Kolkata. Existing enabled schedules are not silently migrated. Check saved next-run time after saving and test multiple slots.
- FCM: disable/re-enable notifications on the new APK to create channels and re-register. Check Android permission and channel diagnostics. Send one test with Buddy foreground (in-app notice plus native generic alert), then send another and immediately go Home/lock. Confirm actual system notification separately from FCM acceptance; refresh the in-app receipt timestamp. Test a briefing scheduled a few minutes ahead while backend/worker and internet are running. Check private content is not shown in notification text. The foreground receipt diagnostic cannot prove that an unopened background notification displayed.
- Briefing: enable voice invitations; answer a fresh sound-enabled alert inside Buddy; choose Answer and talk. After narration, a single follow-up is captured locally. Repeat/topics are read locally; other commands go to a reviewable chat draft. No real telephone call, guaranteed exact alarm, full-screen lock-screen takeover or automatic private audio.
- Caller ID: request the Android screening role, verify whether Buddy is offered, select only if desired, then refresh. The release default dialer remains disabled. Verify incoming calls on the physical device and restore the previous dialer/screening role if needed. Do not bypass device eligibility or enable production default phone until device testing passes.

Use a single rebuilt native APK after the backend and worker have been updated to the same source. Do not overwrite existing local credentials, OAuth config, or Firebase files. No new provider secret or database migration is required by this defect batch.

### M31.1 — Native Android alarm-style interactive briefing (device gate)

- Rebuild the native APK (not just a JavaScript refresh). Keep existing Firebase and OAuth configuration. No new backend credentials or database migration are needed. The existing backend briefing scheduler/worker must be running and reachable when answering.
- With a synthetic test account, save two near-future briefing times in the correct IANA zone (e.g. Asia/Kolkata). Keep ordinary push enabled if desired; disable the old push voice invitation to avoid two invitations. In Daily briefing, allow alarm notifications and exact alarms via Android settings; full-screen access is optional. Explicitly enable the device alarm and check the next alarm timestamp. Without permission, the ordinary push path remains available.
- Verify a generic alarm notification and, where Android permits it, a full-screen Answer/Dismiss UI while Buddy is foregrounded, backgrounded and screen-locked. Confirm ringtone/volume/vibration, Android DND behaviour and two-minute timeout. Dismiss, swipe away, timeout, cancel unlock, revoke session and change accounts: no private audio or microphone access. Answer on an unlocked device: read only the matching saved slot, then listen for a question. On a locked device require OS unlock first. Test a delayed worker (up to two minutes of bounded history polling) and offline backend; never read an old history item automatically. Review unsupported follow-ups in normal chat before sending.
- Test save edited times, disable schedule, delete history, explicitly turn off device alarm, sign out, switch accounts, revoke exact alarm permission, reboot after unlock, change system clock/time zone, and test force-stop then reopen. No cancelled alarm may ring; next alarms should follow the saved zone, not a fixed UTC offset. The on-device schedule has a seven-day lease refreshed by successful server settings sync; a remotely changed schedule may continue generic invitations until next sync or lease expiry, but cannot read private content without an authenticated current matching briefing.
- Test denied/silent notification channel and denied full-screen special access: no bypass of Android settings. The latter uses a normal alarm notification instead. A local alarm is independent of FCM, but exact timing and full-screen/ringing behavior vary across Android/OEM versions and battery settings. It is not a carrier phone call or guaranteed background microphone service.
- Run native assistant Kotlin compilation/JUnit and merged-manifest CI checks. M31.1 is not device-validated until the above passes on a physical Android handset.

### M31.2 — Voice reliability on physical Android

- Use a rebuilt native APK; open an empty loaded chat, Voice. Check microphone permission and offline/system service availability. These are capability checks, not proof of an installed working language model. Select India if English (India) is installed, or another installed English locale. Test device-default and manual locale selection on Samsung. The selected language is scoped to the running app/chat, not a durable account preference.
- Confirm the voice menu closes, then microphone preparation and native-start status appear. Only the recognizer's readiness callback may display Listening. Test permission allowed, denied and revoked, slow dialog dismissal, screen lock before startup, navigation, notification shade blur and quickly tapping Cancel. Nothing may start while locked/backgrounded or after the scope has been cancelled.
- Dictate a short test phrase; verify only the final transcript becomes an editable draft. Speak and send must send exactly one fresh final transcript after explicit confirmation. Read aloud still works. Test native errors (busy, no-speech, unavailable language, denied recognition-service permission) and the start watchdog. Errors must be visible above the composer, not only in scrolled history.
- Arm Hey Buddy on an empty loaded chat. Say unrelated speech and a phrase with a trailing command: no activation or sent text. Say exactly Hey Buddy, wait for Listening, then ask a fresh question. No ambient transcript is stored. Recover at most twice from a busy recognizer with backoff; no automatic transition to network recognition. Disarm, leave the chat, background or lock to stop.
- Start an offline voice conversation and ask three sequential questions while letting Buddy finish each reply. Silence/busy may retry twice without sending anything; permission failure and other errors end the session. Interrupt playback and check that listening resumes only once playback stops. Revoke permission during a turn; no automatic re-prompt after the first capture. End the chat and verify no late answer reopens the mic.
- If the offline service/model is unavailable, intentionally select Voice conversation (system speech) or System dictation. Accept the distinct consent about Android provider network processing; cancel the consent once and verify no capture. System speech is never used by the wake-word or call-control paths. Text and reviewed dictation remain available. No background hotword or locked-screen microphone is added by M31.2.

### M31.3 — Natural intent and grounded answers

- Restart the backend using the merged code (no database migration or new provider key for this milestone). Test typed commands first, then the same requests via Dictate/Speak and send/Voice conversation when native voice works.
- With only the intended secondary Gmail account connected, try “Summerise gmail”, “Read me my latest five emails”, “Catch me up on my emails from today”, “Give me a rundown of my unread emails today”, and “What’s new in my inbox?”. Confirm the scope/count is reflected in the digest, including the 25-message cap, and no mail content is sent to the ordinary AI provider. Bare “Check Gmail” remains an account-status request. Unsupported senders, date ranges and larger counts should prompt clarification rather than read a wider inbox.
- Try “Do I have any meetings tomorrow?”, “What is my schedule today?”, “Play my daily briefing”, “Help me find new backend developer vacancies in Kolkata”, and “Same jobs in Bengaluru”. Check authenticated account scoping, timezone, source links, and honest job recency limitations (new to retained history is not necessarily newly published). “Set a reminder in 20 minutes” still requires fresh action opt-in and approval.
- Test ordinary questions, quoted instructions, negation, multi-task read-only requests, mixed read/write requests, and public lookup containing private account details. Only supported commands dispatch. No email/calendar result may be reused as a public search query or passed to the ordinary model.
- With Tavily and the configured LLM available, try “Look up Taj Mahal”, “What is the latest news about cricket?” and “India vs Sri Lanka cricket score”. The reply should lead with a concise sourced answer, not a retrieval timestamp; inspect publication/match dates on the original links. Quotes and numeric values must match the supplied excerpt, but the system does not independently verify factual accuracy or semantic entailment. If the model fails, expect short selected excerpts explicitly labeled as a fallback, not fabricated scores.

### M31.4 — Push delivery and background reminder diagnostics

- Update backend and mobile together; no new Firebase project, secret, or database migration is required. Keep the existing Firebase configuration. Confirm the APK and backend use the same project. In separate PowerShell terminals at the backend directory, run `npm run dev` and `npm run worker:dev`, with PostgreSQL/Redis running and `JOBS_ENABLED=true`. Do not expose your service account credentials or FCM registration token.
- In Notifications, test both local Android channels; check the notification shade, sound and vibration (including Android notification permission, channel settings and Do Not Disturb). Local tests do not contact Firebase. If they fail, fix device settings/native configuration before troubleshooting Firebase.
- Enable/repair registration, send one FCM test while foregrounded, then observe the matching receipt and whether Android accepted the alert. Next send a test and immediately go Home; open the system notification. FCM acceptance alone is not receipt; matching receipt alone is not proof that sound played. Test IDs are generic UUIDs, not user identifiers; correlation is in-memory during the app session.
- Test on Wi-Fi and mobile data, with permission denied and a muted channel, and verify you receive an actionable status without sharing credentials. Verify registration repair after a token refresh; test with an expired token and project mismatch using a test environment only.
- Schedule a briefing/reminder a few minutes ahead; confirm worker history, notification and actual ringing separately. Overdue jobs indicate a potential worker/Redis issue, not a definitive diagnosis. The local briefing alarm remains independent of push where enabled. Repeat with a locked screen. No guaranteed FCM deadline or new full-screen/locked-screen capability is claimed.

### M31.5 — Manual/voice Calendar events and independent Android alarm reminders

- Update backend and rebuild the Android APK together; no new database migration or Firebase credentials. Calendar write access must already be enabled on the backend and authorized for the chosen Google account. Read-only users can still add a local Buddy alarm for an existing timed event without modifying Google Calendar.
- In Calendar, choose device time zone (e.g. Asia/Kolkata), date, start, duration and custom reminder offset. Review the server-resolved event, then confirm Google reminder only or Google + Buddy device alarm. Confirm the event appears exactly once; if creation is not confirmed, inspect Google Calendar before trying again. No automatic provider retry. Test past reminder, invalid date, DST gap/overlap, denied write scope and changed connection.
- In chat/voice with action proposals enabled, say “Hey Buddy, my interview is tomorrow at 10 am, remind me 15 minutes before,” or “Schedule interview on 29 December 2026 at 10 am and remind me 15 minutes before” (use a future date). The current phone timezone is used when supplied, otherwise the briefing timezone. Verify the approval preview and choose Approve + Buddy alarm. No Calendar event or local alarm before confirmation. Voice chat still needs supported speech recognition; locked-screen wake-word support is not part of M31.5.
- Enable Android exact alarm and notifications in Calendar, optionally full-screen intent. Test a future alarm while app is foregrounded, in background, locked, in airplane mode, and after normal reboot/unlock; confirm sound, visibility, dismissal and five-minute snooze (only if the new alarm will still be before or at the event start). Test concurrent events, permission revocation, silent channel, DND, cancelled alarms, snooze then cancel, signout/account switch and Calendar disconnect. No private title/audio appears on the lock screen. Ordinary Google Calendar reminders remain independent. Android/OEM settings, force-stop and power-off can prevent local alarms; a notification rather than full-screen UI is possible.
- Local alarms are one-shot, independent of Google changes and FCM. If an event is edited/deleted elsewhere or a remote session revoked, cancel/recreate on this device; local signout/disconnect clears alarms. A pending alarm stores only opaque owner/event IDs and timestamps. Lost API response, permission failure or leaving the app before local scheduling can leave a confirmed Google event without a Buddy alarm; add one explicitly from Calendar. At most 32 device alarms; exact scheduling up to one year. Native Kotlin/JUnit and merged-manifest CI, then real-device tests, are required before marking the feature verified.

### M31.6: Optional locked-screen wake-word session (physical Android device required)

- With a supported Android 12+ device, install an offline English model (India, US or UK).
  From Hands-free assistant, select that language, explicitly arm while charging or for
  a temporary 15-minute session on battery, grant microphone and notifications, and
  wait for actual Listening status. Verify the ongoing microphone notification and Stop action.
- Lock the display, say unrelated speech (no alert or chat history change), then say
  "Hey Buddy" alone. Expect a generic wake notification, not an automatic activity launch,
  microphone conversation or private audio on the lock screen. Tap and authenticate,
  then choose New voice chat. Verify a second wake does not trigger without rearming.
- Test both charging and battery sessions: unplug during charging-only listening,
  timeout, notification Stop, return to Buddy, navigate away, switch account/sign out,
  revoke microphone/notifications, remove app from recents and reboot. No automatic restart.
  Confirm the microphone indicator disappears; manual dictation remains usable.
- Test missing offline recognizer/language, disabled channels, recognition busy/errors,
  and Samsung battery/background restrictions. Do not claim support if no wake notification
  arrives with the display locked. Manual voice, Quick Settings and the device-assistant
  shortcut remain available. Android's foreground microphone and keyguard restrictions
  still apply; no always-on or direct locked-screen private command execution.

### M31.7: Extended authorized hands-free sessions and direct voice handoff

- On Android 12+ with offline English recognition, verify the selectable durations:
  charging-only 15 minutes, 1 hour, 4 hours; battery or charger 15/30 minutes.
  Verify charger-only unplug cancels, the OS notification Stop disarms, and expiration
  still uses the original elapsed-realtime deadline (not wall-clock changes).
- Arm with direct voice **off**; lock and say the exact phrase. Leave the alert unanswered.
  Recognition must pause for its 60-second invitation, then return to listening if the
  session is still authorized. Check old/expired alerts cannot open a voice chat.
  Accept the next alert and authenticate; expect the hands-free screen, not auto voice.
- Arm with direct voice **on** after reading the opt-in. Lock, say Hey Buddy, tap the
  alert and unlock. Expect a newly created, loaded chat to start an offline voice
  conversation without a second consent dialog. No command or private audio before
  unlocking. If backend/history/focus/recognition cannot be ready within the short
  handoff window, use the visible manual voice controls. Memory and action proposals
  start off, and approval requirements remain unchanged.
- During the direct voice conversation say "rearm Hey Buddy" exactly. It must be
  handled locally, end voice capture/playback and return to the hands-free screen
  to resume only the remaining original authorization. No deadline extension,
  no automatic rearm after ordinary stop, and no start after leaving the screen,
  unplugging (charging-only), signing out, process death, or reboot.
- Check that a different account, duplicate notification, canceled keyguard,
  slow network, expired lease, app navigation or backgrounding cannot launch
  deferred microphone capture. Test ordinary manual voice on unsupported devices.
- Samsung: compare normal battery settings with user-chosen unrestricted operation,
  screen off and charging; inspect Sleeping/Deep sleeping apps and power saver.
  Verify help is shown without granting exemptions or changing settings automatically.
  Android's intermittent speech recognizer is not an always-on hotword DSP.
  Record observed detection success, time to wake, missed alerts, battery/heat and
  microphone-indicator behavior before calling the extended mode production-ready.

### M31.8 — Final integration and physical-device gate

Follow [V1_DEVICE_ACCEPTANCE.md](V1_DEVICE_ACCEPTANCE.md) in order with the exact reviewed backend/APK. The new read-only APK verifier checks signature, binary manifest safety, and (if a single authorized non-emulator device is connected) installed APK SHA-256 equality. It does not install anything, read account data, validate actual voice, deliver a notification, or perform provider operations. CI and fixture successes do not satisfy the device acceptance matrix; record individual observed passes/failures/blocked optional features before approving a stable release.
