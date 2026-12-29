# M32.2–M32.6 — Optional locked-screen voice and authorized tools

## Try on an Android device

Update the backend and APK together. Use an HTTPS backend and configure the
existing AI provider normally. No new database migration or paid voice API
is required. Optional web search requires the existing Tavily configuration;
Calendar creation requires existing Calendar OAuth write configuration. Install an offline English
text-to-speech voice. The wake model described in OFFLINE_WAKE_WORD.md is
recommended; a compatible Android on-device speech recognizer is the fallback.

1. Sign in, open Tools → Hands-free assistant.
2. Choose charging-only or battery/charger operation. Enable **Locked public
   voice** and arm Hey Buddy while the app is unlocked. Accept the explicit
   consent prompt and grant microphone/notification permissions.
3. Wait until Listening, lock the screen, say "Hey Buddy, what is the Taj Mahal?"
   or say "Hey Buddy" alone and wait for the spoken greeting.
4. Ask "What is the Taj Mahal?" Follow with "Who built it?" The app listens
   again after speaking, without opening an activity or dismissing keyguard.
5. For automatic rearming, enable **Automatically rearm** before arming.
   Say "end voice chat" to return to wake-word listening after context is
   cleared. Say "stop listening" during a conversation or use the notification
   Stop button at any time to fully disarm.

Default public voice is a single opt-in, in-memory 15-minute session with
at most 12 accepted questions. With automatic rearming enabled, choose 15
or 30, 60, 120, 240 or 480 minutes on battery/charger, or 15, 60, 240 or 480 minutes charging-only. Eight-hour sessions are explicitly armed, never silently renewed, and can consume significant battery. Physical overnight validation is required.
A conversation ending normally, two missed utterances, or its 12-question
limit triggers a scoped server context reset, then local wake listening
resumes without opening the screen. A separate total server-question budget of
30, 60 or 120 is shared across conversations (twice the selected minutes,
capped at 120). Neither the deadline nor this budget is renewed on rearm. A maximum of 120
conversation resets also bounds silent activations.
Explicit stop, expiry, app foreground return, account change, unplugging
in charging-only mode or service failure disarms. Reset failure or exhausted
quota also disarms. The wake engine does not interpret stop phrases while
waiting for the wake word: use notification Stop or wake and say stop.
F9: ready but silent recognition windows are ordinary listening, not failures.
Transient startup/audio failures use bounded backoff and can use the Android
on-device fallback; the prior Vosk worker must actually release its microphone
before a new capture starts. Interrupted command capture invalidates pending
call/event/alarm confirmation. Repeated command capture failures or an ordinary request failure may return to wake listening only after a successful scoped reset, at most three consecutive abnormal recoveries in the original lease. A failed confirmed action is not retried. No retry may outlive the original session or consent.
No automatic restart after reboot, process death or removal from recents. Longer wake-only sessions and the existing unlock
invitation remain available. Device OS restrictions can interrupt microphone
recognition or playback; use manual voice/text if unavailable.

## Privacy and permissions

The foreground service is started while the unlocked app has permission.
Wake detection and command recognition use on-device audio processing; the
separately authorized final public question is sent over HTTPS to Buddy's
configured AI provider. Speech playback uses an installed offline voice.
Anyone nearby can activate the session, so do not speak private details.

The native service receives an opaque, short-lived bearer capability scoped
to the public voice endpoint, never an account access/refresh token. The
backend verifies the original account session before and after generation.
Only the last two question/answer pairs are retained in server process memory;
no saved chats, memory, or transcript logs are used by this route. General
question generation receives no account data or executable tools. Optional
Calendar event previews use only the connected Calendar metadata and explicit
utterance, and are not sent to the model. The capability has a time/turn/concurrency bound,
can be revoked, is replaced on a new manual arm, and expires on server restart.
The scoped reset endpoint clears context without issuing new credentials. Normal
account APIs do not accept it. Recognizable personal/action requests outside the selected scope receive
an unlock instruction locally and on the backend. The phrase filter is not
a guarantee against inadvertently speaking private information. The model
has no tool access, regardless of what a transcript requests.

