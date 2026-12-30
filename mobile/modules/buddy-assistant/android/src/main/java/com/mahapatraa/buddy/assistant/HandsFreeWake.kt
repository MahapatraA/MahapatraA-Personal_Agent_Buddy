package com.mahapatraa.buddy.assistant

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.widget.TextView
import java.util.UUID

/** Main-thread, process-local, explicitly armed lease. No transcript or audio storage. */
internal object HandsFreeWake {
  const val CHANNEL = "buddy_wake_listening"
  const val DETECTED_CHANNEL = "buddy_wake_detected"
  const val LISTENING_ID = 4191
  const val DETECTED_ID = 4192
  const val TOKEN = "buddyWakeToken"
  data class Session(val token: String, val owner: String, val until: Long, val chargingOnly: Boolean, val language: String, val autoVoice: Boolean, val maxAttempts: Int, val publicVoice: PublicVoiceGrant? = null, val autoRearm: Boolean = false, val roleBound: Boolean = false)
  var session: Session? = null
    private set
  private var serviceToken: String? = null
  val microphoneBusy: Boolean get() = session != null || serviceToken != null || OfflineWakeEngine.busy || CallMicInterlock.held
  fun serviceStarted(token: String) { serviceToken = token }
  fun serviceDestroyed(token: String) { if (serviceToken == token) serviceToken = null }
  // System assistant invocation never starts a new microphone foreground service.
  fun invokeSystemAssistant(context: Context): Boolean {
    val active = session ?: return false
    if (!HandsFreeWakePolicy.mayInvokeSystemAssistant(voiceInteractionSelected(context), serviceToken == active.token,
      active.publicVoice != null, SystemClock.elapsedRealtime(), active.until)) return false
    return runCatching {
      context.startService(Intent(context, BuddyHandsFreeWakeService::class.java)
        .setAction("system-assist").putExtra(TOKEN, active.token)) != null
    }.getOrDefault(false)
  }
  fun roleEnded(context: Context) {
    if (session?.roleBound == true || continuation?.roleBound == true || invitation?.roleBound == true)
      stop(context, "Android assistant selection changed.")
  }
  fun micMuted(context: Context): Boolean =
    context.getSystemService(AudioManager::class.java)?.isMicrophoneMute == true
  fun batteryPercent(context: Context): Int? =
    context.getSystemService(BatteryManager::class.java)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 }
  fun powerAllowed(context: Context): Boolean =
    HandsFreeWakePolicy.powerAllowed(isPlugged(context), batteryPercent(context))
  private var invitation: Session? = null
  private var continuation: Session? = null
  private var invitationUntil = 0L
  private var invitationToken: String? = null
  private var phase = "idle"
  private var reason = ""
  private var engineName = ""
  private val handler = Handler(Looper.getMainLooper())

  fun channels(context: Context): NotificationManager {
    val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
    manager.createNotificationChannel(NotificationChannel(CHANNEL, "Hands-free listening", NotificationManager.IMPORTANCE_LOW))
    manager.createNotificationChannel(NotificationChannel(DETECTED_CHANNEL, "Hey Buddy detected", NotificationManager.IMPORTANCE_HIGH).apply {
      enableVibration(true)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    })
    return manager
  }
  fun platformSupported(context: Context): Boolean = Build.VERSION.SDK_INT >= 31 &&
    runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)
  fun supported(context: Context): Boolean = Build.VERSION.SDK_INT >= 31 &&
    (OfflineWakeEngine.available(context) || platformSupported(context))
  fun engine(token: String, name: String) {
    if (session?.token == token) engineName = name
  }
  fun microphone(context: Context) = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
  fun notifications(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 26) return false
    val manager = context.getSystemService(NotificationManager::class.java) ?: return false
    if (manager.getNotificationChannel(CHANNEL) == null || manager.getNotificationChannel(DETECTED_CHANNEL) == null)
      channels(context)
    return manager.areNotificationsEnabled() &&
      manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE &&
      manager.getNotificationChannel(DETECTED_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
  }
  fun status(context: Context, owner: String): Map<String, Any> {
    val own = session?.takeIf { it.owner == owner }
    val power = context.getSystemService(PowerManager::class.java)
    return mapOf("extended" to true, "publicVoiceSupported" to supported(context), "persistentVoiceSupported" to supported(context), "lockedToolsSupported" to supported(context), "lockedRemindersSupported" to supported(context), "lockedCallsSupported" to (supported(context) && LockedCall.supported(context)), "autoRearm" to (own?.autoRearm ?: false), "manufacturer" to Build.MANUFACTURER.orEmpty().take(60),
      "batterySaver" to (power?.isPowerSaveMode == true),
      "batteryPercent" to (batteryPercent(context) ?: -1), "microphoneMuted" to micMuted(context),
      "batteryUnrestricted" to (power?.isIgnoringBatteryOptimizations(context.packageName) == true),
      "engine" to (if (own != null) engineName else if (OfflineWakeEngine.available(context)) "offline-model" else if (platformSupported(context)) "android" else ""),
      "supported" to supported(context), "microphone" to microphone(context), "notifications" to notifications(context),
      "phase" to (if (session != null && own == null) "idle" else phase),
      "reason" to (if (session != null && own == null) "" else reason),
      "remainingSeconds" to ((own?.until?.minus(SystemClock.elapsedRealtime()) ?: 0L).coerceAtLeast(0L) / 1000L).toInt(),
      "chargingOnly" to (own?.chargingOnly ?: false), "releasing" to (session == null && microphoneBusy))
  }
  fun arm(activity: Activity, owner: String, chargingOnly: Boolean, language: String, minutes: Int = 15, autoVoice: Boolean = false, publicVoice: PublicVoiceGrant? = null, autoRearm: Boolean = false): Boolean {
    if ((autoRearm && publicVoice == null) || (publicVoice != null && ((!autoRearm && minutes != PublicVoicePolicy.MINUTES) || autoVoice || !PublicVoicePolicy.validGrant(publicVoice.origin, publicVoice.token)))) return false
    val duration = HandsFreeWakePolicy.durationMs(minutes, chargingOnly) ?: return false
    val current = Session(UUID.randomUUID().toString(), owner, SystemClock.elapsedRealtime() + duration, chargingOnly, language, autoVoice, HandsFreeWakePolicy.attemptBudget(duration), publicVoice, autoRearm, voiceInteractionSelected(activity))
    continuation = null
    val started = startAuthorized(activity, current)
    if (!started) publicVoice?.revokeAsync()
    return started
  }
  // The accepted wake authorizes one explicit voice-requested rearm, with
  // the same owner, power mode and original monotonic deadline.
  fun resume(activity: Activity, owner: String): Boolean {
    val prior = continuation ?: return false
    continuation = null
    val remaining = prior.until - SystemClock.elapsedRealtime()
    if (prior.owner != owner || remaining < 1000L) return false
    return startAuthorized(activity, prior.copy(token = UUID.randomUUID().toString(),
      maxAttempts = HandsFreeWakePolicy.attemptBudget(remaining)))
  }
  private fun startAuthorized(activity: Activity, current: Session): Boolean {
    if (current.owner.isBlank() || current.owner.length > 128 || current.language !in setOf("en-IN", "en-US", "en-GB") ||
      current.until <= SystemClock.elapsedRealtime() ||
      !unlocked(activity) || !activity.hasWindowFocus() || activity.isFinishing || activity.isDestroyed ||
      !supported(activity) || LockedCall.inCall(activity) || !microphone(activity) || micMuted(activity) || !powerAllowed(activity) || !notifications(activity) ||
      !HandsFreeWakePolicy.roleAuthorized(current.roleBound, voiceInteractionSelected(activity)) ||
      (current.chargingOnly && !isPlugged(activity)) || microphoneBusy) return false
    clearInvitation(activity)
    PrivateVoiceEntry.clear(activity)
    session = current
    phase = "starting"; reason = ""; engineName = ""
    try {
      activity.startForegroundService(Intent(activity, BuddyHandsFreeWakeService::class.java).putExtra(TOKEN, current.token))
    } catch (_: Exception) {
      session = null; phase = "stopped"; reason = "Android could not start microphone listening."
      return false
    }
    handler.postDelayed({
      if (session?.token == current.token && phase == "starting") stop(activity.applicationContext, "Microphone service did not start.")
    }, 15_000L)
    return true
  }
  fun update(token: String, next: String) {
    if (session?.token == token) { phase = next; reason = "" }
  }
  fun stop(context: Context, message: String, clearWake: Boolean = true) {
    val current = session
    var confirmed = true
    if (current != null) {
      // Invalidate the token before any platform or network callback. All
      // listeners and private-turn checks now fail closed even if stop throws.
      continuation = null
      session = null; phase = "stopped"; reason = message
      confirmed = HandsFreeWakePolicy.cleanupRevokedWake(
        { current.publicVoice?.revokeAsync(); Unit },
        { context.stopService(Intent(context, BuddyHandsFreeWakeService::class.java)); Unit })
    }
    if (clearWake) {
      continuation = null
      val cleared = HandsFreeWakePolicy.cleanupRevokedWake(
        { PrivateVoiceKeys.clear() }, { clearInvitation(context) }, { PrivateVoiceEntry.clear(context) })
      confirmed = confirmed && cleared
    }
    if (!confirmed) reason = "$message Android cleanup not confirmed."
  }
  fun ended(context: Context, token: String, message: String) {
    if (session?.token == token) {
      clearInvitation(context)
      session?.publicVoice?.revokeAsync()
      session = null; phase = "stopped"; reason = message
    }
  }
  fun reconcile(context: Context, owner: String?) {
    if (owner == null) PrivateVoiceKeys.clear()
    AssistantEntry.reconcile(owner)
    PrivateVoiceEntry.reconcile(context, owner)
    if (continuation?.owner != owner) continuation = null
    if (session?.let { it.owner != owner } == true || invitation?.let { it.owner != owner } == true) stop(context, "Account changed.")
  }
  fun detected(context: Context, current: Session): Boolean {
    if (session?.token != current.token) return false
    phase = "detected"; reason = "Hey Buddy heard. Tap the notification to continue."
    invitation = current
    invitationUntil = minOf(current.until, SystemClock.elapsedRealtime() + HandsFreeWakePolicy.ENTRY_MS)
    // Every detection has its own one-use token, even within the same session.
    val entryToken = UUID.randomUUID().toString()
    invitationToken = entryToken
    val intent = Intent(context, BuddyWakeEntryActivity::class.java)
      .setData(Uri.parse("buddy-wake://entry/" + entryToken)).putExtra(TOKEN, entryToken)
    val pending = PendingIntent.getActivity(context, 4192, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
    try {
      channels(context).notify(DETECTED_ID, Notification.Builder(context, DETECTED_CHANNEL)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Hey Buddy detected")
        .setContentText(if (current.autoVoice) "Tap and unlock to begin voice conversation." else "Tap and unlock to open Buddy.")
        .setAutoCancel(true)
        .setTimeoutAfter((invitationUntil - SystemClock.elapsedRealtime()).coerceAtLeast(1L)).setVisibility(Notification.VISIBILITY_PRIVATE)
        .setContentIntent(pending).build())
    } catch (_: Exception) { clearInvitation(context); return false }
    val app = context.applicationContext
    handler.postDelayed({ if (invitationToken == entryToken) clearInvitation(app) }, (invitationUntil - SystemClock.elapsedRealtime()).coerceAtLeast(1L))
    return true
  }
  fun validInvitation(token: String?) = token != null && invitationToken == token && invitation != null && SystemClock.elapsedRealtime() < invitationUntil
  fun consumeInvitation(context: Context, token: String?): Session? {
    if (!unlocked(context) || !validInvitation(token)) return null
    val accepted = invitation ?: return null
    clearInvitation(context)
    stop(context, "Wake invitation accepted.", clearWake = false)
    continuation = accepted.takeIf { it.autoVoice }
    return accepted
  }
  private fun clearInvitation(context: Context) {
    invitation = null; invitationUntil = 0L; invitationToken = null
    context.getSystemService(NotificationManager::class.java)?.cancel(DETECTED_ID)
    if (phase == "detected") { phase = if (session != null) "waiting" else "stopped"; reason = "Wake invitation ended." }
  }
}

