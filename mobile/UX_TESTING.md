# Mobile UX verification (M23)

Run with a dedicated development backend and synthetic data. Never use real account credentials, private messages, applications or device tokens in test fixtures.

## Automated

From `mobile/`:

```bash
npm ci
npm run typecheck
npm test
npm run check:expo
npm run export:android
npm run export:ios
```

Tests cover send gating, retry identity preservation in the API client, consent summaries, text contrast, voice lifecycle and push/session behavior. Bundle exports do not prove native layout, accessibility or device permissions.

## Native release checklist

Follow [the M26 live-testing guide](../LIVE_TESTING.md) for a dedicated staging target, USB/HTTPS connectivity and evidence matrix. App Transport Security is strict on iOS and Android application backup is disabled. The credential-free config check is not a native build.

Test both Android and iOS in a configured development build; use a small phone and tablet, portrait orientation, enlarged system text, VoiceOver/TalkBack and native keyboards.

- Sign in/register, rotate stored session, sign out and verify private screens are cleared. Airplane mode or unavailable backend must show a recoverable error, not an empty success state.
- Home: create/open/delete a conversation, refresh and paginate; Tools and Settings reach every workflow; long titles and large text wrap without obscuring actions.
- Chat: enter multiline text with the keyboard open, open/close options, check the visible opt-in summary, send, scroll history and retry the same request after network interruption. Failed history refresh must block a new request until synchronization; discard requires confirmation. Voice dictation is not auto-sent and read-aloud requires consent.
- Approvals: pending items appear first; exact payload, expiry and approve/reject confirmation remain visible. Verify memory and action toggles are off on a new message.
- Gmail/Calendar: read-only OAuth callback, code entry with keyboard, search, pagination, email preview approval, disconnect and empty/unavailable states. Check that sensitive text never appears in notification banners.
- Briefings and jobs: scheduling consent, saved results, empty states, manual application handoff and destructive clear/disable confirmation.
- Notifications: permission refused, native configuration unavailable, opt-in, disable, test delivery, refresh and account switching.
- Verify text sizes, focus order, contrast, status announcements, touch targets, keyboard inset and safe-area handling. Use a dedicated test Firebase/Google project for live checks.

Keep the app's light theme consistent with the existing Expo light setting. Native screen screenshots and device test results are required before public distribution; current automated checks do not replace them.

### M27.1 device regressions (pending physical validation)

- On Android with Samsung Keyboard, type multiline text; confirm composer and Send stay above the keyboard, history scrolls, and secondary controls return after dismissing it. Repeat with large system font and iOS keyboard.
- Send the first message, return to Recent, reopen the conversation, and restart the app. Confirm the persisted title and activity timestamp. Rename it and send another message; confirm the rename survives. Verify legacy conversations receive titles after migration.
- Send a prompt requesting headings, bold text, bullets and code. Confirm formatted, selectable text and that HTML/URLs do not launch anything. Confirm user's own message text remains literal.

### M27.2 voice command regression (physical device pending)

- Tap Speak to Buddy, decline the confirmation: microphone must not start. Confirm and say “Buddy, show my calendar”; verify one saved user turn and one reply, then bounded speech playback.
- Deny microphone permission, cancel mid-speech, switch apps during recognition or response, and navigate back; no late send or unsolicited speech playback.
- Dictate still requires manual Send; retry a lost response with the same request ID and verify no repeat tool execution or automatic replay.
- With integrations disabled, test Gmail, Calendar, jobs and briefing commands: display truthful setup/connection guidance. With a test calendar and configured public job boards, confirm read-only results; no outbound AI receives local results or later local history. Verify relevant tool navigation button.

### M27.3 Gmail digest (live device/provider pending)

- Connect only a secondary test Gmail account. Ask for recent, today and unread summaries via typing and one-shot voice. Verify action/career highlights, local time zone, empty inbox versus unavailable/partial, and no message sends or attachments. Check original email before acting; verify the next ordinary model turn does not receive digest content.
- Enable daily briefing with Gmail alone, then enable its digest switch and authorize at a near-future local time. Check the saved digest, categories, partial indicator and generic push if FCM configured. Ask Buddy to read the latest saved briefing.
- Decline consent, disable the digest, disconnect Gmail or delete history while a job is pending. Verify new digest reads stop and a revoked run cannot save or push. Existing saved copies in conversations must be deleted from their own chat.

