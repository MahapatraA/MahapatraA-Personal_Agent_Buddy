package com.mahapatraa.buddy.assistant

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.widget.TextView
import java.util.UUID

/** Notification and intent contain no transcript, identity or private data. */
internal object PrivateVoiceEntry {
  private const val ID = 4193
  const val TOKEN = "buddyPrivateEntryToken"
  private val lease = PrivateVoiceEntryLease()
  private val handler = Handler(Looper.getMainLooper())
  fun offer(context: Context, owner: String, question: String, until: Long): Boolean {
    clear(context)
    if (!HandsFreeWake.notifications(context)) return false
    val token = UUID.randomUUID().toString()
    val now = SystemClock.elapsedRealtime()
    if (!lease.issue(owner, token, question, now, until)) return false
    return try {
      val intent = Intent(context, BuddyPrivateVoiceEntryActivity::class.java).putExtra(TOKEN, token)
      val open = PendingIntent.getActivity(context, ID, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)
      HandsFreeWake.channels(context).notify(ID, Notification.Builder(context, HandsFreeWake.DETECTED_CHANNEL)
        .setSmallIcon(android.R.drawable.ic_lock_lock)
        .setContentTitle("Buddy").setContentText("Unlock and open Buddy to continue.")
        .setVisibility(Notification.VISIBILITY_PUBLIC).setContentIntent(open)
        .setAutoCancel(true).setTimeoutAfter(minOf(until - now, 60_000L)).build())
      handler.postDelayed({ cancel(context, token) }, minOf(until - now, 60_000L))
      true
    } catch (_: Exception) { clear(context); false }
  }
  fun valid(token: String?) = lease.valid(token, SystemClock.elapsedRealtime())
  fun authorize(context: Context, token: String?): Boolean =
    lease.authorize(token, SystemClock.elapsedRealtime(), unlocked(context))
  fun consume(context: Context, owner: String): String? =
    lease.consume(owner, SystemClock.elapsedRealtime(), unlocked(context))
  fun reconcile(context: Context, owner: String?) {
    if (lease.reconcile(owner) || owner == null) clear(context)
  }
  fun cancel(context: Context, token: String?) {
    // Only this invitation may be cancelled by its expiry/Activity callback.
    if (lease.cancel(token)) context.getSystemService(NotificationManager::class.java)?.cancel(ID)
  }
  fun clear(context: Context) {
    lease.clear()
    context.getSystemService(NotificationManager::class.java)?.cancel(ID)
  }
}

/** Explicit notification tap, OS keyguard dismissal, then a foreground draft.
 * Never auto-submit or speak the private request. */
class BuddyPrivateVoiceEntryActivity : Activity() {
  private var requested = false
  private var redeemed = false
  private var privateAuth = false
  private fun token() = intent?.getStringExtra(PrivateVoiceEntry.TOKEN)
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    privateAuth = PrivateVoiceAuthentication.valid(token())
    if (!privateAuth && !PrivateVoiceEntry.valid(token())) { finish(); return }
    window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
    setShowWhenLocked(true)
    setContentView(TextView(this).apply {
      text = if (privateAuth) "Authenticate to continue. Private answers may be audible to others nearby." else "Unlock your device to continue in Buddy."
      textSize = 20f
      setPadding(32, 64, 32, 32)
    })
  }
  override fun onPostResume() {
    super.onPostResume()
    if (isFinishing || requested) return
    if (privateAuth) { requested = true; PrivateVoiceAuthentication.launch(this, token()); return }
    if (!PrivateVoiceEntry.valid(token())) { finish(); return }
    if (unlocked(this)) { redeem(); return }
    requested = true
    val keyguard = getSystemService(KeyguardManager::class.java) ?: run { finish(); return }
    try {
      keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() { if (!isFinishing && !isDestroyed) redeem() }
        override fun onDismissCancelled() { finish() }
        override fun onDismissError() { finish() }
      })
    } catch (_: Exception) { finish() }
  }
  private fun redeem() {
    redeemed = PrivateVoiceEntry.authorize(this, token())
    if (redeemed) AssistantEntry.open(this, issueEntry = false) else finish()
  }
  override fun onDestroy() {
    if (privateAuth) PrivateVoiceAuthentication.cancel(this, token())
    else if (!redeemed) PrivateVoiceEntry.cancel(this, token())
    super.onDestroy()
  }
}
