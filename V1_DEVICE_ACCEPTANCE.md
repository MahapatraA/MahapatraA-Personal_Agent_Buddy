# M31.8 — V1 release candidate, physical-device acceptance

**Status: physical testing pending.** This is a release gate, not a new feature. M31.7 was merged; keep `1.0.0-rc.1` until device and live-provider evidence is recorded. A green CI run, successful APK preflight, installed application or generated briefing history is not proof of functional delivery.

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
node scripts/verify-android-device.mjs --apk "mobile/android/app/build/outputs/apk/release/app-release.apk" --sdk "D:\Android\Sdk"
```

It reads only the installed Buddy APK into a temporary directory and deletes the copy. It prints no device serial, app data, contacts or logs. It fails closed if the installed file differs, the phone is an obvious emulator, or the installed package is split/absent/unreadable. No APK is installed or changed by the verifier. ADB access is optional for manual tests; if cannot be verified, record that gate as blocked rather than passed.

## 3. Record the test baseline

- Candidate commit (from `git log -1 --oneline`):
- APK SHA-256 / signing identity verified privately:
- Date, phone model, Android / One UI version:
- Backend and worker version/commit; fixture-account setup:
- Device preflight: **Pending**
- Live smoke (`node scripts/verify-staging.mjs`, with fixture credentials; see LIVE_TESTING): **Pending**

Use **PASS**, **FAIL**, **BLOCKED** (missing permission/configuration/hardware) or **N/A** (explicitly opted-out feature). A failure or blocked required feature prevents that release path. N/A is acceptable only if the feature is genuinely optional and disabled/unadvertised on that device; verify its fallback. Test each row independently; a working history screen does not establish delivery, and an accepted FCM request is not a received notification.

## 4. Run in order on the actual Samsung phone

| ID | Test | Expected result | State |
|---|---|---|---|
| 01 | Sign in, open normal text chat, restart app, reconnect after airplane mode | HTTPS works, session restores, error is recoverable, no duplicate messages | Pending |
| 02 | Create two conversations, send different natural prompts | Two meaningful titles survive restart; no stale “New conversation” labels after first successful message | Pending |
| 03 | Enable memory/actions in Options; reopen chat and switch accounts | Preferences behave as disclosed for current sign-in; no cross-account inheritance; every consequential action still requires approval | Pending |
| 04 | Connect ONLY secondary Gmail fixture; ask “summarize Gmail,” “summerise my latest gmails,” and “Buddy, summarise my last 5 emails” | Local intent routes to the connected account, summary reflects real fixture messages or actionable configuration error; no primary mailbox or invented data | Pending |
| 05 | Ask current public question in plain language and via explicit web command | Current sources/links are shown, a useful summary when evidence is available; no invented live result or raw excerpts presented as a verified answer | Pending |
| 06 | Open Notifications: local test, send remote test, background and lock phone; repeat after repair | Local alert proves channel; FCM accepted **and actual device receipt** confirmed separately, generic content only; no claim of delivery from server acceptance | Pending |
| 07 | Schedule daily briefing 3 minutes ahead in device time zone (Asia/Kolkata if selected); add a second daily time | Native alarm invitation rings/alerts at chosen local time if permissions permit; history generated by worker independently; answer, unlock, listen and ask follow-up | Pending |
| 08 | Create synthetic interview event manually, then by natural-language voice/text “Interview tomorrow at 10 AM, remind me 15 minutes before” | Correct date/time/zone and reminder preview before approval; event visible in Calendar; distinct local alarm permission and scheduling status | Pending |
| 09 | Create nearer fixture Calendar event with reminder 2 minutes before; test offline and while locked | Alarm rings/alerts at expected time when permitted; cancel/deleting fixture cancels associated alarm; no private data while locked | Pending |
| 10 | Search a specific job role/location and fresh postings; enable a fixture monitoring schedule | Real configured public board links, distinguish freshness and prior observations; no fabricated jobs, no submissions; unsupported sources clearly stated | Pending |
| 11 | Tailor resume using synthetic resume, draft and review | No fabricated qualifications; approval/review before any supported external submission. Keep submission disabled without authorized sandbox verification | Pending |
| 12 | Voice: Dictate, Speak and send, Start voice conversation, Read latest reply | Recognizer actually starts and visible listening state; transcript correct, reply audible; silence/errors recover, Stop stops; manual provider fallback available | Pending |
| 13 | Arm in-chat Hey Buddy, test exact phrase and unrelated speech | Only intended wake starts voice; no other ambient text stored by Buddy; navigation stops capture | Pending |
| 14 | Hands-free: arm 15 min charging-only, wait for status Listening; lock phone and say Hey Buddy alone | Generic wake alert appears; no microphone conversation/private data while locked; unsupported engine/settings produce actionable fallback | Pending |
| 15 | Enable direct voice opt-in, accept alert and unlock; ask a question and say “rearm Hey Buddy” | No additional consent dialog; assistant actually listens in new chat; exact local rearm resumes only original remaining time. Ignored alerts pause/resume; stop, unplug, timeout, sign out and reboot disarm | Pending |
| 16 | Test longer authorized listening on charger, then power saver/normal settings, screen off | Observe real detection vs misses, elapsed-time bounds, battery/heat and notification Stop; use fallback if Android interrupts recognition. No claim of unattended indefinite listening | Pending |
| 17 | Caller announcements: choose Buddy for caller ID if offered; test incoming call from a consenting fixture contact | Android role/status and permission accurately shown; supported announcement behavior, not direct answer/reject in ordinary release. If unavailable, existing Phone app remains functional | Pending |
| 18 | Voice contact command with a consenting fixture contact | Resolve intended contact, confirm/open system dialer; no unexpected call. Direct default-dialer answer/reject is intentionally debug-preview-only and must not be advertised as release-ready | Pending |
| 19 | Deny microphone, notification, exact-alarm, contacts permissions; deny device assistant role | Relevant features degraded with actionable settings/fallback; ordinary chat/phone usability unaffected | Pending |
| 20 | Disable notifications/schedules, disconnect fixture OAuth, revoke account session, sign out | No stale pending alarms, pushes, private data or background mic after sign-out; no cross-account state | Pending |

Do not place real emergency calls, send real applications, or test with private messages. For incoming call **answer/reject preview**, use the separately opted-in debug build and the native dialer checklist in [mobile/UX_TESTING.md](mobile/UX_TESTING.md). Keep that feature disabled in the ordinary APK until separately physically validated.

## 5. Release gate

Record failures using the row ID, expected/observed behavior, platform/version, reproducible steps and sanitized status/error code. Avoid raw logs or credentials. Repeat failed rows after fixes on a newly verified APK; do not carry passes to a changed build without targeted retesting. Disable temporary debugging afterward and clean up fixtures.

- **Required:** backend/worker readiness, ordinary chat, identity/consent, release signing/installation, fallback and cleanup.
- **Opt-in integrations:** Gmail, Calendar/reminders, FCM/briefing, job tools, voice/hands-free/caller screening must pass on the intended device before being enabled/marketed there.
- **Not release-ready by design:** full default-dialer preview, indefinite or unconfirmed lock-screen voice, production application submission without employer-authorized sandbox, public service without separate privacy/security gates.

After these gates are reviewed, the maintainer can approve a stable candidate, production signing and a release tag. This milestone does not create them.
