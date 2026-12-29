# M32.7 — V1 release candidate, physical-device acceptance

**Status: physical testing pending.** This is a release gate, not a new feature. M32.6 was merged and its four PR CI workflows passed; keep `1.0.0-rc.1` until device and live-provider evidence is recorded. A green CI run, successful APK preflight, installed application or generated briefing history is not proof of functional delivery.

## 1. Prepare one consistent build

Use a dedicated Buddy fixture account, secondary Gmail test account, test Google Calendar and Firebase project. Use HTTPS for release builds, a disposable test database if possible, and no real job applications or messages. Keep secrets in local ignored configuration; do not commit `.env`, credentials, keystores, APKs, device screenshots or logs. Read [LIVE_TESTING.md](LIVE_TESTING.md) for isolated provider setup and cleanup.

Windows PowerShell (adapt paths to your checkout; review/stash your own modifications before pulling):

```powershell
cd D:\b
git status --short
git pull --ff-only
git log -1 --oneline

cd backend
npm ci
npm run typecheck
npm run build
# Back up the existing development database first, and verify the target database.
npm run db:migrate
npm start
```

In a separate PowerShell, start the worker if scheduling is configured, with the same backend environment/Redis/database:

```powershell
cd D:\b\backend
npm run worker
```

In another PowerShell, retain your existing ignored `mobile/.env` with the HTTPS backend origin and optional Android Firebase client config file path. Do not add the Firebase service-account secret to mobile config. Back up any existing app signing key privately. Do not use a preview dialer flag for the ordinary candidate.

```powershell
cd D:\b\mobile
npm ci
npx expo-doctor
node ../scripts/check-native-config.mjs
npx expo prebuild --platform android --no-install
cd android
.\gradlew.bat assembleRelease --console=plain
```

The expected single APK is `D:\b\mobile\android\app\build\outputs\apk\release\app-release.apk`. Use the existing signing identity for an in-place update. Do not use a clean prebuild before securing existing signing material, and do not uninstall or clear app data to solve a signature mismatch. Expo-generated test release APKs may use a development key; this is not a production signing or distribution approval.

## 2. Read-only APK/device preflight

From repository root (Node 24, Java, Android SDK build-tools and platform-tools):

```powershell
cd D:\b
node scripts/verify-android-device.mjs --apk "mobile/android/app/build/outputs/apk/release/app-release.apk" --sdk "D:\Android\Sdk" --apk-only
```

This verifies the APK signature, expected package/version, non-debuggable manifest, critical native components, microphone foreground-service type and disabled release dialer. It prints the APK SHA-256, not certificate contents or environment secrets. An APK that passes is structurally eligible for testing, not proven safe or functional.

Install the reviewed file using your usual method. For an explicitly authorized connected test phone, `adb install -r <apk>` can update if the signing identity matches. Confirm the installation success; do not uninstall on failure. Enable USB/wireless debugging temporarily and approve the computer on the phone. To confirm the **exact installed bytes** match:

```powershell
adb devices
node scripts/verify-android-device.mjs --apk "mobile/android/app/build/outputs/apk/release/app-release.apk" --sdk "D:\Android\Sdk" --record
```

It reads only the installed Buddy APK into a temporary directory and deletes the copy. It prints no device serial, app data, contacts or logs. It fails closed if the installed file differs, the phone is an obvious emulator, or the installed package is split/absent/unreadable. No APK is installed or changed by the verifier. With `--record` it also requires a clean checkout and creates `.tmp/buddy-device-acceptance.json` only after installed bytes match. This existing git-ignored directory is local, private evidence. The record binds the checkout commit, digest, Android API, numeric version and preflight timestamp, but does **not** prove which source built an APK. The maintainer must attest build and backend provenance separately. The script refuses to overwrite an existing record. Archive old records privately before testing a new candidate. Do not commit or upload them. ADB access is optional for manual tests; if cannot be verified, record that gate as blocked rather than passed.

## 3. Record the test baseline

Open the ignored local record:

```powershell
notepad .tmp\buddy-device-acceptance.json
```

