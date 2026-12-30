package com.mahapatraa.buddy.telephony

import com.mahapatraa.buddy.assistant.CallMicInterlock
import android.os.SystemClock

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.telecom.Call
import android.telecom.CallAudioState
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Native in-call surface, reachable without starting JS or signing into Buddy. */
class BuddyCallActivity : Activity() {
  private lateinit var body: LinearLayout
  private var unsubscribe: (() -> Unit)? = null
  private var unsubscribeService: (() -> Unit)? = null
  private var service: BuddyInCallService? = null
  private var recognition: SpeechRecognizer? = null
  private var voiceToken: String? = null
  private var voiceAutomatic = false
  private var captureRetries = 0
  private var captureGeneration = 0
  private var startup: Runnable? = null
  private var retry: Runnable? = null
  private var statusMessage = ""
  private val main = Handler(Looper.getMainLooper())
  private val autoStart = Runnable {
    if (voiceToken == null && IncomingCallControl.automaticForeground(this) && service?.canBeginAutomatic() == true)
      startVoice(automatic = true)
  }
  private val expiry = Runnable {
    stopVoice(); statusMessage = "Voice command expired. Use touch controls."; render()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    if (!DIALER_UI_READY || Build.VERSION.SDK_INT < 29 || !IncomingCallControl.roleHeld(this)) { finish(); return }
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 24, 24, 32) }
    setContentView(ScrollView(this).apply { addView(body, ViewGroup.LayoutParams(-1, -2)) })
  }

  override fun onResume() {
    super.onResume()
    if (!::body.isInitialized) return
    if (!IncomingCallControl.roleHeld(this)) { finish(); return }
    unsubscribeService?.invoke()
    unsubscribeService = IncomingCallControl.observeService {
      stopVoice()
      statusMessage = "Phone service changed; previous voice command cancelled."
      attachService()
    }
    attachService()
  }

  private fun attachService() {
    unsubscribe?.invoke()
    service = IncomingCallControl.service
    unsubscribe = service?.subscribe {
      // Telecom publishes benign details/audio updates while a call is ringing.
      // Revoke only when that exact call or its authorization becomes ineligible.
      val token = voiceToken
      if (token != null && !IncomingCallControl.voiceValid(this, token, voiceAutomatic)) {
        stopVoice(); statusMessage = "Call or permission changed; voice command cancelled."
      }
      render()
    }
    render()
  }

  override fun onPause() {
    main.removeCallbacks(autoStart)
    stopVoice(); unsubscribe?.invoke(); unsubscribe = null
    unsubscribeService?.invoke(); unsubscribeService = null; service = null
    super.onPause()
  }

  override fun onDestroy() {
    main.removeCallbacks(autoStart)
    stopVoice(); unsubscribe?.invoke(); unsubscribe = null; service = null
    unsubscribeService?.invoke(); unsubscribeService = null
    super.onDestroy()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (!hasFocus) main.removeCallbacks(autoStart)
    if (!hasFocus && voiceToken != null) { stopVoice(); statusMessage = "Voice command cancelled." }
    if (hasFocus && ::body.isInitialized) render()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent); setIntent(intent)
    stopVoice()
    if (::body.isInitialized) render()
  }

  private fun label(text: String, size: Float = 18f) {
    body.addView(TextView(this).apply {
      this.text = text; textSize = size; setPadding(0, 12, 0, 12)
    })
  }
  private fun button(title: String, action: () -> Unit) {
    body.addView(Button(this).apply { text = title; setOnClickListener { if (hasWindowFocus()) action() } })
  }

  @Suppress("DEPRECATION")
  private fun render() {
    if (!::body.isInitialized || isFinishing || isDestroyed) return
    if (!IncomingCallControl.roleHeld(this)) { stopVoice(); finish(); return }
    body.removeAllViews()
    label("Buddy phone preview", 24f)
    if (!BuddyCallNotifications.ready(this)) {
      label("Incoming call alert access is limited. Restore your original Phone app once current calls end.")
      button("Default apps settings") {
        if (IncomingCallControl.foreground(this)) runCatching { startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) }
      }
    }
    if (service == null) {
      label("Waiting for Android phone service. Reopen from the phone keypad if needed.")
      button("Close") { finish() }
      return
    }
    val current = service?.items().orEmpty()
    if (current.isEmpty()) {
      label("No active phone call.")
      button("Close") { finish() }
      return
    }
    if (statusMessage.isNotBlank()) label(statusMessage)
    val locked = getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false
    for ((id, call) in current) {
      val state = when(call.state) {
        Call.STATE_RINGING -> "Incoming call"
        Call.STATE_ACTIVE -> "Active call"
        Call.STATE_HOLDING -> "On hold"
        Call.STATE_DIALING, Call.STATE_CONNECTING -> "Connecting"
        Call.STATE_SELECT_PHONE_ACCOUNT -> "Choose SIM or calling account"
        Call.STATE_DISCONNECTING, Call.STATE_DISCONNECTED -> "Ending call"
        else -> "Phone call"
      }
      label(state, 22f)
      // Keep lock-screen text generic; untrusted network CNAP labels are not spoken.
      if (!locked && call.details.handlePresentation == TelecomManager.PRESENTATION_ALLOWED) {
        // Use Telecom's actual contacts lookup (not network-provided CNAP).
        if (Build.VERSION.SDK_INT >= 30 && CallerAnnouncements.contactsGranted(this))
          call.details.contactDisplayName?.trim()?.takeIf(CallerAlertPolicy::validName)?.let { label(it) }
        call.details.handle?.takeIf { it.scheme == "tel" }?.schemeSpecificPart?.let(DialerPolicy::number)
          ?.let { label(it) }
      }
      when (call.state) {
        Call.STATE_RINGING -> {
          button("Answer audio") { touch(id, "answer") }
          button("Decline") { touch(id, "reject") }
          if (service?.eligible() === call && Build.VERSION.SDK_INT >= 31) {
            if (voiceToken != null) button("Cancel voice command") { stopVoice(); statusMessage = "Voice command cancelled."; render() }
            else if (!locked) button("Speak answer or decline") { startVoice() }
            else label("Use touch controls if voice is unavailable.")
            if (voiceToken == null && IncomingCallControl.automaticForeground(this) && service?.canBeginAutomatic() == true &&
              runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(this) }.getOrDefault(false)) {
              if (!main.hasCallbacks(autoStart))
                main.post(autoStart) // actual microphone release is checked before capture
              label("Hands-free incoming voice enabled. Wait for listening.")
            }
          } else label("Use touch controls for this call.")
        }
        Call.STATE_ACTIVE -> {
          button("End this call") { touch(id, "end") }
          if (call.details.can(Call.Details.CAPABILITY_HOLD)) button("Hold this call") { touch(id, "hold") }
          if (Build.VERSION.SDK_INT >= 34) {
            service?.endpointMuted?.let { muted ->
              button(if (muted) "Unmute microphone" else "Mute microphone") { service?.changeMute(!muted) }
            }
            service?.audioNotice?.let { label(it) }
            for (option in service?.audioOptions().orEmpty()) {
              button(option.title + if (option.selected) " (selected)" else "") {
                service?.changeEndpoint(id, option.key)
              }
            }
          } else {
            val audio = service?.callAudioState
            if (audio != null) {
              button(if (audio.isMuted) "Unmute microphone" else "Mute microphone") { service?.changeMute(!audio.isMuted) }
              for ((route, title) in listOf(CallAudioState.ROUTE_EARPIECE to "Earpiece",
                CallAudioState.ROUTE_SPEAKER to "Speaker", CallAudioState.ROUTE_BLUETOOTH to "Bluetooth",
                CallAudioState.ROUTE_WIRED_HEADSET to "Wired headset")) {
                if ((audio.supportedRouteMask and route) != 0) button(title + if (audio.route == route) " (selected)" else "") {
                  service?.changeRoute(route)
                }
              }
            }
          }
          // Do not send DTMF from a locked screen.
          if (!locked) for (digits in listOf("123", "456", "789", "*0#")) {
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            for (digit in digits) row.addView(Button(this).apply {
              text = digit.toString()
              setOnClickListener { if (IncomingCallControl.foreground(this@BuddyCallActivity)) service?.tone(id, digit) }
            }, LinearLayout.LayoutParams(0, -2, 1f))
            body.addView(row)
          }
        }
        Call.STATE_HOLDING -> {
          button("End held call") { touch(id, "end") }
          if (call.details.can(Call.Details.CAPABILITY_HOLD)) button("Resume this call") { touch(id, "resume") }
        }
        Call.STATE_DIALING, Call.STATE_CONNECTING -> button("Cancel outgoing call") { touch(id, "end") }
        Call.STATE_SELECT_PHONE_ACCOUNT -> {
          val accounts = (call.details.extras?.getParcelableArrayList<PhoneAccountHandle>(Call.AVAILABLE_PHONE_ACCOUNTS)
            ?: call.details.intentExtras?.getParcelableArrayList<PhoneAccountHandle>(Call.AVAILABLE_PHONE_ACCOUNTS)).orEmpty()
          val telecom = getSystemService(TelecomManager::class.java)
          if (!locked) accounts.forEachIndexed { index, account ->
            val title = runCatching { telecom?.getPhoneAccount(account)?.label?.toString() }.getOrNull() ?: "Calling account ${index + 1}"
            button(title) {
              if (IncomingCallControl.roleHeld(this) && service?.callFor(id) === call && call.state == Call.STATE_SELECT_PHONE_ACCOUNT &&
                IncomingCallControl.foreground(this)) runCatching { call.phoneAccountSelected(account, false) }
            }
          }
          button("Cancel outgoing call") { touch(id, "end") }
        }
      }
    }
    button("Return to phone keypad") {
      if (!locked) startActivity(Intent(this, BuddyDialerActivity::class.java))
      else { statusMessage = "Unlock to open the keypad."; render() }
    }
  }

  private fun touch(id: Int, action: String) {
    stopVoice()
    statusMessage = if (service?.manual(id, action) == true) "Request sent to Android." else "Action unavailable. Check call state."
    render()
  }

  private fun startVoice(automatic: Boolean = false) {
    main.removeCallbacks(autoStart)
    if (voiceToken != null || Build.VERSION.SDK_INT < 31 ||
      !(if (automatic) IncomingCallControl.automaticForeground(this) else IncomingCallControl.foreground(this))) return
    if (!BuddyCallNotifications.ready(this)) {
      statusMessage = "Call alerts unavailable. Use touch controls."; render(); return
    }
    if (!runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(this) }.getOrDefault(false)) {
      statusMessage = "On-device recognition unavailable. Use touch controls."; render(); return
    }
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      if (!automatic) requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 2860)
      statusMessage = "Grant microphone access, then tap again."; render(); return
    }
    val token = (if (automatic) IncomingCallControl.beginAutomatic(this) else IncomingCallControl.begin(this))?.get("token") as? String ?: return
    voiceToken = token
    voiceAutomatic = automatic
    captureRetries = 0
    // One original window, regardless of retries. Never retry a dispatched action.
    main.postDelayed(expiry, 12_000L)
    if (!CallMicInterlock.reserve(token)) {
      stopVoice(); statusMessage = "Microphone already reserved. Use touch controls."; render(); return
    }
    awaitMicrophone(token, automatic, SystemClock.elapsedRealtime() + 3500L)
  }

  private fun awaitMicrophone(token: String, automatic: Boolean, deadline: Long) {
    if (voiceToken != token) return
    if (!IncomingCallControl.voiceValid(this, token, automatic) || SystemClock.elapsedRealtime() >= deadline) {
      stopVoice(); statusMessage = "Microphone release unavailable. Use touch controls."; render(); return
    }
    if (CallMicInterlock.ready(token)) beginCapture(token, automatic)
    else main.postDelayed({ awaitMicrophone(token, automatic, deadline) }, 100L)
  }

  private fun activeCapture(token: String, generation: Int, automatic: Boolean): Boolean =
    voiceToken == token && captureGeneration == generation &&
      CallMicInterlock.ready(token) && IncomingCallControl.voiceValid(this, token, automatic)

  private fun failCapture(token: String, generation: Int, automatic: Boolean, retryable: Boolean) {
    if (voiceToken != token || captureGeneration != generation) return
    val canRetry = DialerPolicy.retryStartup(retryable, captureRetries, activeCapture(token, generation, automatic))
    releaseCapture()
    if (canRetry) {
      captureRetries++
      statusMessage = "Offline recognizer interrupted. Retrying once within this call's original window."
      val next = captureGeneration
      retry = Runnable {
        retry = null
        if (activeCapture(token, next, automatic)) beginCapture(token, automatic)
        else { stopVoice(); statusMessage = "Voice command cancelled. Use touch controls."; render() }
      }.also { main.postDelayed(it, 850L) }
    } else {
      stopVoice()
      statusMessage = "No voice action taken. Use touch controls."
    }
    render()
  }

  private fun beginCapture(token: String, automatic: Boolean) {
    if (!CallMicInterlock.ready(token) || !IncomingCallControl.voiceValid(this, token, automatic)) {
      stopVoice(); statusMessage = "Voice command no longer available."; render(); return
    }
    val generation = ++captureGeneration
    statusMessage = "Starting offline recognition…"
    try {
      val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(this)
      recognition = recognizer
      var ready = false
      fun readyForSpeech() {
        if (!activeCapture(token, generation, automatic)) return
        ready = true
        startup?.let { main.removeCallbacks(it) }; startup = null
        statusMessage = if (automatic) "Listening: Hey Buddy, answer call or Hey Buddy, reject call."
          else "Listening: Buddy, answer call or Buddy, reject call."
        render()
      }
      recognizer.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { readyForSpeech() }
        override fun onBeginningOfSpeech() { readyForSpeech() }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onError(error: Int) {
          val transient = !ready && error in setOf(SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_AUDIO,
            SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER_DISCONNECTED)
          failCapture(token, generation, automatic, transient)
        }
        override fun onResults(results: Bundle?) {
          if (voiceToken != token || captureGeneration != generation) return
          val hypotheses = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
          val commands = hypotheses.map { if (automatic) DialerPolicy.automaticCommand(it) else DialerPolicy.command(it) }
          val action = commands.firstOrNull()?.takeIf { candidate -> commands.all { it == candidate } }
          val valid = ready && activeCapture(token, generation, automatic)
          // Release the microphone and fence late callbacks before dispatch.
          releaseCapture()
          val outcome = if (!valid || action == null) "stale"
            else if (automatic) IncomingCallControl.performAutomatic(this@BuddyCallActivity, token, action)
            else IncomingCallControl.perform(this@BuddyCallActivity, token, action)
          stopVoice()
          statusMessage = when (outcome) {
            "requested" -> "Request sent to Android. Check call state."
            "unknown" -> "Outcome unknown. Do not retry automatically."
            else -> "No action taken. Use an exact command or touch controls."
          }
          render()
        }
      })
      startup = Runnable { failCapture(token, generation, automatic, retryable = true) }
        .also { main.postDelayed(it, 3500L) }
      recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, java.util.Locale.getDefault().takeIf { it.language == "en" }?.toLanguageTag() ?: "en-US")
        putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
      })
      render()
    } catch (_: Exception) { failCapture(token, generation, automatic, retryable = true) }
  }

  private fun releaseCapture() {
    captureGeneration++ // callbacks from cancel/destroy cannot dispatch
    startup?.let { main.removeCallbacks(it) }; startup = null
    retry?.let { main.removeCallbacks(it) }; retry = null
    val old = recognition; recognition = null
    runCatching { old?.cancel() }; runCatching { old?.destroy() }
  }

  private fun stopVoice() {
    val token = voiceToken
    voiceToken = null
    main.removeCallbacks(expiry)
    main.removeCallbacks(autoStart)
    releaseCapture()
    if (token != null) { CallMicInterlock.release(token); IncomingCallControl.cancel(token) }
  }
}
