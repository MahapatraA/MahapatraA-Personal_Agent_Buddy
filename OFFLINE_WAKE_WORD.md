# M32.1 — Offline wake recognition

Buddy can optionally package an independent offline English recognition model
for its explicitly armed Android foreground microphone service. This is a
constrained Vosk speech recognizer, not a hardware hotword detector. It does
not depend on Google or Samsung's speech service for wake detection. It checks
only complete "Hey Buddy" results with both words above a confidence threshold.
It never sends wake audio or recognition text to the backend. The model is
extracted into app-private, non-backed-up storage. Android may still stop the
service or microphone. Battery impact and accuracy must be measured on hardware.

## Add the model to a local Android build

1. Download **vosk-model-small-en-us-0.15** from the official
   [Vosk models page](https://alphacephei.com/vosk/models). The listed model is
   Apache-2.0 licensed. Keep its original license and attribution.
2. Extract it outside the repository, e.g. `D:\buddy-config\vosk-model-small-en-us-0.15`.
   The selected directory must contain `am`, `conf`, `graph` and `ivector`.
3. In the PowerShell window that runs Gradle, set:

   ```powershell
   $env:BUDDY_WAKE_MODEL_DIR = 'D:\buddy-config\vosk-model-small-en-us-0.15'
   cd D:\b\mobile\android
   .\gradlew.bat assembleRelease
   ```

Only model subdirectories and license/readme files are copied into generated
assets. Do not put credentials or other files inside the model directory.
No model download is performed by the build. A build without the environment
variable still supports Android's on-device recognizer where available. The
same native engine dependency is compiled in both builds.

## Device acceptance

With the model packaged, open Buddy → Tools → Hands-free assistant. Select
the power mode and duration, then explicitly arm it. The status should identify
the bundled offline model and transition to Listening. Test on battery and on
a charger with the screen on and locked; repeat in airplane mode. Speak the
exact phrase and unrelated speech, including similar phrases. Record misses,
false activations, battery and temperature. Tap Stop and verify the system mic
indicator disappears. Test unplugging in charging-only mode, signing out,
expiry, Android permission denial, and a build without the model.

If the offline recognizer fails during processing or stalls, F9 uses bounded
retries and tries Android's compatible offline recognizer when available.
A new capture cannot start until the cancelled Vosk worker actually releases
its recorder. Failure to verify release disarms the session. Manual voice and
text remain selectable; reopening Buddy may be necessary after a stuck native
engine. A wake-only session still shows the unlock-first invitation. For the
separately authorized public voice, automatic rearming and locked tools added
after M32.1, see LOCKED_VOICE.md. Continue using V1_DEVICE_ACCEPTANCE.md;
nothing here constitutes physical-device certification.