### M27.4
- With flag off, verify read-only connection remains functional and no write permission option appears. With flag on, choose write consent on a secondary account; confirm exact scope. Reject consent and reconnect read-only; event requests must not create anything.
- Set zone to Asia/Kolkata. Speak/type “Schedule my OA tomorrow at 6 pm remind me 15 minutes before” with Actions off, then enabled. Verify preview shows local date, 18:00–18:30, 15-minute reminder. Reject; verify no event. Re-propose and approve; verify exactly one event in Google Calendar and notification at 17:45 (test a near-future event for delivery). Check replay, expired approvals, disconnected/reconnected account and unknown-outcome warning. Verify no invitations or email, no AI provider request, and no auto-retry on timeout. Rebuild APK and complete on-device tests.

### M27.5
- Configure permitted Greenhouse/Lever fixtures and Redis worker. Search “SDE-1” in Bengaluru; verify aliases rank junior roles and exclude unrelated/senior titles. Search new jobs; confirm label means not in retained saved history, not verified publication date. Check official board for present, complete-absent, partial and unavailable results; never infer closure from partial feeds.
- With Actions off, speak “Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me”; no schedule changes. Enable Actions, repeat, review exact boards, time zone and push, then reject/approve. Confirm next occurrence and at most one run, only newly saved matching IDs notify, no duplicate entries, independent source failures shown. Disable or change settings before approval; stale proposal cannot restart monitor. Confirm old schedules need fresh consent after upgrade. Test official links, FCM and native device.

### M27.7.2 (physical device pending)
- Test Samsung Keyboard and Gboard, iOS keyboard, multiline input, rotation where supported, large text and gesture/three-button navigation: composer and Send remain visible, list scrolls, controls restore on dismiss, no double keyboard gap.
- Select each editable command, replace/cancel an existing draft, check disconnected/disabled/failed status, and verify no tool runs before Send. Reopen conversation and confirm saved title and local action links; model-generated links remain inert. Confirm Open/Cancel for official job URLs.
- Switch between conversations, retry a timed-out request, and dictate/read aloud/speak-and-send; verify no cross-conversation draft, stale voice completion, or duplicate retry. Approvals remain explicit.
- Propose a generic reminder with Actions off/on, reject then approve a fresh proposal, check wall-time and relative-time resolution, and verify configured push delivery with the screen locked. Distinguish Android/iOS build/export checks from actual device behavior.

### M28.1 device contact dialing

- Build a fresh native Android APK (local Expo module is autolinked at prebuild). Install on a test device; add test contacts with unique names, duplicate names, multiple numbers, an international number and a number with an extension.
- Type and send “Buddy, call Test Contact”; repeat via Dictate/Send and Speak and send. Verify the local contact screen is prefilled and no contact command is saved or sent to the API. From Tools, verify lookup is reachable independently. Cancel or deny Contacts permission; no lookup/dial. Grant, retry and verify only exact matches are shown; unknown names and unsupported numbers never dial.
- Select a matching number explicitly. Verify the system phone app displays the expected number but no call starts until you tap its Call button. Test Back, rapid taps, screen changes, app switch/lock, permission revocation and returning from the dialer. No late lookup or repeated handoff should appear. Use a consenting test recipient if placing a call; avoid emergency numbers.
- Verify the manual contact lookup requests Contacts only, not direct calling, call log or answering permissions. M32.5 separately requests direct-call and phone-state access when locked calls are opted in. Inspect network traffic using synthetic contacts to confirm their names and numbers stay local. Ensure ordinary chat, voice playback, FCM and Gmail/Calendar are unaffected. On iOS/Expo Go, verify an unavailable message rather than a crash. JS tests/Expo exports and autolinking checks are not native compilation or physical-device evidence.

### M28.2 incoming caller announcements

- On a rebuilt Android 10+ device, open Tools/Settings → Incoming caller announcements. Confirm OFF initially, decline role request, deny Contacts permission, and verify voice cannot enable. Choose Buddy explicitly, return and refresh. Verify actual selected caller-ID role, not a change in default Phone app. Test enabling and disabling; restore prior spam screening role after experiments.
- Call the test device from a consenting saved contact with a simple unique name; from an unknown number and a duplicate/ambiguous name. With Buddy open and an idle device voice engine, confirm known name or generic screen-eligible announcement, no spoken number, no call delay, no blocked/rejected/silenced call. Some hidden/private calls may not be delivered to the service. Test existing dialer UI and outgoing M28.1.
- Test silent/vibrate, Do Not Disturb, another active call, microphone dictation, read-aloud, lock screen/app switch and rapid/repeated calls. No unwanted/overlapping announcement, replay after returning or interruption of unrelated playback. Deny/revoke role or permission, sign out, restart and switch account; ensure consent resets when appropriate and no stale event. Check screen status after role dialog or activity recreation. With the role held but announcements off, calls must still ring normally. Test only on consenting test numbers.
- Check native merged manifest service binding permission, roles and runtime permission list; verify no new direct-call/answer/call-log permission. Test on Samsung/physical Android 16 and a second Android device, with an offline TTS voice. No physical validation or native compilation is implied by passing JS mocks or autolinking. On unsupported runtime/iOS report unavailable without crashing.

