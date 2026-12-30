package com.mahapatraa.buddy.telephony

import android.Manifest
import android.content.pm.PackageManager
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.telecom.CallAudioState
import android.app.KeyguardManager
import android.app.role.RoleManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.OutcomeReceiver
import android.telecom.CallEndpoint
import android.telecom.CallEndpointException
import android.telecom.Call
import android.telecom.DisconnectCause
import android.telecom.InCallService
import android.telecom.VideoProfile
import java.util.IdentityHashMap
import java.util.UUID

// True only in explicitly opted-in debug preview or controlled release candidate.
internal val DIALER_UI_READY: Boolean get() = BuildConfig.BUDDY_DIALER_PREVIEW
private const val CONTROL_WINDOW_MS = 15_000L

/** Main-thread only. No caller identity, transcript or phone number leaves Telecom. */
internal object IncomingCallControl {
  private val observers = linkedSetOf<() -> Unit>()
  var service: BuddyInCallService? = null
    set(value) {
      if (field === value) return
      field = value
      observers.toList().forEach { runCatching { it() } }
    }

  fun observeService(listener: () -> Unit): () -> Unit {
    observers.add(listener)
    return { observers.remove(listener) }
  }

  fun roleHeld(context: Context?): Boolean = DIALER_UI_READY &&
    Build.VERSION.SDK_INT >= 29 && context != null &&
      runCatching { context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_DIALER) == true }.getOrDefault(false)

  internal fun foreground(activity: Activity?): Boolean =
    activity != null && !activity.isFinishing && !activity.isDestroyed &&
      activity.hasWindowFocus() &&
      activity.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false

  // Explicit process-local test consent only. No persistence, boot start or
  // ability to enable from a locked call screen or a model response.
  private var autoVoiceUntil = 0L
  fun automaticEnabled(context: Context): Boolean {
    if (!roleHeld(context) || context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
      context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED ||
      !BuddyCallNotifications.ready(context)) {
      autoVoiceUntil = 0L
      return false
    }
    return SystemClock.elapsedRealtime() < autoVoiceUntil
  }
  fun remainingAutomaticMinutes(context: Context): Long =
    if (automaticEnabled(context)) ((autoVoiceUntil - SystemClock.elapsedRealtime()).coerceAtLeast(0L) + 59_999L) / 60_000L else 0L

  fun revokeAutomaticVoice() { autoVoiceUntil = 0L; service?.cancel() }
  fun setAutomaticVoice(activity: Activity, enabled: Boolean, minutes: Int = 15): Boolean {
    if (!enabled) { revokeAutomaticVoice(); return true }
    if (!foreground(activity) || !roleHeld(activity) || Build.VERSION.SDK_INT < 31 ||
      activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
      activity.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED ||
      !BuddyCallNotifications.ready(activity)) return false
    val duration = DialerPolicy.incomingLeaseMillis(minutes) ?: return false
    autoVoiceUntil = SystemClock.elapsedRealtime() + duration
    return true
  }
  fun automaticForeground(activity: Activity?): Boolean =
    activity is BuddyCallActivity && !activity.isFinishing && !activity.isDestroyed &&
      activity.hasWindowFocus() && automaticEnabled(activity) && BuddyCallNotifications.ready(activity)
  fun voiceValid(activity: Activity?, token: String, automatic: Boolean): Boolean =
    activity is BuddyCallActivity &&
      (if (automatic) automaticForeground(activity) else foreground(activity) && roleHeld(activity)) &&
      activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED &&
      BuddyCallNotifications.ready(activity) && service?.grantValid(token) == true

  fun beginAutomatic(activity: Activity?): Map<String, Any>? =
    if (automaticForeground(activity)) service?.beginAutomatic() else null
  fun performAutomatic(activity: Activity?, token: String, action: String): String {
    if (!voiceValid(activity, token, true)) { service?.cancel(token); return "unavailable" }
    return service?.perform(token, action) ?: "unavailable"
  }

  fun status(activity: Activity?): String = when {
    Build.VERSION.SDK_INT < 29 -> "unavailable"
    !DIALER_UI_READY -> "integrationPending"
    !roleHeld(activity) -> "roleRequired"
    !foreground(activity) || service == null -> "unavailable"
    service?.eligible() != null -> "ringing"
    else -> "noRingingCall"
  }

  fun begin(activity: Activity?): Map<String, Any>? =
    if (activity is BuddyCallActivity && status(activity) == "ringing") service?.begin() else null

  fun perform(activity: Activity?, token: String, action: String): String {
    if (!voiceValid(activity, token, false)) {
      service?.cancel(token)
      return "unavailable"
    }
    return service?.perform(token, action) ?: "unavailable"
  }

  fun cancel(token: String? = null) { service?.cancel(token) }
}