The script leaves all 32 functional rows at `NOT_RUN`. Do not set a row to
PASS merely because CI, a server response, or the APK preflight succeeded.
Record the test phone model and One UI version privately, along with the
backend/worker commit and fixture setup; device serials are not needed.
The `reviewer` fields start false; set them true only after actually
verifying the clean-source build, matching backend/worker, fixture-only
testing and release review. This is a self-reported checklist, not independent
device instrumentation or publication approval.

All feature groups initially selected true reflect the intended Buddy V1
capabilities. If you explicitly decide to disable an optional group for this
release path, set its boolean false; mark its rows `N/A` with the actually
tested fallback. Locked calls require locked voice, which requires ordinary
voice. Locked Calendar/web rows are required when both respective groups are
enabled. A bug or unavailable permission/configuration is **FAIL/BLOCKED**,
not an opt-out. Do not downgrade a desired feature merely to obtain a passing
gate. The incoming default-dialer preview is not part of the ordinary release
and is tested separately on a spare device.

Use `PASS`, `FAIL`, `BLOCKED`, `NOT_RUN` or `N/A`. Enter a short
sanitized one-line observed result (8–240 characters) for each tested row.
Do not include Gmail text, search queries about private data, caller names,
numbers, credentials, API URLs, APK paths or raw logs. For example, a passed
fixture alarm may record "Audible alarm at selected local time; answer opened briefing."
A required or selected row must PASS to satisfy the local checklist.

## 4. Run in order on the actual Samsung phone

