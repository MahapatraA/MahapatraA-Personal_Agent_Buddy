package com.mahapatraa.buddy.telephony

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.telecom.Call
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

/** No identities in notification content, extras, or persisted history. */
internal class BuddyCallNotifications(private val context: Context) {
  companion object {
    const val INCOMING = "buddy_incoming_phone_preview"
    const val ONGOING = "buddy_ongoing_phone_preview"
    const val MISSED = "buddy_missed_phone_preview"
    private const val MISSED_ID = 6999
    private val counter = AtomicInteger(7000)
    private val epoch = UUID.randomUUID().toString()
    fun nextId(): Int = counter.incrementAndGet()
    fun valid(intent: Intent): Boolean = intent.getStringExtra("session") == epoch

    fun channels(context: Context) {
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      manager.createNotificationChannel(NotificationChannel(INCOMING, "Incoming phone calls (preview)", NotificationManager.IMPORTANCE_HIGH).apply {
        setSound(null, null) // Telecom rings; do not play a second ringtone.
        enableVibration(false)
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      })
      manager.createNotificationChannel(NotificationChannel(MISSED, "Missed phone calls (preview)", NotificationManager.IMPORTANCE_DEFAULT).apply {
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      })
      manager.createNotificationChannel(NotificationChannel(ONGOING, "Ongoing phone calls (preview)", NotificationManager.IMPORTANCE_LOW).apply {
        setSound(null, null)
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      })
    }

    fun ready(context: Context): Boolean = runCatching {
      readyUnchecked(context)
    }.getOrDefault(false)

    private fun readyUnchecked(context: Context): Boolean {
      if (!DIALER_UI_READY) return false
      channels(context)
      val manager = context.getSystemService(NotificationManager::class.java) ?: return false
      return manager.areNotificationsEnabled() &&
        (manager.getNotificationChannel(INCOMING)?.importance ?: 0) >= NotificationManager.IMPORTANCE_HIGH &&
        (manager.getNotificationChannel(ONGOING)?.importance ?: 0) >= NotificationManager.IMPORTANCE_LOW &&
        (Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent())
    }
  }
  private val ledger = CallNotificationLedger()

  private fun action(id: Int, name: String): PendingIntent =
    PendingIntent.getBroadcast(context, 0, Intent(context, BuddyCallActionReceiver::class.java).apply {
      action = name
      data = Uri.parse("buddy-phone://action/$epoch/$id/$name")
      putExtra("session", epoch); putExtra("id", id)
    }, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

  private fun view(id: Int): PendingIntent =
    PendingIntent.getActivity(context, 0, Intent(context, BuddyCallActivity::class.java).apply {
      data = Uri.parse("buddy-phone://call/$epoch/$id")
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra("session", epoch); putExtra("id", id)
    }, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

  @Suppress("DEPRECATION")
  fun sync(items: List<Pair<Int, Call>>) {
    if (!DIALER_UI_READY) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    channels(context)
    val visible = manager.activeNotifications.filter { it.notification.channelId in listOf(INCOMING, ONGOING) }.map { it.id }.toSet()
    val current = items.filter { it.second.state != Call.STATE_DISCONNECTED && it.second.state != Call.STATE_DISCONNECTING }
    val ids = current.map { it.first }.toSet()
    (ledger.obsolete(ids) + (visible - ids)).forEach { manager.cancel(it); ledger.forget(it) }
    if (!manager.areNotificationsEnabled()) return
    for ((id, call) in current) {
      val ringing = call.state == Call.STATE_RINGING
      // Do not repeatedly present full-screen intents for state/details updates.
      val channel = if (ringing) INCOMING else ONGOING
      if ((manager.getNotificationChannel(channel)?.importance ?: 0) == NotificationManager.IMPORTANCE_NONE) continue
      if (!ledger.shouldPost(id, ringing, id in visible)) continue
      val open = view(id)
      val person = Person.Builder().setName(if (ringing) "Incoming caller" else "Phone call").build()
      val builder = Notification.Builder(context, if (ringing) INCOMING else ONGOING)
        .setSmallIcon(android.R.drawable.sym_call_incoming)
        .setContentTitle(if (ringing) "Incoming phone call" else "Phone call")
        .setContentText("Open Buddy phone preview")
        .setCategory(Notification.CATEGORY_CALL)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
      if (Build.VERSION.SDK_INT >= 31) {
        if (ringing) builder.setStyle(Notification.CallStyle.forIncomingCall(person, action(id, "reject"), action(id, "answer")))
        else builder.setStyle(Notification.CallStyle.forOngoingCall(person, action(id, "end")))
      } else {
        if (ringing) {
          builder.addAction(Notification.Action.Builder(null, "Answer audio", action(id, "answer")).build())
          builder.addAction(Notification.Action.Builder(null, "Decline", action(id, "reject")).build())
        } else builder.addAction(Notification.Action.Builder(null, "End", action(id, "end")).build())
      }
      if (ledger.claimFullScreen(id, ringing, Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent())) builder.setFullScreenIntent(open, true)
      // Failed posting can be retried on subsequent call changes; do not crash Telecom.
      runCatching { manager.notify(id, builder.build()) }.onSuccess { ledger.markPosted(id, ringing) }
    }
  }

  fun clearStale() {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    runCatching {
      manager.activeNotifications.filter { it.notification.channelId in listOf(INCOMING, ONGOING) }
        .forEach { manager.cancel(it.tag, it.id) }
    }
  }

  // No number, name, history, or persisted counters. At most one generic notice.
  fun missed() {
    if (!IncomingCallControl.roleHeld(context)) return
    runCatching {
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      channels(context)
      if (!manager.areNotificationsEnabled()) return
      manager.notify(MISSED_ID, Notification.Builder(context, MISSED)
        .setSmallIcon(android.R.drawable.sym_call_incoming)
        .setContentTitle("Missed phone call")
        .setContentText("Check your phone for details.")
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setAutoCancel(true).setOnlyAlertOnce(true).build())
    }
  }

  fun clear() {
    clearStale()
    ledger.clear()
  }

  fun clearMissed() {
    runCatching { context.getSystemService(NotificationManager::class.java)?.cancel(MISSED_ID) }
  }
}

/** Immutable, explicit, non-exported notification actions; no stale process/call replay. */
class BuddyCallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (!IncomingCallControl.roleHeld(context) || !BuddyCallNotifications.valid(intent)) return
    val id = intent.getIntExtra("id", -1)
    val action = intent.action ?: return
    if (action !in listOf("answer", "reject", "end")) return
    IncomingCallControl.service?.manual(id, action)
  }
}