/** Android 12+ on-device recognition only. Explicit foreground start; never sticky or boot-triggered. */
class BuddyHandsFreeWakeService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private var current: HandsFreeWake.Session? = null
  private var recognizer: SpeechRecognizer? = null
  private var offline: OfflineWakeEngine? = null
  private var publicConversation: PublicVoiceSession? = null
  private var tryOfflineModel = false
  private var generation = 0
  private var attempts = 0
  private var failures = 0
  private var voiceRecoveries = 0
  private var wakeLock: PowerManager.WakeLock? = null
  private var registered = false
  private var finishing = false
  private var callPause: CallPausePolicy? = null
  private var resettingCall = false
  private val power = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (current?.chargingOnly == true && !isPlugged(this@BuddyHandsFreeWakeService)) end("Charger disconnected.")
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val token = intent?.getStringExtra(HandsFreeWake.TOKEN)
    if (intent?.action == "stop") {
      if (current?.token == token && token != null) end("Stopped by you.")
      else if (current == null) stopSelf()
      return START_NOT_STICKY
    }
    val session = HandsFreeWake.session
    if (session == null || session.token != token || Build.VERSION.SDK_INT < 31) {
      stopSelf(); return START_NOT_STICKY
    }
    if (current != null) {
      if (intent?.action == "system-assist" && current?.token == token &&
        current?.publicVoice != null && voiceInteractionSelected(this) &&
        HandsFreeWakePolicy.scheduledAttempt(generation, generation, finishing, callPause != null, publicConversation != null) && allowed())
        handleDetection(session, "")
      return START_NOT_STICKY
    }
    // A stale system invocation must never create a new listening service.
    if (intent?.action == "system-assist") { stopSelf(); return START_NOT_STICKY }
    current = session
    tryOfflineModel = OfflineWakeEngine.available(this)
    HandsFreeWake.serviceStarted(session.token)
    CallMicInterlock.attach(session.token, { pauseForCall(LockedCall.state(this) == true) },
      { (finishing || callPause != null) && offline == null && recognizer == null && publicConversation == null })
    try {
      HandsFreeWake.channels(this)
      startForeground(HandsFreeWake.LISTENING_ID, foregroundNotification(session, false),
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      if (!leaseAllowed() || LockedCall.inCall(this) || CallMicInterlock.held) { end("Listening permission or device capability unavailable."); return START_NOT_STICKY }
      wakeLock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Buddy:WakeSession")
      wakeLock?.acquire((session.until - SystemClock.elapsedRealtime()).coerceAtLeast(1L))
      val filter = IntentFilter(Intent.ACTION_POWER_DISCONNECTED)
      if (Build.VERSION.SDK_INT >= 33) registerReceiver(power, filter, Context.RECEIVER_NOT_EXPORTED)
      else {
        @Suppress("DEPRECATION")
        registerReceiver(power, filter)
      }
      registered = true
      handler.postDelayed({ end("Wake-word session expired.") }, (session.until - SystemClock.elapsedRealtime()).coerceAtLeast(1L))
      monitorCall()
      attempt()
    } catch (_: Exception) { end("Android could not start on-device listening.") }
    return START_NOT_STICKY
  }
  private fun foregroundNotification(session: HandsFreeWake.Session, paused: Boolean): Notification {
    val stop = Intent(this, BuddyHandsFreeWakeService::class.java).setAction("stop").putExtra(HandsFreeWake.TOKEN, session.token)
      .setData(Uri.parse("buddy-wake://stop/" + session.token))
    val pending = PendingIntent.getService(this, 4191, stop, PendingIntent.FLAG_IMMUTABLE)
    return Notification.Builder(this, HandsFreeWake.CHANNEL)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Hey Buddy armed")
      .setContentText(if (callPause != null) "Microphone off during phone call. Tap Stop to disarm." else if (paused) "Listening paused while wake alert is open." else if (publicConversation != null) "Public voice session active. Tap Stop to end." else "On-device wake session active. Tap Stop to disarm.")
      .setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE)
      .addAction(Notification.Action.Builder(null, "Stop", pending).build()).build()
  }
  private fun showListeningState(session: HandsFreeWake.Session, paused: Boolean) {
    runCatching { HandsFreeWake.channels(this).notify(HandsFreeWake.LISTENING_ID, foregroundNotification(session, paused)) }
  }
  private fun leaseAllowed(): Boolean {
    val active = current ?: return false
    return runCatching {
      !finishing && HandsFreeWake.session?.token == active.token &&
        HandsFreeWakePolicy.leaseValid(SystemClock.elapsedRealtime(), active.until, failures, active.chargingOnly, !active.chargingOnly || isPlugged(this)) &&
        (active.publicVoice?.let { !PublicVoicePolicy.hasScope(it.scopes, PublicVoicePolicy.CALL) || LockedCall.authorized(this) } ?: true) &&
        (active.publicVoice?.let { !PublicVoicePolicy.callRecovery(it.scopes,active.autoRearm) || LockedCall.monitorReady(this) } ?: true) &&
        HandsFreeWake.microphone(this) && !HandsFreeWake.micMuted(this) && HandsFreeWake.powerAllowed(this) &&
        HandsFreeWakePolicy.roleAuthorized(active.roleBound, voiceInteractionSelected(this)) && HandsFreeWake.notifications(this)
    }.getOrDefault(false)
  }
  private fun allowed(): Boolean {
    if (callPause != null || !leaseAllowed()) return false
    if (LockedCall.inCall(this) || CallMicInterlock.held) {
      pauseForCall(LockedCall.state(this) == true)
      return false
    }
    return true
  }
  private fun canPause(active: HandsFreeWake.Session) = active.publicVoice?.let { PublicVoicePolicy.callRecovery(it.scopes,active.autoRearm) } == true
  private fun pauseForCall(observedBusy: Boolean) {
    val active = current ?: return
    if (!canPause(active) || !leaseAllowed()) { end("Phone call active. Wake listening stopped."); return }
    if (callPause != null) return
    callPause = CallPausePolicy(SystemClock.elapsedRealtime(), observedBusy)
    releaseRecognizer()
    publicConversation?.close(revoke = false); publicConversation = null
    HandsFreeWake.update(active.token, "voice-call-paused")
    showListeningState(active, true)
  }
  private fun monitorCall() {
    if (finishing) return
    val active = current ?: return
    if (!leaseAllowed()) {
      val reason = when {
        HandsFreeWake.micMuted(this) -> "Microphone muted. Arm again after enabling it."
        !HandsFreeWake.powerAllowed(this) -> "Battery low. Connect power and arm again."
        active.roleBound && !voiceInteractionSelected(this) -> "Android assistant selection changed."
        else -> "Wake authorization, permission, or session expired."
      }
      end(reason); return
    }
    val pause = callPause
    if (pause == null) {
      if (LockedCall.inCall(this) || CallMicInterlock.held) pauseForCall(LockedCall.state(this) == true)
      else if (offline?.stalled(SystemClock.elapsedRealtime()) == true) offlineFailure()
    } else {
      when (pause.update(SystemClock.elapsedRealtime(), LockedCall.state(this), leaseAllowed())) {
        CallPausePolicy.Result.STOP -> { end("Call ended without a verifiable rearm window, or authorization expired."); return }
        CallPausePolicy.Result.WAIT -> {}
        CallPausePolicy.Result.RESUME -> if (!resettingCall && !CallMicInterlock.held && !OfflineWakeEngine.busy) {
          resettingCall = true
          val grant = active.publicVoice ?: run { end("Voice session unavailable."); return }
          HandsFreeWake.update(active.token, "voice-resetting")
          Thread({
            val reset = runCatching { grant.resetAfterCall() }.getOrDefault(false)
            handler.post {
              if (finishing || callPause !== pause) return@post
              resettingCall = false
              if (!reset || !leaseAllowed()) { end("Could not rearm after call. Arm again manually."); return@post }
              when (pause.update(SystemClock.elapsedRealtime(), LockedCall.state(this), leaseAllowed())) {
                CallPausePolicy.Result.RESUME -> {
                  if (CallMicInterlock.held || OfflineWakeEngine.busy) {
                    HandsFreeWake.update(active.token, "voice-call-paused")
                    return@post
                  }
                  callPause = null
                  HandsFreeWake.update(active.token, "waiting")
                  showListeningState(active, false)
                  scheduleAttempt(750L)
                }
                CallPausePolicy.Result.STOP -> end("Call state or authorization unavailable.")
                CallPausePolicy.Result.WAIT -> HandsFreeWake.update(active.token, "voice-call-paused")
              }
            }
          }, "BuddyWakeCallReset").start()
        }
      }
    }
    handler.postDelayed({ monitorCall() }, 500L)
  }
  private fun releaseRecognizer() {
    generation++
    offline?.cancel(); offline = null
    val old = recognizer; recognizer = null
    runCatching { old?.cancel() }; runCatching { old?.destroy() }
  }
  private fun scheduleAttempt(delay: Long) {
    val expected = generation
    handler.postDelayed({
      if (HandsFreeWakePolicy.scheduledAttempt(expected, generation, finishing, callPause != null, publicConversation != null))
        attempt()
    }, delay)
  }
  private fun awaitWorkerRelease(deadline: Long, expected: Int) {
    if (!HandsFreeWakePolicy.scheduledAttempt(expected, generation, finishing, callPause != null, publicConversation != null)) return
    if (!allowed()) { if (callPause == null) end("Wake session ended."); return }
    if (!OfflineWakeEngine.busy) { attempt(); return }
    if (SystemClock.elapsedRealtime() >= deadline) { end("Microphone release not confirmed. Close and reopen Buddy."); return }
    current?.let { HandsFreeWake.update(it.token, "waiting") }
    handler.postDelayed({ awaitWorkerRelease(deadline, expected) }, 200L)
  }
  private fun offlineFailure() {
    // Prefer the independent model; fall back only to an on-device engine,
    // never network dictation. If no fallback exists retry the same model
    // within the original attempt/failure limits.
    if (HandsFreeWake.platformSupported(this)) tryOfflineModel = false
    retry(true)
  }
  private fun attempt() {
    if (finishing || callPause != null || publicConversation != null) return
    if (!allowed()) { if (callPause == null) end("Session ended or speech recognition unavailable. Use manual voice."); return }
    val active = current ?: return
    if (attempts >= active.maxAttempts) { end("Wake listening attempt limit reached."); return }
    releaseRecognizer()
    if (OfflineWakeEngine.busy) {
      awaitWorkerRelease(SystemClock.elapsedRealtime() + HandsFreeWakePolicy.MIC_RELEASE_WAIT_MS, generation)
      return
    }
    attempts++
    val g = generation
    HandsFreeWake.update(active.token, "waiting")
    if (tryOfflineModel) {
      HandsFreeWake.engine(active.token, "offline-model")
      var started = false
      val engine = OfflineWakeEngine(applicationContext, ready = {
        if (g == generation && !finishing) {
          started = true
          HandsFreeWake.update(active.token, "listening")
        }
      }, finished = { match ->
        if (g == generation && !finishing) {
          if (match && allowed()) handleDetection(active, "")
          else if (!match) {
            // The worker has released its AudioRecord before this callback.
            offlineFailure()
          } else if (callPause == null) end("Wake session ended.")
        }
      }, unifiedWake = if (active.publicVoice != null) { command ->
        if (g == generation && !finishing && allowed()) handleDetection(active, command)
      } else null)
      offline = engine
      if (!engine.start()) { retry(true); return }
      handler.postDelayed({
        // Never start another microphone engine before a timed-out worker is cancelled.
        if (g == generation && !finishing && !started) {
          // Cancel first; a fallback may start only after the worker releases.
          offlineFailure()
        }
      }, 60_000L)
      return
    }
    if (!HandsFreeWake.platformSupported(this)) { end("No compatible wake recognizer. Use manual voice."); return }
    HandsFreeWake.engine(active.token, "android")
    try {
      val engine = SpeechRecognizer.createOnDeviceSpeechRecognizer(this)
      recognizer = engine
      var ready = false
      fun readyForSpeech() {
        if (g == generation && !finishing) {
          ready = true
          HandsFreeWake.update(active.token, "listening")
        }
      }
      engine.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { readyForSpeech() }
        override fun onBeginningOfSpeech() { readyForSpeech() }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onError(error: Int) {
          if (g != generation || finishing) return
          when (error) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> retry(false)
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_AUDIO, SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> retry(true)
            else -> end("On-device speech recognition error ($error). Check offline language and microphone settings.")
          }
        }
        override fun onResults(results: Bundle?) {
          if (g != generation || finishing) return
          // Final top hypothesis only; never forward other speech or alternatives.
          val wake = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
            ?.let { HandsFreeWakePolicy.wakeCommand(it, active.publicVoice != null) }
          if (wake != null && allowed()) handleDetection(active, wake) else retry(false)
        }
      })
      engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, active.language)
        .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1))
      handler.postDelayed({ if (g == generation && !finishing) retry(HandsFreeWakePolicy.windowTimedOut(ready)) }, 15_000L)
    } catch (_: Exception) { retry(true) }
  }
  private fun handleDetection(active: HandsFreeWake.Session, command: String) {
    releaseRecognizer()
    failures = 0
    if (active.publicVoice != null) {
      val conversation = PublicVoiceSession(applicationContext, active.publicVoice, active.language, active.owner, active.token,
        autoRearm = active.autoRearm,
        allowed = { allowed() }, phase = { HandsFreeWake.update(active.token, it) },
        ended = { reason, rearm ->
          val recovery = reason.startsWith("Recovery: ")
          voiceRecoveries = if (recovery) voiceRecoveries + 1 else 0
          if (PublicVoicePolicy.canRearm(active.autoRearm, allowed(), rearm) && voiceRecoveries <= 3) {
            publicConversation = null
            HandsFreeWake.update(active.token, "waiting")
            showListeningState(active, false)
            scheduleAttempt(if (recovery) HandsFreeWakePolicy.retryDelay(voiceRecoveries) else 750L)
          } else if (callPause == null) end(reason)
        }, callRequested = { pauseForCall(LockedCall.state(this) == true) })
      publicConversation = conversation
      showListeningState(active, false)
      conversation.start(command)
      return
    }
    if (!HandsFreeWake.detected(this, active)) {
      end("Wake detected but Android could not show the alert.")
      return
    }
    showListeningState(active, true)
    val expected = generation
    handler.postDelayed({
      if (HandsFreeWakePolicy.scheduledAttempt(expected, generation, finishing, callPause != null, publicConversation != null) &&
        HandsFreeWake.session?.token == active.token) {
        showListeningState(active, false)
        attempt()
      }
    }, (minOf(active.until - SystemClock.elapsedRealtime(), HandsFreeWakePolicy.ENTRY_MS) + 250L).coerceAtLeast(1L))
  }
  private fun retry(failure: Boolean) {
    if (finishing || callPause != null) return
    releaseRecognizer()
    failures = HandsFreeWakePolicy.nextFailures(failures, failure)
    if (!allowed()) { if (callPause == null) end("Listening ended after timeout, repeated speech errors, or permission change."); return }
    current?.let { HandsFreeWake.update(it.token, "waiting") }
    scheduleAttempt(HandsFreeWakePolicy.retryDelay(failures))
  }
  private fun end(message: String) {
    if (finishing) return
    finishing = true
    releaseRecognizer()
    publicConversation?.close(); publicConversation = null
    current?.let { HandsFreeWake.ended(this, it.token, message) }
    stopSelf()
  }
  override fun onTaskRemoved(rootIntent: Intent?) { end("Buddy removed from recent apps."); super.onTaskRemoved(rootIntent) }
  override fun onDestroy() {
    finishing = true
    handler.removeCallbacksAndMessages(null)
    releaseRecognizer()
    publicConversation?.close(); publicConversation = null
    if (registered) runCatching { unregisterReceiver(power) }
    runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
    current?.let {
      HandsFreeWake.ended(this, it.token, "Listening service stopped.")
      CallMicInterlock.detach(it.token)
      HandsFreeWake.serviceDestroyed(it.token)
    }
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}