### M28.3 incoming call voice control (activation deferred)

- In the next native build, Tools/Settings → Incoming call voice control must report activation pending; no call control button or default-dialer role request is available. Existing Phone app, M28.1 dialing, M28.2 caller alerts and ordinary dictation remain unchanged.
- Inspect the merged Android manifest: the InCallService must be disabled and unexported with BIND_INCALL_SERVICE protection; no direct answer or call log permission, no default-dialer intent filter. The native readiness constant must also be false.
- Future activation requires a full Android default-dialer UI (including incoming/ongoing calls and emergency fallback) and explicit role selection. Then test with consenting test numbers: exact voice answer and decline, unrecognized/negative/ambiguous commands, timeout, delayed result after call replacement, caller disconnect, call waiting, active/held/video/conference calls, restricted and emergency paths using safe simulator fixtures (never place a real emergency call), backgrounding, screen lock, sign-out, permission revocation, role loss and concurrent dictation. Confirm one call-specific action only, no automatic retry or global hangup, and accurate UI status. Use a physical device and a second Android implementation before enabling.
- Verify no caller data or command audio/transcript is sent to Buddy's backend or model. On Android 13+ use supported on-device recognition. Keep speaker announcements separate from voice-control authorization. JS tests alone do not validate Telecom behavior.

### M28.4 caller management rules (physical device pending)

- Open Tools or Settings → Caller management rules. Confirm default spoken name/generic unidentified alert, no quiet hours or exceptions. Configure generic-only identified, no unidentified alert, quiet hours 22:00–08:00 and an exact test-contact priority rule. Preview a blank caller, exact label, neighboring label and quiet-hours boundary. Preview must never initiate a call or play audio.
- Apply rules; verify current caller playback is cancelled and voice announcements are OFF until explicitly re-enabled. Re-enable with the existing M28.2 consent. Try actual consenting test calls in foreground, with quiet hours covering device local time. Check exact labels, generic-only, suppression and priority overrides. Different contacts with the same label may match; unresolved/hidden numbers never match a named exception. Priority does not bypass Android DND/silent mode, screen lock, role/permission loss, native rate limit or a busy microphone.
- Verify all calls still ring as controlled by Android, and no auto-answer, reject, block, SMS, call logs or new permissions are added. Test malformed times, identical endpoints, duplicate names (update not duplicate), remove/reset drafts, navigating away before applying, sign-out/restart, and rule changes during a pending caller alert. Rules and caller data must not be uploaded, logged, persisted, or sent to the LLM. M28.3 InCallService remains disabled. JS tests/exports do not validate live Android screening or device TTS.

### M28.5 default Phone developer preview (NOT release-ready)

**Do not install this preview on your primary phone or use it for emergencies.** The normal release and default debug build continue to use the existing system Phone app. Only a debug variant built with explicit `-PbuddyDialerPreview=true` adds phone-role components. M32.5 normal builds declare CALL_PHONE and READ_PHONE_STATE solely for optional confirmed locked outgoing calls; notification and full-screen permissions also support separate alarm features. No call-log permission or backend dependency is added. Test on a spare device or emulator with no important calls; the debug APK shares Buddy's package ID, so do not replace your signed release or its data.

From a clean Windows mobile checkout with the configured Android SDK, run `npm ci`, `npx expo prebuild --platform android`, then from android run `.\gradlew.bat :buddy-telephony:testDebugUnitTest :buddy-telephony:compileReleaseKotlin :app:processDebugMainManifest :app:processReleaseMainManifest -PbuddyDialerPreview=true --console=plain`. Verify merged manifests with `python ..\..\scripts\check-dialer-merged-manifests.py app\build\intermediates`. Then `.\gradlew.bat :app:assembleDebug -PbuddyDialerPreview=true --console=plain`. Install only on the emulator/spare test device; the native preview can be opened via explicit ACTION_DIAL without Metro: `adb shell am start -a android.intent.action.DIAL -n com.mahapatraa.buddy/com.mahapatraa.buddy.telephony.BuddyDialerActivity`. Use the native screen's explicit permissions and role dialog; restore the original default Phone app in Settings after every test, before uninstalling or replacing the APK. Do not grant the role with adb or bypass the native consent checks.