class BuddyInCallService : InCallService() {
  private var grant: RingingVoiceLease<Call>? = null
  private val callbacks = IdentityHashMap<Call, Call.Callback>()
  private val attempted = IdentityHashMap<Call, Boolean>()
  private val automaticAttempted = IdentityHashMap<Call, Boolean>()
  private val announced = IdentityHashMap<Call, Boolean>()
  private val ids = IdentityHashMap<Call, Int>()
  private val ringingRequests = IdentityHashMap<Call, Long>()
  private val listeners = linkedSetOf<() -> Unit>()
  private val missedCalls = IdentityHashMap<Call, MissedCallTracker>()
  private val toneStops = IdentityHashMap<Call, Runnable>()
  private val main = Handler(Looper.getMainLooper())
  private var lastReadiness: Boolean? = null
  private var destroyed = false
  private var endpoints = emptyList<CallEndpoint>()
  private var currentEndpoint: CallEndpoint? = null
  private var audioRequestSerial = 0L
  internal var endpointMuted: Boolean? = null
    private set
  internal var audioNotice: String? = null
    private set
  internal data class AudioOption(val key: String, val title: String, val selected: Boolean)

  private val reconcile = object : Runnable {
    override fun run() {
      if (destroyed || IncomingCallControl.service !== this@BuddyInCallService || !DIALER_UI_READY) return
      reconcileNotifications()
      if (ids.isNotEmpty()) main.postDelayed(this, 3_000L)
    }
  }
  private val notifications by lazy { BuddyCallNotifications(this) }

  internal fun subscribe(listener: () -> Unit): () -> Unit {
    listeners.add(listener)
    return { listeners.remove(listener) }
  }
  internal fun items(): List<Pair<Int, Call>> = calls.mapNotNull { call -> ids[call]?.let { it to call } }
  internal fun callFor(id: Int): Call? = items().firstOrNull { it.first == id }?.second
  private fun notifyListeners() { listeners.toList().forEach { runCatching { it() } } }

  private fun reconcileNotifications() {
    if (!DIALER_UI_READY || destroyed || IncomingCallControl.service !== this) return
    val held = IncomingCallControl.roleHeld(this)
    val ready = held && BuddyCallNotifications.ready(this)
    if (!held) {
      cancel()
      toneStops.keys.toList().forEach(::stopTone)
      runCatching { notifications.clear(); notifications.clearMissed() }
    } else {
      if (!ready) cancel() else cancelIfIneligible()
      runCatching { notifications.sync(items()) }
    }
    if (lastReadiness != ready) {
      lastReadiness = ready
      notifyListeners()
    }
  }

  private fun changed() {
    if (destroyed || IncomingCallControl.service !== this) return
    reconcileNotifications()
    notifyListeners()
    main.removeCallbacks(reconcile)
    if (ids.isNotEmpty()) main.postDelayed(reconcile, 3_000L)
  }

  @Suppress("DEPRECATION")
  private fun observeMissed(call: Call) {
    val tracker = missedCalls[call] ?: return
    val missed = tracker.observe(call.state == Call.STATE_RINGING, call.state == Call.STATE_DISCONNECTED,
      call.details.disconnectCause?.code == DisconnectCause.MISSED)
    if (missed && !destroyed && IncomingCallControl.service === this && IncomingCallControl.roleHeld(this)) notifications.missed()
  }