/** Only a fresh, private notification invitation can create an unlock-first entry. */
class BuddyWakeEntryActivity : Activity() {
  private var requested = false
  private fun token() = intent?.getStringExtra(HandsFreeWake.TOKEN)
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (!HandsFreeWake.validInvitation(token())) { finish(); return }
    if (unlocked(this)) { finishEntry(); return }
    setShowWhenLocked(true)
    setContentView(TextView(this).apply {
      text = "Unlock to talk to Buddy."
      textSize = 20f
      setPadding(32, 64, 32, 32)
    })
  }
  override fun onPostResume() {
    super.onPostResume()
    if (isFinishing || requested) return
    if (!HandsFreeWake.validInvitation(token())) { finish(); return }
    if (unlocked(this)) { finishEntry(); return }
    requested = true
    val manager = getSystemService(KeyguardManager::class.java)
    if (manager == null) { finish(); return }
    try { manager.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() { if (!isFinishing && !isDestroyed) finishEntry() }
      override fun onDismissCancelled() { finish() }
      override fun onDismissError() { finish() }
    }) } catch (_: Exception) { finish() }
  }
  private fun finishEntry() {
    val invitation = HandsFreeWake.consumeInvitation(this, token())
    if (invitation != null) AssistantEntry.open(this, invitation.owner.takeIf { invitation.autoVoice }) else finish()
  }
}
