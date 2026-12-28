# M32.2–M32.3 — Optional locked-screen public voice conversation

## Try on an Android device

Update the backend and APK together. Use an HTTPS backend and configure the
existing AI provider normally. No new provider key, database migration, or
paid voice API is required for this feature. Install an offline English
text-to-speech voice. The wake model described in OFFLINE_WAKE_WORD.md is
recommended; a compatible Android on-device speech recognizer is the fallback.

1. Sign in, open Tools → Hands-free assistant.
2. Choose charging-only or battery/charger operation. Enable **Locked public
   voice** and arm Hey Buddy while the app is unlocked. Accept the explicit
   consent prompt and grant microphone/notification permissions.
3. Wait until Listening, lock the screen, say "Hey Buddy" alone, then wait
   for the spoken greeting.
4. Ask "What is the Taj Mahal?" Follow with "Who built it?" The app listens
   again after speaking, without opening an activity or dismissing keyguard.
5. For automatic rearming, enable **Automatically rearm** before arming.
   Say "end voice chat" to return to wake-word listening after context is
   cleared. Say "stop listening" during a conversation or use the notification
   Stop button at any time to fully disarm.

Default public voice is a single opt-in, in-memory 15-minute session with
at most 12 accepted questions. With automatic rearming enabled, choose 15
or 30 minutes on battery/charger, or 15, 60 or 240 minutes charging-only.
A conversation ending normally, two missed utterances, or its 12-question
limit triggers a scoped server context reset, then local wake listening
resumes without opening the screen. A separate total AI-request budget of
30, 60 or 120 is shared across conversations (twice the selected minutes,
capped at 120). Neither the deadline nor this budget is renewed on rearm. A maximum of 120
conversation resets also bounds silent activations.
Explicit stop, expiry, app foreground return, account change, unplugging
in charging-only mode or service failure disarms. Reset failure or exhausted
quota also disarms. The wake engine does not interpret stop phrases while
waiting for the wake word: use notification Stop or wake and say stop.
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
no saved chats, memory, logs of transcripts, account data or tool invocation
are used by this route. The capability has a time/turn/concurrency bound,
can be revoked, is replaced on a new manual arm, and expires on server restart.
The scoped reset endpoint clears context without issuing new credentials. Normal
account APIs do not accept it. Recognizable personal/action requests receive
an unlock instruction locally and on the backend. The phrase filter is not
a guarantee against inadvertently speaking private information. The model
has no tool access, regardless of what a transcript requests.

Public voice currently answers general knowledge using the configured model.
It cannot fetch current web information, read Gmail, call contacts, create
Calendar events or schedule alarms while locked. Those integrations belong
to subsequent milestones with their own authorization controls.

## Acceptance tests (pending on physical device)

- Verify greeting, two follow-up turns, and no self-trigger from TTS on locked
  screen and with screen on. Repeat with offline wake model and Android
  fallback where available.
- Stop by voice, use the notification Stop, unlock/open Buddy, unplug and
  revoke permissions in separate sessions. Verify microphone stops and late
  provider answers are neither spoken nor used.
- Ask to call a contact, read an email and schedule an interview. Verify
  unlock prompt and no actual call, Gmail read, or event creation.
- Disable network mid-question. Verify bounded failure and manual fallback.
  Deny notification/mic or remove offline TTS voice. Verify no background
  session without the applicable permissions and clear error/status.
- Check expiry, server restart, logout and account switching. Verify old
  public capability cannot answer further questions or reach account APIs.

- Enable automatic rearm. End two conversations while locked, confirm wake
  listening resumes each time and the remaining duration continues to decrease.
  Ask a new question referring to the prior conversation; verify fresh context.
- During a reset or farewell, stop via notification or unplug in charging-only
  mode. Verify no late callback resumes listening. Disable network before reset
  and verify safe disarm. Test expiry and quota exhaustion across rearm.