| ID | Group | Test and pass condition |
|---|---|---|
| 01 | Required | Start HTTPS backend and worker; database health, migration readiness, fixture live smoke via LIVE_TESTING. |
| 02 | Required | Sign in, text chat, two meaningful conversation titles, restart, airplane mode/reconnect; no duplicate messages or stale session. |
| 03 | Required | Toggle memory/actions in Options; reopen, switch accounts, confirm behavior as disclosed, no cross-account state or unapproved actions. |
| 04 | Gmail | Connect only secondary fixture Gmail; ask "summerise my latest gmails", "summarise Gmail", "last 5 emails"; real fixture summary, no primary account. |
| 05 | Web | Ask a current public question naturally and explicitly; useful grounded result and real source links or actionable failure, no invented live result. |
| 06 | Push | Local test plus FCM remote test foreground, background and locked. Record actual device receipt, not just server acceptance. Generic content only. |
| 07 | Briefing | Select local timezone (e.g. Asia/Kolkata) and two times a few minutes ahead. Confirm worker created history and each native alarm actually alerts; answer/unlock, listen, ask follow-up. |
| 08 | Calendar | Create synthetic interview manually and via voice/text, preview tomorrow 10 AM with 15-minute offset; correct date/zone/offset before approval, visible Google event. |
| 09 | Calendar | Create near-term fixture event/reminder, lock device and test offline alarm; cancel/delete fixture and confirm associated local alarm is removed. |
| 10 | Jobs | Search role/location and newest listings; validate public-board URLs and saved results, enable fixture monitoring and observe new-vs-prior handling. |
| 11 | Jobs | Tailor synthetic resume; draft reflects real input, review controls work, no unapproved external submission. Production automated submission remains disabled. |
| 12 | Voice | Dictate, Speak and send, Start voice conversation, Read latest reply. Visible listening, correct transcript, audible reply, two turns, silence/error recovery and Stop. |
| 13 | Voice | Arm in-chat Hey Buddy; unrelated speech ignored, wake starts voice, navigation stops microphone. |
| 14 | Locked voice | Basic wake-only mode: lock screen, say Hey Buddy alone; generic alert, unlock-first fallback, no private data. |
| 15 | Locked voice | Opt into locked public voice. Screen off, say "Hey Buddy, what is the Taj Mahal?" in one utterance; bare wake then question also works. Unrelated speech is ignored. Repeat with packaged model and Android fallback when available. |
| 16 | Locked voice | Exercise charger-only and battery modes, repeated question/follow-up, end voice chat, rearm, notification Stop, original duration limit and screen-off idle. Include an explicitly authorized 8-hour overnight charging session and a longer battery session; verify expiry/Stop and measure heat/battery behavior. |
| 17 | Locked voice | Revoke microphone or notification access, expire session, unplug during charging-only, sign out, reboot, remove from recents. Verify no unintended rearm or capture. |
| 18 | Locked calls | Enable locked calls; save exactly one consenting fixture contact. Say "Hey Buddy, call Test Contact", then confirm call. Correct contact and original Phone app, actual call observation. |
| 19 | Locked calls | Cancel, let confirmation expire, duplicate/ambiguous contact, unknown name, raw number and unsupported dial syntax: no call without a valid explicit choice followed by confirmation. Do not try a real emergency number. |
| 20 | Locked calls | Also enable Automatically rearm. During confirmed call mic is released; after Telecom busy then idle and server reset, original session resumes listening. Test another incoming fixture call. |
| 21 | Locked calls | Stop/expiry during pause, cancelled SIM chooser, lost network during reset, second call during recovery and permission revocation: no premature rearm or redial. |
| 22 | Caller ID | If supported and selected, choose Buddy screening role and allow contact lookup on a consenting fixture call; verify actual announcements and restore previous app as needed. |
| 23 | Required | Deny mic, notifications, exact alarms, contacts and role; ordinary chat and original Phone app remain usable, actionable fallback. |
| 24 | Required | Disable schedules and notifications, disconnect fixture OAuth, revoke account, sign out. No stale alarms, pushes, private state or microphone. |
| 25 | Required | Ordinary release has no replacement-dialer UI (including locked answer/reject) and no unchecked job submission or claims that either is ready. |
| 26 | Required | Verify same signing identity and safe upgrade, inspect release/privacy configuration and release blockers. Not a stable distribution approval. |
| 27 | Locked voice + Calendar | Say "Hey Buddy, schedule test interview tomorrow at 10 AM remind me 15 minutes before" while locked. Confirm event, real Google write and local alarm; separate cancel/denial test causes no write. |
| 28 | Locked voice + Web | Ask a fresh public lookup with wake prefix while locked; grounded response or honest evidence failure; disabled scope cannot search. |
| 29 | Locked voice | With Calendar disconnected, enable locked standalone alarms. Lock and say “Hey Buddy, remind me to study in 2 minutes”, confirm alarm, then disconnect network. Observe ringing, snooze, dismiss. Repeat with cancellation, stale confirmation and denied exact-alarm permission; no alarm. |
| 30 | Gmail | Fixture mailbox has more than 25 messages over more than a year. Explicit historical range, all-date and recent queries show consolidated counts; test a 60-message preceding-24-hour fixture with expanded scheduled digest enabled, and old 25-message consent unchanged; any limit/unavailable page is marked partial and continuation totals are labeled. Reconnect different fixture account and verify old continuation is refused. |
| 31 | Briefing | Answer an alarm; enable AI and action proposals and optionally saved-memory recall. Alternate local briefing topics, numbered/remaining email highlights and action-related questions, general questions and Calendar/standalone alarms. Check exact approval, resumed conversation with selected recognizer, memory off fallback and no private briefing text in model requests. |
| 32 | Locked voice | Interrupt capture/release or disconnect network during an ordinary question. Bounded recovery only after context reset succeeds, no repeated confirmed actions, no deadline extension; denied permissions and Stop disarm. |

For blocked/failed rows, preserve the row ID and a sanitized reproduction.
Do not progress to stable release until the required/intended functionality
is verified.

Do not place real emergency calls, send real applications, or test with private messages. For incoming call **answer/reject preview**, use the separately opted-in debug build or non-debuggable R4 test candidate and the native dialer checklist in [mobile/UX_TESTING.md](mobile/UX_TESTING.md). Keep that feature disabled in the ordinary APK until separately physically validated.

## 5. Local evidence and release gate

After all selected tests, run from the same clean checkout:

```powershell
node scripts/device-acceptance.mjs check --apk "mobile/android/app/build/outputs/apk/release/app-release.apk"
```