## M32.4: optional locked tools

All tool switches are off unless explicitly selected while unlocked before arming.
Anyone within microphone range can activate public voice or speak the exact
confirmation; voice recognition is not speaker authentication. Only enable
Calendar in an environment where this risk is acceptable. To turn off a
scope, stop the session and arm again without it.

- **Locked web search**: the existing `WEB_SEARCH_ENABLED=true` and
  `TAVILY_API_KEY` configuration must be present on the backend. Ask
  "Search the web for India cricket" or "What is the latest news about ISRO?"
  Public search queries and retrieved excerpts go to configured providers;
  conversation history and Calendar contents do not. The spoken answer uses
  the same evidence-checked points as normal web search, or honestly reports
  that it could not produce a supported answer. It does not read raw URLs
  aloud or save results to chat. Up to 12 searches per armed lease.
- **Locked Calendar and alarms**: enable `CALENDAR_WRITE_ENABLED=true` and
  connect Calendar with event creation permission in Tools → Calendar.
  Enable exact alarms and audible Calendar alarm notifications there.
  Full-screen alarm access is optional; Android controls background delivery,
  sound, DND and whether a full-screen alarm appears. Use the intended Google
  account (the connected Calendar account, independent of Gmail).
- Say "Hey Buddy", wait for the greeting, then say "I have an interview
  tomorrow at ten am remind me before fifteen minutes". A preview includes
  the title, date, device timezone captured at arming, duration (30 minutes by
  default), reminder offset and exact alarm time. Say **confirm event** only
  if correct, or **cancel event**. A confirmation is valid for 90 seconds
  or until the lease ends, and is discarded by another utterance or rearm.
  Explicit ISO dates or month names with numeric day/year also work. Missing
  or ambiguous times are rejected; repeat the full request rather than
  letting an LLM guess. Example: "Schedule interview on 3 January 2027 at
  10 AM remind me 15 minutes before."
- The capability is bound to the initiating account and fresh session.
  The backend rechecks the exact Calendar connection, write permission and
  parent authorization before insertion. It creates only the reviewed event
  and Google popup reminder, with no invites, edits, deletes or event reads.
  At most three attempted creations per lease; ambiguous outcomes are never
  retried automatically. Stopping an in-flight Google request cannot undo a
  write the provider already accepted. Check Calendar before retrying.
- Once Google confirms creation, the same live native session schedules
  the generic local Buddy event alarm at the approved time. It stores no
  event title, only the existing alarm metadata. The native bridge's manual
  alarm API still requires an unlocked device. If local scheduling fails,
  Buddy reports that Calendar creation succeeded but the alarm was not set.
  Created alarms continue after the wake session ends. If you edit or remove
  the event in Google Calendar, update/cancel the local alarm in Buddy.
- Standalone alarm commands, Gmail, existing Calendar reads,
  other account data, memory and unrestricted tool execution remain
  unlock-first. No new credentials are issued during rearm.

## M32.5: optional locked outgoing calls

- While unlocked, open Hands-free assistant, turn on Locked public voice and
  **Locked phone calls**, then arm. Android requests Contacts, Phone (direct
  calling) and phone-state access only for this optional scope. Decline or
  turn this scope off to retain manual chat and other voice tools.
- Lock the device, say "Hey Buddy, call Maa" (or say the wake phrase
  and then "Call Maa") (the exact name saved in Contacts). Buddy asks for confirmation
  with the last four digits. Say **confirm call** within 60 seconds, or
  **cancel call**. Silence, any intervening command, expiry, account change,
  permission loss or stopping the wake session invalidates the preview.
