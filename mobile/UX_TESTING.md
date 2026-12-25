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