The checker rejects different commit or APK digest, invalid metadata, missing
or blocked rows, inconsistent opt-outs and incomplete attestations. A passing
result checks the structure and consistency of your recorded observations;
it does not independently verify them, other Android devices, actual provider
delivery, production signing, or readiness for publication. Do not upload the
local record. Re-run preflight and affected tests for a changed candidate; do
not copy old evidence into a fresh record.



Record failures using the row ID, expected/observed behavior, platform/version, reproducible steps and sanitized status/error code. Avoid raw logs or credentials. Repeat failed rows after fixes on a newly verified APK; do not carry passes to a changed build without targeted retesting. Disable temporary debugging afterward and clean up fixtures.

- **Required:** backend/worker readiness, ordinary chat, identity/consent, release signing/installation, fallback and cleanup.
- **Opt-in integrations:** Gmail, Calendar/reminders, FCM/briefing, job tools, voice/hands-free/caller screening must pass on the intended device before being enabled/marketed there.
- **Not release-ready by design:** full default-dialer preview, indefinite or unconfirmed lock-screen voice, production application submission without employer-authorized sandbox, public service without separate privacy/security gates.

After these gates are reviewed, the maintainer can approve a stable candidate, production signing and a release tag. This milestone does not create them.


F10 caller acceptance supplement: exercise foreground and separately authorized
background/locked announcements, role/permission revocation, offline TTS
availability, quiet hours and interrupted calls on the target device. Exercise
the native call-bound voice grant through routine Telecom updates and startup
retry in the separately opted-in test dialer. These tests supplement the existing caller ID,
hands-free and call-control cases; they do not change release gates or mark
any physical-device case as passed.


### R4 — separately gated phone candidate (not ordinary V1 release)

The ordinary APK still excludes the replacement phone components. For the owner's
**spare physical test phone**, with the same app/backend configuration, build:
```powershell
cd D:\b\mobile\android
.\gradlew.bat :app:assembleRelease -PbuddyDialerCandidate=true --console=plain
cd D:\b
node scripts/verify-android-device.mjs --apk mobile/android/app/build/outputs/apk/release/app-release.apk --dialer-candidate --apk-only
```
This is a non-debuggable test APK, not approval to distribute or replace the daily
Phone app. Use an existing compatible test signing identity; archive the APK
separately. Do not record it with the ordinary release acceptance script. Before
replacing it with an ordinary APK, restore the original Phone role through Android
settings. Ordinary builds must omit both candidate and preview flags. CI verifies
both variants independently, including the actual candidate APK manifest and
signature; only physical testing verifies real calls.

- Save two or three consenting fixture numbers under one exact name, with distinct
  last-four digits. Ask to call the name while locked; choose a number, then confirm.
  Verify expiry, cancellation, changed contacts, identical suffixes, no choice,
  malformed or mixed commands and missing contact/phone permissions never dial.
- First test screening with the original Phone app. If Android doesn't offer the
  screening role, don't force it; the ordinary Phone app remains usable. On the
  candidate, explicitly choose Buddy as Phone but retain the existing screening
  app. Verify caller announcements only after separate session consent, duplicate
  callback suppression, private names/numbers, quiet hours, unknown calls, lock,
  and role/permission revocation. No guarantee for OEM callback delivery.
- During the candidate's ringing screen, opt in to 15 min, 1 hour or 8 hours of
  incoming voice commands on the unlocked settings screen. Verify actual focus
  after confirmation, deny/revoke permissions, locked answer/decline, negative
  or conflicting speech, call waiting, manual controls, expiry and cancellation.
  The grant is process-local; no microphone outside an eligible visible ringing
  screen, no call audio recording, no cloud recognition. Verify R3 paused wake
  resumes only after observed busy-to-idle and a successful session reset.
- Run the full native phone checklist on both test devices/carriers before any
  production enablement. Video, conferences, RTT, call history, OEM/carrier
  behavior and emergency handling remain unvalidated/incomplete. Use simulators
  for emergency cases, never a real emergency call. If any safety gate fails,
  restore the original Phone app. Do not mark ordinary replacement dialing or
  physical-device gate fulfilled based on CI or this candidate alone.