- Only a single distinct eligible saved number is accepted. Multiple numbers,
  partial matches, raw spoken numbers, emergency numbers, short codes and
  special dialing syntax are rejected. The contact is resolved again at
  confirmation; a changed number or lost permission invalidates the request.
  Contact lookup, confirmation and dialing do not use the LLM, server, chat
  history or notifications. The existing HTTPS public-voice lease is required
  to arm; its server-side scopes do not include local phone calls.
- Android Telecom handles the confirmed outgoing request and retains control
  of the existing Phone app, SIM choice, lock screen, carrier and call UI.
  Buddy does not promise that a submitted call connected. The wake microphone
  capture stops after a call request and when an active/ringing call is
  detected with phone-state permission. If Automatically rearm is off,
  rearm manually; if it is on see M32.6. Failed requests disarm. No
  automatic callback, retry, or redial.
- This mode is not speaker authentication: anyone nearby can request and
  confirm a call. Carrier charges may apply; enable only in a trusted setting.
  Use the system Phone app for emergencies. Incoming answer/reject remains
  limited to the separately enabled debug preview or non-debuggable R4 dialer test candidate until
  it passes physical-device acceptance. Do not change the default Phone app
  just to use outgoing locked calls.

## M32.6: single-utterance wake and call-aware rearming

- Locked public voice now accepts one final utterance starting with the
  exact wake phrase ("Hey Buddy, call Maa", "Hey Buddy, what is the Taj Mahal?",
  "Hey Buddy, schedule interview tomorrow at 10 AM remind me 15 minutes before").
  Standalone wake still works. Basic wake-only mode remains exact-phrase-only.
  The full local recognizer in public voice mode discards non-prefixed speech;
  Vosk requires confident wake words and Android uses the final top hypothesis.
  No partial speech is used. Commands pass the same scope and confirmation gates.
- Enable both **Locked phone calls** and **Automatically rearm**. After a
  confirmed outgoing call request or detected incoming/ongoing call, the
  microphone and TTS stop and the visible foreground service keeps only the
  original lease. A genuine busy state must be observed, followed by two
  seconds of stable idle. If busy is not observed within 20 seconds after
  placement, phone state is unknown, or authority is lost, disarm. Reset
  server conversation context before resuming. No stored contact/confirmation,
  extra token, renewed deadline, or automatic redial. A failed reset disarms.
- Returning to Buddy, expiry, Stop, loss of permissions, process death,
  and unplugging in charging-only mode still disarm. Android may suspend
  or deny capture; manual arming remains the fallback. This does not create
  a new background microphone service after a call.
- **Incoming voice on isolated developer preview only:** select Buddy as
  the default Phone app using the existing test-device instructions.
  From its unlocked keypad enable hands-free incoming commands for 15 minutes
  and grant microphone and phone-state permissions. On the visible ringing
  call screen, wait for listening, then say "Hey Buddy, answer call" or
  "Hey Buddy, reject call". One bounded capture per eligible sole incoming
  audio call; conflicting/invalid hypotheses, focus loss, stale call grants,
  denial and expiry take no action. There is no capture after answer, no
  background call recording, no caller identity transfer and no automatic
  role selection. Anyone nearby can speak the command. Restore the original
  Phone app after an isolated test. Release still uses the existing Phone app.

## Acceptance tests (pending on physical device)

- Try single-utterance commands, bare wake, speech without the wake prefix,
  cancellation, and denied Calendar/phone scopes using both recognition engines.
- With auto-rearm enabled, verify actual outgoing and incoming calls, busy-to-idle
  transition, a second call during recovery, SIM chooser cancellation, unknown
  call state, lease expiry, charger loss, Stop, and reset network failure. Verify
  no assistant microphone capture while paused. Test automatic ringing voice
  only in a separately opted-in test candidate with a consenting caller (including ambiguous commands).
- With a consenting test contact and Android Phone app unchanged, verify
  permission denial, wake while locked, exact name, confirmation, cancellation,
  expiry, changed contacts, multiple numbers, no match, and a successful
  outgoing call request. Do not make emergency or premium-number test calls.