  // Main-thread direct user controls only. Each command names the currently tracked call.
  @Suppress("DEPRECATION")
  internal fun manual(id: Int, action: String): Boolean {
    if (destroyed || IncomingCallControl.service !== this || !IncomingCallControl.roleHeld(this)) return false
    val call = callFor(id) ?: return false
    cancel()
    return runCatching {
      val state = call.state
      if (action == "answer" || action == "reject") {
        if (state != Call.STATE_RINGING || SystemClock.elapsedRealtime() - (ringingRequests[call] ?: -2000L) < 2000L) return false
        ringingRequests[call] = SystemClock.elapsedRealtime()
        attempted[call] = true // voice cannot follow a manual request on the same ringing call
      }
      when (action) {
        "answer" -> if (state == Call.STATE_RINGING) call.answer(VideoProfile.STATE_AUDIO_ONLY) else return false
        "reject" -> if (state == Call.STATE_RINGING) {
          if (Build.VERSION.SDK_INT >= 30) call.reject(Call.REJECT_REASON_DECLINED) else call.reject(false, null)
        } else return false
        "end" -> if (state in listOf(Call.STATE_ACTIVE, Call.STATE_HOLDING, Call.STATE_DIALING, Call.STATE_CONNECTING, Call.STATE_SELECT_PHONE_ACCOUNT)) call.disconnect() else return false
        "hold" -> if (state == Call.STATE_ACTIVE && call.details.can(Call.Details.CAPABILITY_HOLD)) call.hold() else return false
        "resume" -> if (state == Call.STATE_HOLDING && call.details.can(Call.Details.CAPABILITY_HOLD)) call.unhold() else return false
        else -> return false
      }
      true
    }.getOrDefault(false)
  }

  @Suppress("DEPRECATION")
  internal fun tone(id: Int, digit: Char): Boolean {
    val call = callFor(id) ?: return false
    if (destroyed || IncomingCallControl.service !== this || !IncomingCallControl.roleHeld(this) || call.state != Call.STATE_ACTIVE || digit !in "0123456789*#") return false
    return runCatching {
      stopTone(call)
      call.playDtmfTone(digit)
      val stop = Runnable { stopTone(call) }
      toneStops[call] = stop
      main.postDelayed(stop, 150L)
      true
    }.getOrDefault(false)
  }

  private fun stopTone(call: Call) {
    toneStops.remove(call)?.let { main.removeCallbacks(it) }
    runCatching { call.stopDtmfTone() }
  }

  @Suppress("DEPRECATION")
  override fun onCallAudioStateChanged(audioState: CallAudioState) {
    super.onCallAudioStateChanged(audioState)
    notifyListeners()
  }

  override fun onAvailableCallEndpointsChanged(availableEndpoints: MutableList<CallEndpoint>) {
    if (Build.VERSION.SDK_INT < 34 || destroyed) return
    endpoints = availableEndpoints.toList()
    notifyListeners()
  }

  override fun onCallEndpointChanged(callEndpoint: CallEndpoint) {
    if (Build.VERSION.SDK_INT < 34 || destroyed) return
    currentEndpoint = callEndpoint
    audioNotice = null
    notifyListeners()
  }

  override fun onMuteStateChanged(isMuted: Boolean) {
    if (Build.VERSION.SDK_INT < 34 || destroyed) return
    endpointMuted = isMuted
    notifyListeners()
  }

  internal fun audioOptions(): List<AudioOption> {
    if (Build.VERSION.SDK_INT < 34) return emptyList()
    return endpoints.mapIndexed { index, endpoint ->
      val title = when (endpoint.endpointType) {
        CallEndpoint.TYPE_EARPIECE -> "Earpiece"
        CallEndpoint.TYPE_SPEAKER -> "Speaker"
        CallEndpoint.TYPE_BLUETOOTH -> "Bluetooth"
        CallEndpoint.TYPE_WIRED_HEADSET -> "Wired headset"
        CallEndpoint.TYPE_STREAMING -> "Streaming audio"
        else -> "Audio device"
      }
      // Avoid exposing a device's potentially identifying Bluetooth label on the lock screen.
      AudioOption(endpoint.identifier.toString(), "$title ${index + 1}", endpoint.identifier == currentEndpoint?.identifier)
    }
  }

  @Suppress("DEPRECATION")
  internal fun changeEndpoint(id: Int, key: String) {
    if (Build.VERSION.SDK_INT < 34 || destroyed || IncomingCallControl.service !== this ||
      !IncomingCallControl.roleHeld(this) || callFor(id)?.state != Call.STATE_ACTIVE) return
    val endpoint = endpoints.firstOrNull { it.identifier.toString() == key } ?: return
    val request = ++audioRequestSerial
    audioNotice = "Audio route requested; waiting for Android."
    runCatching {
      requestCallEndpointChange(endpoint, mainExecutor, object : OutcomeReceiver<Void?, CallEndpointException> {
        override fun onResult(result: Void?) {
          if (!destroyed && IncomingCallControl.service === this@BuddyInCallService && request == audioRequestSerial && callFor(id)?.state == Call.STATE_ACTIVE) {
            audioNotice = null
            notifyListeners()
          }
        }
        override fun onError(error: CallEndpointException) {
          if (!destroyed && IncomingCallControl.service === this@BuddyInCallService && request == audioRequestSerial && callFor(id)?.state == Call.STATE_ACTIVE) {
            audioNotice = "Android could not switch audio device. Check the current route."
            notifyListeners()
          }
        }
      })
    }.onFailure { audioNotice = "Audio route unavailable." }
    notifyListeners()
  }

