package com.mahapatraa.buddy.assistant

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import java.util.UUID

internal fun isPlugged(context: Context): Boolean {
  val state = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
  return (state?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
}

/** Activity-only screen flag, no wake lock or microphone. All calls on main thread. */
internal class ChargingMode(private val ended: (String, String) -> Unit) {
  private val handler = Handler(Looper.getMainLooper())
  private var activity: Activity? = null
  private var token: String? = null
  private var addedFlag = false
  private var receiver: BroadcastReceiver? = null
  private val expiry = Runnable { stop(null, "expired") }

  fun start(owner: Activity): String? {
    if (token != null || owner.isFinishing || owner.isDestroyed ||
      !AssistantPolicy.canKeepScreenOn(owner.hasWindowFocus(), unlocked(owner), isPlugged(owner))) return null
    val id = UUID.randomUUID().toString()
    token = id
    activity = owner
    val r = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_POWER_DISCONNECTED || intent.action == Intent.ACTION_SCREEN_OFF) stop(id, "powerOrLock")
      }
    }
    try {
      val filter = IntentFilter().apply {
        addAction(Intent.ACTION_POWER_DISCONNECTED)
        addAction(Intent.ACTION_SCREEN_OFF)
      }
      if (Build.VERSION.SDK_INT >= 33) owner.registerReceiver(r, filter, Context.RECEIVER_NOT_EXPORTED)
      else {
        @Suppress("UnspecifiedRegisterReceiverFlag")
        owner.registerReceiver(r, filter)
      }
      receiver = r
      // Recheck after registration to close an unplug/lock race.
      if (!AssistantPolicy.canKeepScreenOn(owner.hasWindowFocus(), unlocked(owner), isPlugged(owner))) {
        stop(id, "powerOrLock"); return null
      }
      val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      addedFlag = owner.window.attributes.flags and flag == 0
      if (addedFlag) owner.window.addFlags(flag)
      handler.postDelayed(expiry, AssistantPolicy.CHARGING_MS)
      return id
    } catch (_: Exception) { stop(id, "unavailable"); return null }
  }

  fun stop(expected: String?, reason: String) {
    if (Looper.myLooper() != Looper.getMainLooper()) { handler.post { stop(expected, reason) }; return }
    val id = token ?: return
    if (expected != null && expected != id) return
    token = null
    handler.removeCallbacks(expiry)
    val owner = activity
    if (addedFlag) owner?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    addedFlag = false
    receiver?.let { try { owner?.unregisterReceiver(it) } catch (_: Exception) {} }
    receiver = null
    activity = null
    try { ended(id, reason) } catch (_: Exception) { /* React instance may be tearing down. */ }
  }
}
