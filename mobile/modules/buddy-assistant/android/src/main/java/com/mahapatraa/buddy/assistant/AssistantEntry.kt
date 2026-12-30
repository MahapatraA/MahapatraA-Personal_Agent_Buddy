package com.mahapatraa.buddy.assistant

import android.app.Activity
import android.app.KeyguardManager
import android.app.PendingIntent
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.TextView

internal fun unlocked(context: Context): Boolean {
  val keyguard = context.getSystemService(KeyguardManager::class.java) ?: return false
  return !keyguard.isKeyguardLocked && !keyguard.isDeviceLocked
}
internal fun assistantRoleAvailable(context: Context): Boolean =
  Build.VERSION.SDK_INT >= 29 && context.getSystemService(RoleManager::class.java)?.isRoleAvailable(RoleManager.ROLE_ASSISTANT) == true
internal fun assistantRoleHeld(context: Context): Boolean =
  assistantRoleAvailable(context) && context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true

internal object AssistantEntry {
  private val lease = AssistantEntryLease()
  private val wakeVoice = WakeVoiceEntryLease()
  fun reconcile(owner: String?) = wakeVoice.reconcile(owner)
  fun consumeMode(context: Context, owner: String): String {
    val ready = unlocked(context)
    val now = SystemClock.elapsedRealtime()
    val voice = wakeVoice.consume(owner, now, ready)
    val entry = lease.consume(now, ready)
    return if (entry && voice) "voice" else if (entry) "handsfree" else "none"
  }
  fun consume(context: Context): Boolean { wakeVoice.clear(); return lease.consume(SystemClock.elapsedRealtime(), unlocked(context)) }
  fun open(activity: Activity, voiceOwner: String? = null, issueEntry: Boolean = true) {
    wakeVoice.clear()
    if (!unlocked(activity)) { activity.finish(); return }
    val launch = activity.packageManager.getLaunchIntentForPackage(activity.packageName)
    if (launch != null) {
      // Ignore all external intent extras, including Assist context/screenshot.
      val now = SystemClock.elapsedRealtime()
      if (issueEntry) lease.issue(now) else lease.clear()
      voiceOwner?.let { wakeVoice.issue(it, now) }
      try {
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        activity.startActivity(launch)
      } catch (_: Exception) { lease.clear(); wakeVoice.clear() }
    }
    activity.finish()
  }
}

/** Only the chosen system-assistant role may use this entry. No chat or microphone on the lock screen. */
class BuddyAssistActivity : Activity() {
  private var requested = false
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (intent.action != Intent.ACTION_ASSIST || !(assistantRoleHeld(this) || voiceInteractionSelected(this))) { finish(); return }
    setIntent(Intent(Intent.ACTION_ASSIST)) // Discard OS-supplied assist context immediately.
    if (unlocked(this)) { AssistantEntry.open(this); return }
    // A generic screen, never the React app or any account details, until OS unlock.
    setShowWhenLocked(true)
    setContentView(TextView(this).apply {
      text = "Unlock your device to open Buddy."
      textSize = 20f
      setPadding(32, 64, 32, 32)
    })
  }
  override fun onPostResume() {
    super.onPostResume()
    if (isFinishing || requested) return
    if (!(assistantRoleHeld(this) || voiceInteractionSelected(this))) { finish(); return }
    if (unlocked(this)) { AssistantEntry.open(this); return }
    requested = true
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (keyguard == null) { finish(); return }
    try { keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() {
        if (!isFinishing && !isDestroyed && (assistantRoleHeld(this@BuddyAssistActivity) || voiceInteractionSelected(this@BuddyAssistActivity)) && unlocked(this@BuddyAssistActivity)) AssistantEntry.open(this@BuddyAssistActivity)
        else finish()
      }
      override fun onDismissCancelled() { finish() }
      override fun onDismissError() { finish() }
    }) } catch (_: Exception) { finish() }
  }
}

/** Private destination for the tile. Recheck lock state after the system unlock prompt. */
class BuddyTileEntryActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (unlocked(this)) AssistantEntry.open(this) else finish()
  }
}

class BuddyAssistantTile : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.apply { state = Tile.STATE_ACTIVE; updateTile() }
  }
  override fun onClick() {
    super.onClick()
    if (isLocked || !unlocked(this)) unlockAndRun { openAfterUnlock() }
    else openAfterUnlock()
  }
  private fun openAfterUnlock() {
    if (isLocked || !unlocked(this)) return
    val intent = Intent(this, BuddyTileEntryActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startActivityAndCollapse(PendingIntent.getActivity(this, 305, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
      } else {
        @Suppress("DEPRECATION")
        startActivityAndCollapse(intent)
      }
    } catch (_: Exception) { /* OEM may block tile launch; normal launcher remains available. */ }
  }
}