  @Suppress("DEPRECATION")
  internal fun changeMute(muted: Boolean) {
    if (!destroyed && IncomingCallControl.service === this && IncomingCallControl.roleHeld(this) && calls.any { it.state == Call.STATE_ACTIVE }) runCatching { setMuted(muted) }
  }

  @Suppress("DEPRECATION")
  internal fun changeRoute(route: Int) {
    if (!destroyed && IncomingCallControl.service === this && IncomingCallControl.roleHeld(this) && calls.any { it.state == Call.STATE_ACTIVE } &&
      route in listOf(CallAudioState.ROUTE_EARPIECE, CallAudioState.ROUTE_SPEAKER, CallAudioState.ROUTE_BLUETOOTH, CallAudioState.ROUTE_WIRED_HEADSET) &&
      ((callAudioState?.supportedRouteMask ?: 0) and route) != 0) runCatching { setAudioRoute(route) }
  }


  override fun onCreate() {
    super.onCreate()
    if (DIALER_UI_READY) { notifications.clearStale(); IncomingCallControl.service = this }
  }

  override fun onBringToForeground(showDialpad: Boolean) {
    super.onBringToForeground(showDialpad)
    if (!destroyed && IncomingCallControl.service === this && IncomingCallControl.roleHeld(this) && items().isNotEmpty()) {
      // Telecom asks to foreground the active call; notification remains as fallback.
      runCatching { startActivity(Intent(this, BuddyCallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)) }
    }
  }

  @Suppress("DEPRECATION")
  private fun announceRinging(call: Call) {
    if (!IncomingCallControl.roleHeld(this) || call.state != Call.STATE_RINGING) return
    val details = call.details ?: return
    if (details.callDirection != Call.Details.DIRECTION_INCOMING ||
      details.hasProperty(Call.Details.PROPERTY_SELF_MANAGED) || details.hasProperty(Call.Details.PROPERTY_IS_EXTERNAL_CALL) ||
      details.hasProperty(Call.Details.PROPERTY_EMERGENCY_CALLBACK_MODE) || details.hasProperty(Call.Details.PROPERTY_NETWORK_IDENTIFIED_EMERGENCY_CALL)) return
    if (announced.put(call, true) != null) return
    val handle = details.handle
    val number = if (details.handlePresentation == android.telecom.TelecomManager.PRESENTATION_ALLOWED && handle?.scheme == "tel") handle.schemeSpecificPart else null
    CallerAnnouncements.incoming(applicationContext, number)
  }

  override fun onCallAdded(call: Call) {
    super.onCallAdded(call)
    if (!DIALER_UI_READY || destroyed || IncomingCallControl.service !== this || ids.containsKey(call)) return
    cancel()
    ids[call] = BuddyCallNotifications.nextId()
    missedCalls[call] = MissedCallTracker()
    val callback = object : Call.Callback() {
      override fun onStateChanged(call: Call, state: Int) {
        if (callbacks[call] !== this || destroyed) return
        if (state != Call.STATE_ACTIVE) stopTone(call)
        cancelIfIneligible(); announceRinging(call); observeMissed(call); changed()
      }
      override fun onDetailsChanged(call: Call, details: Call.Details) {
        if (callbacks[call] !== this || destroyed) return
        cancelIfIneligible(); announceRinging(call); observeMissed(call); changed()
      }
    }
    callbacks[call] = callback
    call.registerCallback(callback, main)
    announceRinging(call)
    observeMissed(call)
    changed()
  }