- First verify normal release and default debug manifests have disabled InCallService and no preview activities or extra phone permissions. Debug preview manifest must enable only the protected Telecom service and exported ACTION_DIAL activity; internal in-call Activity and notification receiver are non-exported.
- Before choosing Buddy, deny notification access, high importance channel, full-screen permission or READ_PHONE_STATE; role selection must be refused. Confirm declining role does not change the default. Verify launcher/role status and restore previous default app with settings.
- On emulator, use simulated incoming calls (e.g. `adb emu gsm call 5551234`, `adb emu gsm cancel 5551234`) and consenting test numbers only. Test phone with app closed, locked, foreground, offline, process recreation, UI from notification, tap answer/decline, remote disconnect, active call end/mute/hold/resume, audio routing, DTMF and dual-SIM/account selection. Confirm outgoing intent only prefills, invalid number rejected, cancel confirmation does not dial, valid explicit action routes through Telecom. Never dial actual emergency services as a test.
- Unlock and tap “Speak answer or decline”. Test exact commands, conflicting hypotheses, microphone denial, unavailable offline model, timeout, focus/background/lock, call replacement, concurrent/held/video/conference and emergency callback fixtures. Only the sole eligible incoming audio call gets a single-use 15-second grant, with no automatic retry; manual voice requires an unlocked screen and fresh tap. M32.6 separately allows a 15-minute, process-local opt-in for one automatic wake-prefixed command on a visible locked ringing screen (developer preview only). Touch controls exist separately. Verify no raw transcript, number, audio or call data leaves the native UI or enters chat/logs. Check notification content stays generic.
- Validate Android 10+ touch; voice requires Android 12+ with on-device recognition. Test Android 16 on a spare Samsung device only after emulator tests. Video rendering, conferences/merge, RTT, call history, OEM/carrier-specific routing, notification loss after role assignment and emergency behavior are NOT validated/complete; restore the original dialer if anything fails. Release activation requires separate owner decision and complete device acceptance. The new GitHub native CI job is a compile/JVM/manifest check, not a device call test.

### M28.6 dialer reliability acceptance (separately opted-in test builds only)

Automated JVM/manifest checks are not live call tests. No daily-use phone role change, real emergency call, or production enablement is approved by this milestone. Use the M28.5 build/install instructions above on an isolated emulator first, then a spare Android 16 Samsung test device with a consenting second caller. Use wireless ADB on a trusted local network if USB is unavailable; do not expose debugging to the public network. Keep the original Phone app installed and record its identity before testing.

| Case | Pass condition | Result |
| --- | --- | --- |
| Incoming, screen unlocked / locked / off | Correct call-specific controls; generic lock-screen text; no duplicate ringtone; answer/reject result follows Telecom state. | Not run |
| Outgoing prefill + confirmation | No placement on prefill, cancel, replaced intent, backgrounding or repeated tap; one request after fresh approval. | Not run |
| Voice | Exact unambiguous commands only, with focused screen and either manual unlocked activation or M32.6 explicit 15-minute preview consent; timeout, role loss, call replacement, permission revocation and ambiguous recognition cannot dispatch. | Not run |
| Notification recovery | Remove/dismiss an ongoing alert when Android permits; it returns on a subsequent reconciliation, without another full-screen launch. Disable then re-enable notification access; warnings appear and eligible alerts recover when allowed. | Not run |
| Missed call | Let consenting caller ring out; Telecom MISSED creates one generic alert; declined, answered elsewhere and unknown outcomes do not. No caller identity or call history stored. | Not run |
| Process / service lifecycle | On emulator or spare device, background and recreate the call UI and exercise OS process recreation in a controlled test. Screen reattaches when Telecom reconnects, old actions do not affect new calls; check whether Telecom itself restores the call. Do not force-stop during important calls. | Not run |
| Audio on API 34+ | Route through available earpiece, speaker, wired and Bluetooth endpoints; unplug/disconnect during call; selected marker reflects Android callback, failure does not claim success. Verify mute/unmute with consenting caller. | Not run |
| Legacy audio on API 29–33 | Verify supported legacy routes and mute controls; no API-34 linkage crash. | Not run |
| Rapid DTMF and hold | With a safe test IVR or emulator, press successive digits, then hold/end. No previous timer stops a new tone; no tone survives teardown. | Not run |
| Call waiting/dual SIM | Choose account explicitly; call-specific answer, reject, end, hold/resume; voice remains disabled with more than one call. | Not run |
| Revocation and fallback | End test calls, restore original default Phone role through Android settings, then verify original app handles ordinary calls. Buddy must stop dispatching, release preview notifications, and not request role again automatically. | Not run |
| Emergency handling | Review Android Telecom routing and test only with regulator/carrier-approved simulator fixtures; never dial a real emergency number as a test. If not available, mark BLOCKED. | Not run |
| Release/default debug | No preview dialer activity, private call UI, action receiver, answering or call-log permissions; optional outgoing-call permissions are present; ordinary Buddy tools still work. | CI pending |

