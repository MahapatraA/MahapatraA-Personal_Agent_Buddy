package com.mahapatraa.buddy.telephony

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
import android.telecom.Call
import android.telecom.InCallService
import android.telecom.VideoProfile
import java.util.IdentityHashMap
import java.util.UUID

// True only in explicitly opted-in debug variants, never in the release library.
internal val DIALER_UI_READY: Boolean get() = BuildConfig.BUDDY_DIALER_PREVIEW
private const val CONTROL_WINDOW_MS = 15_000L

/** Main-thread only. No caller identity, transcript or phone number leaves Telecom. */
internal object IncomingCallControl {
  var service: BuddyInCallService? = null

  fun roleHeld(context: Context?): Boolean = DIALER_UI_READY &&
    Build.VERSION.SDK_INT >= 29 && context != null &&
      runCatching { context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_DIALER) == true }.getOrDefault(false)

  internal fun foreground(activity: Activity?): Boolean =
    activity != null && !activity.isFinishing && !activity.isDestroyed &&
      activity.hasWindowFocus() &&
      activity.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false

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
    if (activity !is BuddyCallActivity || status(activity) != "ringing") {
      service?.cancel(token)
      return "unavailable"
    }
    return service?.perform(token, action) ?: "unavailable"
  }

  fun cancel(token: String? = null) { service?.cancel(token) }
}

class BuddyInCallService : InCallService() {
  private data class Grant(val call: Call, val token: String, val expiresElapsed: Long)
  private var grant: Grant? = null
  private val callbacks = IdentityHashMap<Call, Call.Callback>()
  private val attempted = IdentityHashMap<Call, Boolean>()
  private val ids = IdentityHashMap<Call, Int>()
  private val ringingRequests = IdentityHashMap<Call, Long>()
  private val listeners = linkedSetOf<() -> Unit>()
  private val notifications by lazy { BuddyCallNotifications(this) }

  internal fun subscribe(listener: () -> Unit): () -> Unit {
    listeners.add(listener)
    return { listeners.remove(listener) }
  }
  internal fun items(): List<Pair<Int, Call>> = calls.mapNotNull { call -> ids[call]?.let { it to call } }
  internal fun callFor(id: Int): Call? = items().firstOrNull { it.first == id }?.second
  private fun changed() {
    if (DIALER_UI_READY) { if (IncomingCallControl.roleHeld(this)) notifications.sync(items()) else notifications.clear() }
    listeners.toList().forEach { it() }
  }

  // Main-thread direct user controls only. Each command names the currently tracked call.
  @Suppress("DEPRECATION")
  internal fun manual(id: Int, action: String): Boolean {
    if (!IncomingCallControl.roleHeld(this)) return false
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
    if (!IncomingCallControl.roleHeld(this) || call.state != Call.STATE_ACTIVE || digit !in "0123456789*#") return false
    return runCatching {
      call.stopDtmfTone()
      call.playDtmfTone(digit)
      Handler(Looper.getMainLooper()).postDelayed({ runCatching { call.stopDtmfTone() } }, 150L)
      true
    }.getOrDefault(false)
  }

  @Suppress("DEPRECATION")
  override fun onCallAudioStateChanged(audioState: CallAudioState) {
    super.onCallAudioStateChanged(audioState)
    listeners.toList().forEach { it() }
  }

  @Suppress("DEPRECATION")
  internal fun changeMute(muted: Boolean) {
    if (IncomingCallControl.roleHeld(this) && calls.any { it.state == Call.STATE_ACTIVE }) setMuted(muted)
  }

  @Suppress("DEPRECATION")
  internal fun changeRoute(route: Int) {
    if (IncomingCallControl.roleHeld(this) && calls.any { it.state == Call.STATE_ACTIVE } &&
      route in listOf(CallAudioState.ROUTE_EARPIECE, CallAudioState.ROUTE_SPEAKER, CallAudioState.ROUTE_BLUETOOTH, CallAudioState.ROUTE_WIRED_HEADSET) &&
      ((callAudioState?.supportedRouteMask ?: 0) and route) != 0) setAudioRoute(route)
  }


  override fun onCreate() {
    super.onCreate()
    if (DIALER_UI_READY) { IncomingCallControl.service = this; notifications.clearStale() }
  }

  override fun onBringToForeground(showDialpad: Boolean) {
    super.onBringToForeground(showDialpad)
    if (IncomingCallControl.roleHeld(this) && items().isNotEmpty()) {
      // Telecom asks to foreground the active call; notification remains as fallback.
      runCatching { startActivity(Intent(this, BuddyCallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)) }
    }
  }

  override fun onCallAdded(call: Call) {
    super.onCallAdded(call)
    if (!DIALER_UI_READY) return
    cancel()
    ids[call] = BuddyCallNotifications.nextId()
    val callback = object : Call.Callback() {
      override fun onStateChanged(call: Call, state: Int) { cancel(); changed() }
      override fun onDetailsChanged(call: Call, details: Call.Details) { cancel(); changed() }
    }
    callbacks[call] = callback
    call.registerCallback(callback, Handler(Looper.getMainLooper()))
    changed()
  }

  override fun onCallRemoved(call: Call) {
    cancel()
    callbacks.remove(call)?.let { call.unregisterCallback(it) }
    attempted.remove(call)
    ringingRequests.remove(call)
    ids.remove(call)
    super.onCallRemoved(call)
    changed()
  }

  override fun onDestroy() {
    cancel()
    callbacks.forEach { (call, callback) -> call.unregisterCallback(callback) }
    callbacks.clear()
    attempted.clear()
    ringingRequests.clear()
    ids.clear()
    if (DIALER_UI_READY) notifications.clear()
    if (IncomingCallControl.service === this) IncomingCallControl.service = null
    listeners.toList().forEach { it() }
    listeners.clear()
    super.onDestroy()
  }

  @Suppress("DEPRECATION")
  internal fun eligible(): Call? {
    if (!IncomingCallControl.roleHeld(this) || Build.VERSION.SDK_INT < 29) return null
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

  internal fun begin(): Map<String, Any>? {
    val call = eligible() ?: return null
    val token = UUID.randomUUID().toString()
    grant = Grant(call, token, SystemClock.elapsedRealtime() + CONTROL_WINDOW_MS)
    return mapOf("token" to token, "expiresAt" to System.currentTimeMillis() + CONTROL_WINDOW_MS)
  }

  internal fun cancel(token: String? = null) {
    if (token == null || grant?.token == token) grant = null
  }

  @Suppress("DEPRECATION")
  internal fun perform(token: String, action: String): String {
    val proof = grant ?: return "stale"
    if (proof.token != token) return "stale"
    grant = null // consume before dispatch, including errors
    val call = eligible()
    if (SystemClock.elapsedRealtime() >= proof.expiresElapsed || call !== proof.call ||
      (action != "answer" && action != "reject")) return "stale"
    attempted[proof.call] = true // no retry after an ambiguous Telecom outcome
    ringingRequests[proof.call] = SystemClock.elapsedRealtime()
    return try {
      if (action == "answer") proof.call.answer(VideoProfile.STATE_AUDIO_ONLY)
      else if (Build.VERSION.SDK_INT >= 30) proof.call.reject(Call.REJECT_REASON_DECLINED)
      else proof.call.reject(false, null)
      "requested" // Telecom request, not proof that the call transitioned
    } catch (_: Exception) { "unknown" }
  }
}