  override fun onCallRemoved(call: Call) {
    cancel()
    if (ids.containsKey(call)) observeMissed(call)
    stopTone(call)
    missedCalls.remove(call)
    callbacks.remove(call)?.let { runCatching { call.unregisterCallback(it) } }
    attempted.remove(call)
    automaticAttempted.remove(call)
    announced.remove(call)
    ringingRequests.remove(call)
    ids.remove(call)
    super.onCallRemoved(call)
    changed()
  }

  override fun onDestroy() {
    destroyed = true
    main.removeCallbacks(reconcile)
    cancel()
    toneStops.keys.toList().forEach(::stopTone)
    missedCalls.clear()
    endpoints = emptyList(); currentEndpoint = null; endpointMuted = null; audioNotice = null
    callbacks.forEach { (call, callback) -> runCatching { call.unregisterCallback(callback) } }
    callbacks.clear()
    attempted.clear()
    automaticAttempted.clear()
    announced.clear()
    ringingRequests.clear()
    ids.clear()
    if (DIALER_UI_READY && IncomingCallControl.service === this) runCatching {
      notifications.clear()
      if (!IncomingCallControl.roleHeld(this)) notifications.clearMissed()
    }
    if (IncomingCallControl.service === this) IncomingCallControl.service = null
    notifyListeners()
    listeners.clear()
    super.onDestroy()
  }

  @Suppress("DEPRECATION")
  internal fun eligible(): Call? {
    if (destroyed || IncomingCallControl.service !== this || !IncomingCallControl.roleHeld(this) || Build.VERSION.SDK_INT < 29) return null
    // No call waiting, conferences, held/active, external, emergency callback,
    // self-managed or video calls. Reject only the exact sole ringing call.
    val call = calls.singleOrNull() ?: return null
    if (!callbacks.containsKey(call) || attempted.containsKey(call)) return null
    val d = call.details ?: return null
    return call.takeIf {
      call.state == Call.STATE_RINGING &&
        d.callDirection == Call.Details.DIRECTION_INCOMING &&
        d.videoState == VideoProfile.STATE_AUDIO_ONLY &&
        !d.hasProperty(Call.Details.PROPERTY_SELF_MANAGED) &&
        !d.hasProperty(Call.Details.PROPERTY_IS_EXTERNAL_CALL) &&
        !d.hasProperty(Call.Details.PROPERTY_EMERGENCY_CALLBACK_MODE) &&
        !d.hasProperty(Call.Details.PROPERTY_NETWORK_IDENTIFIED_EMERGENCY_CALL) &&
        !d.hasProperty(Call.Details.PROPERTY_CONFERENCE)
    }
  }

  internal fun canBeginAutomatic(): Boolean = eligible()?.let { !automaticAttempted.containsKey(it) } == true
  internal fun beginAutomatic(): Map<String, Any>? {
    val call = eligible() ?: return null
    if (automaticAttempted.put(call, true) != null) return null
    return begin()
  }

  internal fun begin(): Map<String, Any>? {
    val call = eligible() ?: return null
    val token = UUID.randomUUID().toString()
    grant = RingingVoiceLease(call, token, SystemClock.elapsedRealtime() + CONTROL_WINDOW_MS)
    return mapOf("token" to token, "expiresAt" to System.currentTimeMillis() + CONTROL_WINDOW_MS)
  }

  internal fun grantValid(token: String): Boolean =
    grant?.let { it.token == token && it.valid(eligible(), SystemClock.elapsedRealtime()) } == true

  private fun cancelIfIneligible() {
    val current = grant ?: return
    if (!current.valid(eligible(), SystemClock.elapsedRealtime())) cancel()
  }

  internal fun cancel(token: String? = null) {
    if (token == null || grant?.token == token) grant = null
  }

  @Suppress("DEPRECATION")
  internal fun perform(token: String, action: String): String {
    val proof = grant ?: return "stale"
    if (proof.token != token) return "stale"
    grant = null // consume before dispatch, including errors
    val call = proof.consume(eligible(), SystemClock.elapsedRealtime(), token, action) ?: return "stale"
    attempted[call] = true // no retry after an ambiguous Telecom outcome
    ringingRequests[call] = SystemClock.elapsedRealtime()
    return try {
      if (action == "answer") call.answer(VideoProfile.STATE_AUDIO_ONLY)
      else if (Build.VERSION.SDK_INT >= 30) call.reject(Call.REJECT_REASON_DECLINED)
      else call.reject(false, null)
      "requested" // Telecom request, not proof that the call transitioned
    } catch (_: Exception) { "unknown" }
  }
}