Record build commit, APK variant, Android version, OEM/model, carrier or emulator, API level, each case PASS/FAIL/BLOCKED, and sanitized observations; do not share phone numbers, transcripts, screenshots with identities or device tokens. On a failure, stop testing, restore the original default Phone app, and verify a normal consenting test call before uninstalling the preview. A failed or blocked emergency/OEM case means **no production dialer activation**. Notification recovery is best effort while Telecom binds the service; it cannot override OS-level permission denial, full-screen restrictions, OEM behavior, or force-stop. Missed notifications require an observed ringing call and explicit Telecom disconnect cause, not historical recovery.


### M32.6 isolated call/wake acceptance

- With the standard Phone app, arm public voice, locked calls and auto-rearm.
  Say the complete wake-prefixed command, confirm a consenting saved contact,
  verify no microphone capture during the call and resumed wake only after
  Telecom idle plus context reset; test Stop/expiry while paused and cancellation
  before Android reports any call. No automatic retry or new lease.
- In the separately opted-in test dialer only, enable hands-free incoming commands from
  the unlocked keypad for 15 minutes. Test screen-on/off, visible focused
  ringing UI, exact wake-prefixed answer/decline, unsupported recognizer,
  ambiguous alternatives, permission and role loss, call replacement and
  consent expiry. Verify one automatic attempt per eligible call, no listening
  during active calls, and touch fallback. Do not enable the preview in release.


### F10 caller identification and call voice reliability (physical device pending)

- On the intended Android model, verify the caller-ID role is offered, and that denial or an unavailable role leaves the existing caller-ID app and Phone app intact. Test contact permission denial, revocation, duplicate labels, and exact normalized contact lookup; never select a number automatically in the unlocked contact picker.
- Enable foreground alerts first; then separately opt into background/locked caller alerts with phone-state permission. With a consenting test caller, test foreground, locked, background, quiet hours, DND, silent mode, ringer stopped, a second call, permission/role loss and process restart. Without a compatible offline English TTS voice, a normal ringtone remains the fallback. Do not assume background announcements survive process termination. Check that disabled alerts cannot speak.
- In an explicitly opted-in debug or R4 release-candidate dialer build on a spare test phone, test incoming call voice authorization with routine Telecom detail/audio changes, recognizer startup delay and the one bounded retry. Verify stale callbacks, second calls, denied notifications, lost focus/role, expired grants and ambiguous speech cannot answer or decline. Test manual answering and rejection independently, and restore the original default Phone app after testing. Ordinary release builds retain the original Phone app.
- Confirm locked calling still requires the separately authorized hands-free call mode, a unique contact and the existing call confirmation/permission gates. Test wake-word rearming after a call as described in F9. Never use an emergency number for testing.
- Mobile regression tests and JVM policy tests cover logic only; the F10 native CI build and physical-device call tests must pass before release dialer enablement.

### F11 saved device preferences and connections

- Toggle Memory/Actions in Settings or chat Options; verify both screens agree, new chats use the same values, and restarting the signed-in app retains choices. Select English (India) and reopen the voice panel.
- Turn either switch off and restart. Sign out and sign in as the same or another user: the switches must start off. Switch backend origin and verify stored preferences are not restored. Test unavailable secure storage; enabling fails closed with a visible error.
- A persisted Actions preference permits proposals only. Confirm each action still needs its approval, pending retries retain their original request identity/flags, and continuous voice, hands-free, caller alerts and locked-screen leases do not inherit these preferences.
- Open Gmail/Calendar, return from the browser or Android background, and verify status refreshes without discarding an entered OAuth proof. Refresh after revoking access at Google; the app clears stale mailbox/event data and does not claim the stored connection guarantees live access. Disconnect even with OAuth config removed; local removal must succeed with a warning when Google revocation cannot be confirmed.

R4 candidate procedure and additional caller/contacts/voice consent test cases: see
[V1 device acceptance](../V1_DEVICE_ACCEPTANCE.md#r4--separately-gated-phone-candidate-not-ordinary-v1-release).