- Verify no contact or call confirmation reaches backend logs or requests,
  and that a ringing/active call stops the wake microphone when phone-state
  permission is granted. Confirm ordinary chat still works with all call
  permissions denied and call scope off.


- Verify greeting, two follow-up turns, and no self-trigger from TTS on locked
  screen and with screen on. Repeat with offline wake model and Android
  fallback where available.
- Stop by voice, use the notification Stop, unlock/open Buddy, unplug and
  revoke permissions in separate sessions. Verify microphone stops and late
  provider answers are neither spoken nor used.
- With locked tools off, ask to call a contact, read an email and schedule
  an interview. Verify unlock prompt and no actual call, Gmail read, or event
  creation.
- Disable network mid-question. Verify bounded failure and manual fallback.
  Deny notification/mic or remove offline TTS voice. Verify no background
  session without the applicable permissions and clear error/status.
- Check expiry, server restart, logout and account switching. Verify old
  public capability cannot answer further questions or reach account APIs.

- Leave Hey Buddy armed and silent for several minutes, then wake it. Verify
  normal silence does not disarm the ready recognizer. Test unavailable/busy
  recognizer and stop during retry. Confirm no overlapping microphone capture
  or reactivation after Stop. Revoke microphone/notification permission in a
  quiet listening window; verify the session ends.
- Enable automatic rearm. End two conversations while locked, confirm wake
  listening resumes each time and the remaining duration continues to decrease.
  Ask a new question referring to the prior conversation; verify fresh context.
- During a reset or farewell, stop via notification or unplug in charging-only
  mode. Verify no late callback resumes listening. Disable network before reset
  and verify safe disarm. Test expiry and quota exhaustion across rearm.

- Enable only web (and separately only Calendar), lock the device and verify
  the other scope is denied. Ask a public current question; no results or
  invalid evidence must not become invented facts.
- With Calendar enabled, schedule a future interview, check the spoken
  preview and exact alarm time. Cancel once, then confirm a new request.
  Verify actual primary Calendar event, Google reminder and local Buddy
  alarm entry; wait for the alarm while locked. Repeat on battery and charger.
- Try confirmation without preview, after an unrelated question, after expiry,
  after rearm, and after disconnecting/reconnecting Calendar. Verify no write.
- Revoke exact alarm permission before confirmation; no event should be sent.
  Revoke after confirmed creation; verify the partial success is reported.
  Stop during provider request; never schedule an alarm from a late reply.

## R3 — Locked standalone alarms (independent of Calendar)

Enable **Locked standalone alarms** while unlocked in Hands-free assistant.
Grant audible exact-alarm notifications. Calendar write access, Firebase and
its scheduler are not needed. In the authorized locked voice session, say
“Hey Buddy, remind me to study in 20 minutes” or “Set an alarm tomorrow at
10 AM”. Buddy collects missing time details and speaks the exact local-date
preview; say **confirm alarm** or **cancel alarm**. A plain yes is not approval.
The preview expires after 90 seconds (or sooner when the lease ends), and
another utterance or recognition failure invalidates it. Up to three confirmed
alarms per lease, within 30 days and available device capacity. The scoped
backend performs deterministic time validation, not an AI or Calendar call;
the native service registers the exact local alarm only after confirmation.
Network is needed for the authorized request; once registered, the alarm rings
without backend or network access where Android permits. Generic lock-screen
alerts omit the alarm title. Check actual ringing, snooze, permission denial
and disarm on a physical phone before claiming release readiness.

R4 adds local multi-number selection with explicit numbered choice followed by
confirmation, all bound to the original lookup and deadline; ambiguous last-four
digits or changed contacts require unlocked selection. See V1_DEVICE_ACCEPTANCE.md
for the separate dialer test build, longer bounded incoming voice consent, and
physical verification. Ordinary release still uses the original Phone app.
