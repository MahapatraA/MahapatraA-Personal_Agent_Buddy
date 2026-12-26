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
- On a native Firebase build, test ordinary notification, voice invitation foreground receipt, background tap and cold-start tap. Answer, repeat, ask separate Gmail, Calendar and jobs questions, then end; dismiss must never speak or request microphone permission. Test disabled settings, expired notification, app background during playback/dictation, denied mic, no offline recognizer, sign-out and account switch. Other spoken requests must enter chat only after explicit choice and stay unsent until confirmed. No notification should reveal private briefing content or use full-screen call permissions.
