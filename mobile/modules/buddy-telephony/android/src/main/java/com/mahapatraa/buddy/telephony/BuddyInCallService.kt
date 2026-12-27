package com.mahapatraa.buddy.telephony

import android.app.Activity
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

// Safety gate: do NOT enable until the complete incoming/ongoing dialer UI, role,
// emergency fallback and physical-device validation are implemented.
internal const val DIALER_UI_READY = false
private const val CONTROL_WINDOW_MS = 15_000L

/** Main-thread only. No caller identity, transcript or phone number leaves Telecom. */
internal object IncomingCallControl {
  var service: BuddyInCallService? = null

  private fun roleHeld(activity: Activity?): Boolean =
    Build.VERSION.SDK_INT >= 29 && activity != null &&
      activity.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_DIALER) == true

  private fun foreground(activity: Activity?): Boolean =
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
    if (status(activity) == "ringing") service?.begin() else null

  fun perform(activity: Activity?, token: String, action: String): String {
    if (status(activity) != "ringing") {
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

  override fun onCreate() {
    super.onCreate()
    if (DIALER_UI_READY) IncomingCallControl.service = this
  }

  override fun onCallAdded(call: Call) {
    super.onCallAdded(call)
    if (!DIALER_UI_READY) return
    cancel()
    val callback = object : Call.Callback() {
      override fun onStateChanged(call: Call, state: Int) { cancel() }
      override fun onDetailsChanged(call: Call, details: Call.Details) { cancel() }
    }
    callbacks[call] = callback
    call.registerCallback(callback, Handler(Looper.getMainLooper()))
  }

  override fun onCallRemoved(call: Call) {
    cancel()
    callbacks.remove(call)?.let { call.unregisterCallback(it) }
    attempted.remove(call)
    super.onCallRemoved(call)
  }

  override fun onDestroy() {
    cancel()
    callbacks.forEach { (call, callback) -> call.unregisterCallback(callback) }
    callbacks.clear()
    attempted.clear()
    if (IncomingCallControl.service === this) IncomingCallControl.service = null
    super.onDestroy()
  }

  @Suppress("DEPRECATION")
  internal fun eligible(): Call? {
    if (!DIALER_UI_READY || Build.VERSION.SDK_INT < 29) return null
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
    return try {
      if (action == "answer") proof.call.answer(VideoProfile.STATE_AUDIO_ONLY)
      else if (Build.VERSION.SDK_INT >= 30) proof.call.reject(Call.REJECT_REASON_DECLINED)
      else proof.call.reject(false, null)
      "requested" // Telecom request, not proof that the call transitioned
    } catch (_: Exception) { "unknown" }
  }
}
