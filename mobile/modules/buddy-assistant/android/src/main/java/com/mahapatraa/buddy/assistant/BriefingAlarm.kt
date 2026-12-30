package com.mahapatraa.buddy.assistant

import android.app.Activity
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.util.UUID

/** Only an opaque account ID, schedule and invitation metadata are persisted.
 * No email/chat payload, microphone, authentication token or calendar contents. */
internal object BriefingAlarm {
  private const val CHANNEL = "buddy_briefing_alarm"
  private const val RING = "buddy.briefing.RING"
  private const val SNOOZE = "buddy.briefing.SNOOZE"
  private const val RESUME = "buddy.briefing.RESUME"
  private const val DISMISS = "buddy.briefing.DISMISS"
  private const val ID = 3810
  private val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
  private fun prefs(c: Context) = c.getSharedPreferences("buddy_briefing_alarm", Context.MODE_PRIVATE)
  private fun alarms(c: Context) = requireNotNull(c.getSystemService(AlarmManager::class.java))
  private fun notifications(c: Context) = requireNotNull(c.getSystemService(NotificationManager::class.java))
  private fun exact(c: Context) = Build.VERSION.SDK_INT < 31 || alarms(c).canScheduleExactAlarms()
  private fun fullscreen(c: Context) = Build.VERSION.SDK_INT < 34 || notifications(c).canUseFullScreenIntent()
  private fun ringIntent(c: Context, token: String, at: Long) =
    Intent(c, BuddyBriefingAlarmReceiver::class.java).setAction(RING)
      .setData(Uri.parse("buddy-briefing-ring:$token:$at")).putExtra("token", token).putExtra("at", at)
  private fun ringPending(c: Context, token: String, at: Long) =
    PendingIntent.getBroadcast(c, ID, ringIntent(c, token, at), flags)
  private fun cancelPending(c: Context, token: String?, at: Long) {
    // Cancel the previous release's mutable-extras identity too.
    runCatching {
      PendingIntent.getBroadcast(c, ID, Intent(c, BuddyBriefingAlarmReceiver::class.java).setAction(RING),
        PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)?.let { alarms(c).cancel(it); it.cancel() }
    }
    if (token != null && at > 0) runCatching {
      PendingIntent.getBroadcast(c, ID, ringIntent(c, token, at),
        PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)?.let { alarms(c).cancel(it); it.cancel() }
    }
  }
  private fun snoozePending(c: Context, id: String, at: Long, create: Boolean): PendingIntent? =
    PendingIntent.getBroadcast(c, ID + 4, Intent(c, BuddyBriefingAlarmReceiver::class.java)
      .setAction(RESUME).setData(Uri.parse("buddy-briefing-snooze:$id:$at")).putExtra("id", id).putExtra("at", at),
      if (create) flags else PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)
  private fun cancelSnooze(c: Context, id: String?, at: Long) {
    if (id != null && at > 0) runCatching { snoozePending(c,id,at,false)?.let { alarms(c).cancel(it); it.cancel() } }
  }
  private fun channel(c: Context) {
    if (Build.VERSION.SDK_INT >= 26) notifications(c).createNotificationChannel(
      NotificationChannel(CHANNEL, "Buddy briefing alarms", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Ringing invitations for scheduled briefings"
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        enableVibration(true)
        setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
          AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
      })
  }
  private fun canNotify(c: Context): Boolean {
    channel(c)
    return notifications(c).areNotificationsEnabled() &&
      (Build.VERSION.SDK_INT < 26 || notifications(c).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
  }
  fun status(c: Context, owner: String): Map<String, Any> {
    val p = prefs(c)
    val matching = p.getString("owner", null) == owner
    val now = System.currentTimeMillis()
    if (matching && sessionOwner == owner && (!exact(c) || !canNotify(c) || !p.getBoolean("armed", false)))
      restore(c, now)
    return mapOf("supported" to (Build.VERSION.SDK_INT >= 26), "enabled" to (p.getString("owner", null) == owner),
      "exact" to exact(c), "notifications" to canNotify(c), "fullscreen" to fullscreen(c),
      "snoozeAt" to (p.getLong("snoozeAt",0).takeIf { matching && it > now && exact(c) && canNotify(c) && p.getLong("lease",0) > now } ?: 0L),
      "nextAt" to (p.getLong("nextAt", 0).takeIf {
        matching && p.getBoolean("armed", false) && p.getLong("lease", 0) > now && it > now && exact(c) && canNotify(c)
      } ?: 0L),
      "leaseExpired" to (matching && p.getLong("lease", 0) <= now),
      "lastOutcome" to (if (matching) p.getString("lastOutcome", "") ?: "" else ""),
      "audible" to (Build.VERSION.SDK_INT < 26 || notifications(c).getNotificationChannel(CHANNEL)?.sound != null))
  }
  fun permission(activity: Activity, kind: String) {
    check(unlocked(activity) && activity.hasWindowFocus())
    val uri = Uri.parse("package:" + activity.packageName)
    val intent = when (kind) {
      "exact" -> if (Build.VERSION.SDK_INT >= 31) Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, uri) else return
      "fullscreen" -> if (Build.VERSION.SDK_INT >= 34) Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, uri) else return
      "notifications" -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
      else -> error("Unknown permission")
    }
    activity.startActivity(intent)
  }
  private var answered: Map<String, Any>? = null
  private var answeredOwner: String? = null
  private var sessionOwner: String? = null
  fun clear(c: Context, owner: String? = null) {
    val p = prefs(c)
    if (owner != null && p.getString("owner", null) != owner) return
    val token = p.getString("token", null); val at = p.getLong("nextAt", 0)
    cancelSnooze(c,p.getString("activeId",null),p.getLong("snoozeAt",0))
    check(p.edit().clear().commit())
    answered = null; answeredOwner = null
    cancelPending(c, token, at)
    runCatching { notifications(c).cancel(ID) }
  }
  fun reconcile(c: Context, owner: String?) {
    sessionOwner = owner
    if (owner == null || prefs(c).getString("owner", null) != owner) clear(c)
    else restore(c, System.currentTimeMillis())
  }
  fun configure(c: Context, owner: String, times: List<String>, zone: String, optIn: Boolean): Map<String, Any> {
    val p = prefs(c)
    if (optIn) check(sessionOwner == owner)
    if (sessionOwner != owner || (!optIn && p.getString("owner", null) != owner)) return status(c, owner)
    check(Build.VERSION.SDK_INT >= 26)
    val now = System.currentTimeMillis()
    requireNotNull(nextBriefingOccurrence(times, zone, now))
    val same = p.getString("owner", null) == owner && p.getString("times", null) == times.sorted().joinToString(",") && p.getString("zone", null) == zone
    if (!same) {
      clear(c)
      check(p.edit().putString("owner", owner).putString("times", times.sorted().joinToString(","))
        .putString("zone", zone).putString("token", UUID.randomUUID().toString()).commit())
    }
    check(p.edit().putLong("lease", now + BRIEFING_LEASE_MS).commit())
    restore(c, now)
    return status(c, owner)
  }
  private fun arm(c: Context, token: String, at: Long, now: Long) {
    val p = prefs(c)
    check(p.edit().putBoolean("armed", false).commit())
    if (at <= now || at >= p.getLong("lease", 0) || !exact(c) || !canNotify(c)) {
      cancelPending(c, token, at)
      return
    }
    try {
      val launch = requireNotNull(c.packageManager.getLaunchIntentForPackage(c.packageName))
      val show = PendingIntent.getActivity(c, ID + 3, launch, flags)
      alarms(c).setAlarmClock(AlarmManager.AlarmClockInfo(at, show), ringPending(c, token, at))
      check(p.edit().putBoolean("armed", true).commit())
    } catch (_: Exception) {
      cancelPending(c, token, at)
      p.edit().putString("lastOutcome", "registration_failed").commit()
    }
  }
  private fun schedule(c: Context, now: Long) {
    val p = prefs(c)
    val token = p.getString("token", null) ?: return
    val oldAt = p.getLong("nextAt", 0)
    check(p.edit().remove("nextAt").remove("nextDate").remove("nextSlot").putBoolean("armed", false).commit())
    cancelPending(c, token, oldAt)
    if (Build.VERSION.SDK_INT < 26 || p.getLong("lease", 0) <= now) return
    val times = p.getString("times", null)?.split(",") ?: return
    val zone = p.getString("zone", null) ?: return
    // Never replay a slot already consumed when the wall clock moves backwards.
    val next = nextBriefingOccurrence(times, zone, maxOf(now, p.getLong("handledAt", 0))) ?: return
    if (next.at >= p.getLong("lease", 0)) return
    check(p.edit().putLong("nextAt", next.at).putString("nextDate", next.date).putString("nextSlot", next.slot).commit())
    arm(c, token, next.at, now)
  }
  private fun restore(c: Context, now: Long) {
    val p = prefs(c)
    val token = p.getString("token", null) ?: return
    val at = p.getLong("nextAt", 0)
    val id = p.getString("activeId", null)
    val due = p.getLong("snoozeAt", 0)
    if (id != null && due > 0) restoreSnooze(c, id, due, now)
    else if (id != null && !active(c,id)) dismiss(c,id)
    // Recovery is safe even after process death: the slot is consumed in persistent storage before posting.
    when (briefingDisposition(at, now, p.getLong("handledAt", 0))) {
      BriefingDisposition.FUTURE -> {
        cancelPending(c, token, at)
        arm(c, token, at, now)
      }
      BriefingDisposition.DUE, BriefingDisposition.EXPIRED -> consumeSlot(c, now, at)
      BriefingDisposition.INVALID -> schedule(c, now)
    }
  }
  private fun consumeSlot(c: Context, now: Long, at: Long) {
    val p = prefs(c)
    val disposition = briefingDisposition(at, now, p.getLong("handledAt", 0))
    if (disposition != BriefingDisposition.DUE && disposition != BriefingDisposition.EXPIRED) return
    val date = p.getString("nextDate", null); val slot = p.getString("nextSlot", null)
    val token = p.getString("token", null)
    check(p.edit().putLong("handledAt", at).remove("nextAt").remove("nextDate").remove("nextSlot")
      .putBoolean("armed", false).commit())
    cancelPending(c, token, at)
    var outcome = "missed"
    try {
      if (disposition == BriefingDisposition.DUE && date != null && slot != null && now < p.getLong("lease", 0) && exact(c) && canNotify(c)) {
        dismiss(c,p.getString("activeId",null))
        val id = UUID.randomUUID().toString()
        check(p.edit().putBoolean("snoozeUsed",false).putString("activeId", id).putLong("activeAt", at)
          .putLong("activeUntil", minOf(now + 120000L, at + BRIEFING_INVITATION_MS))
          .putString("activeDate", date).putString("activeSlot", slot).commit())
        try { post(c, id, at); outcome = "posted" }
        catch (_: Exception) { dismiss(c, id); outcome = "post_failed" }
      }
    } finally {
      p.edit().putString("lastOutcome", outcome).commit()
      schedule(c, now)
    }
  }
  private fun active(c: Context, id: String?): Boolean {
    val p = prefs(c); val now = System.currentTimeMillis()
    return id != null && id == p.getString("activeId", null) && now < p.getLong("lease", 0) &&
      currentBriefing(p.getLong("activeAt", 0), now) && now < p.getLong("activeUntil", 0) && exact(c) && canNotify(c)
  }
  fun validInvitation(c: Context, id: String?) = active(c, id)
  fun receive(c: Context, intent: Intent) {
    val p = prefs(c)
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
      AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> {
        if (intent.action != AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED) {
          if (p.getLong("snoozeAt",0) <= 0) dismiss(c, p.getString("activeId", null))
          answered = null; answeredOwner = null
        }
        if (p.getString("owner", null) != null) restore(c, System.currentTimeMillis())
      }
      DISMISS -> dismiss(c, intent.getStringExtra("id"))
      SNOOZE -> snooze(c,intent.getStringExtra("id"))
      RESUME -> {
        val now = System.currentTimeMillis()
        val id = intent.getStringExtra("id")
        val due = intent.getLongExtra("at",0)
        if (id == null || id != p.getString("activeId",null) || due <= 0 || due != p.getLong("snoozeAt",0)) return
        restoreSnooze(c, id, due, now)
      }
      RING -> {
        val now = System.currentTimeMillis()
        val at = intent.getLongExtra("at", 0)
        if (at <= 0 || at != p.getLong("nextAt", 0) || intent.getStringExtra("token") != p.getString("token", null)) return
        // Early or duplicated broadcasts cannot advance the schedule.
        if (now < at) { p.getString("token", null)?.let { arm(c, it, at, now) }; return }
        consumeSlot(c, now, at)
      }
    }
  }
  private fun post(c: Context, id: String, at: Long) {
    channel(c)
    val show = Intent(c, BuddyBriefingAlarmActivity::class.java).setData(Uri.parse("buddy-alarm:" + id)).putExtra("id", id)
    val open = PendingIntent.getActivity(c, ID + 1, show, flags)
    val dismiss = PendingIntent.getBroadcast(c, ID + 2, Intent(c, BuddyBriefingAlarmReceiver::class.java)
      .setAction(DISMISS).setData(Uri.parse("buddy-alarm:" + id)).putExtra("id", id), flags)
    val builder = Notification.Builder(c, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
      .setContentTitle("Buddy briefing").setContentText("Answer to listen and talk.")
      .setCategory(Notification.CATEGORY_ALARM).setVisibility(Notification.VISIBILITY_PRIVATE)
      .setContentIntent(open).setDeleteIntent(dismiss).setTimeoutAfter(minOf(120000L, at + BRIEFING_INVITATION_MS - System.currentTimeMillis()).coerceAtLeast(1))
      .setAutoCancel(false).addAction(Notification.Action.Builder(null, "Answer", open).build())
      .addAction(Notification.Action.Builder(null, "Dismiss", dismiss).build())
    if (!prefs(c).getBoolean("snoozeUsed",false)) {
      val snooze = PendingIntent.getBroadcast(c, ID + 5, Intent(c,BuddyBriefingAlarmReceiver::class.java)
        .setAction(SNOOZE).setData(Uri.parse("buddy-alarm-snooze:$id")).putExtra("id",id),flags)
      builder.addAction(Notification.Action.Builder(null,"Snooze 1 min",snooze).build())
    }
    if (fullscreen(c) && (notifications(c).getNotificationChannel(CHANNEL)?.importance ?: 0) >= NotificationManager.IMPORTANCE_HIGH) builder.setFullScreenIntent(open, true)
    notifications(c).notify(ID, builder.build().apply { this.flags = this.flags or Notification.FLAG_INSISTENT or Notification.FLAG_LOCAL_ONLY })
  }
  fun snooze(c: Context,id: String?): Boolean {
    if (!active(c,id) || id == null || !exact(c) || !canNotify(c)) return false
    val p = prefs(c)
    val due = briefingSnoozeAt(p.getLong("activeAt",0),System.currentTimeMillis(),p.getLong("lease",0),
      p.getLong("nextAt",0),p.getBoolean("snoozeUsed",false)) ?: return false
    check(p.edit().putLong("snoozeAt",due).putBoolean("snoozeUsed",true).putLong("activeUntil",0).commit())
    return try {
      armSnooze(c,id,due)
      check(p.edit().putString("lastOutcome","snoozed").commit())
      notifications(c).cancel(ID)
      true
    } catch (_: Exception) { dismiss(c,id); p.edit().putString("lastOutcome","registration_failed").commit(); false }
  }
  private fun armSnooze(c: Context, id: String, due: Long) {
    val launch = requireNotNull(c.packageManager.getLaunchIntentForPackage(c.packageName))
    val show = PendingIntent.getActivity(c, ID + 3, launch, flags)
    alarms(c).setAlarmClock(AlarmManager.AlarmClockInfo(due,show),requireNotNull(snoozePending(c,id,due,true)))
  }
  private fun restoreSnooze(c: Context, id: String, due: Long, now: Long) {
    val p = prefs(c)
    val original = p.getLong("activeAt",0)
    when (recoverBriefingSnooze(original,due,now,p.getLong("lease",0),p.getLong("nextAt",0),exact(c) && canNotify(c))) {
      BriefingDisposition.FUTURE -> {
        // An early broadcast or reboot must not consume a still-valid snooze.
        try { cancelSnooze(c,id,due); armSnooze(c,id,due) }
        catch (_: Exception) { dismiss(c,id); p.edit().putString("lastOutcome","registration_failed").commit() }
      }
      BriefingDisposition.DUE -> {
        cancelSnooze(c,id,due)
        val nextId = UUID.randomUUID().toString()
        check(p.edit().remove("snoozeAt").putString("activeId",nextId)
          .putLong("activeUntil",minOf(now+120000L,original+BRIEFING_INVITATION_MS)).commit())
        try { post(c,nextId,original); p.edit().putString("lastOutcome","posted").commit() }
        catch (_: Exception) { dismiss(c,nextId); p.edit().putString("lastOutcome","post_failed").commit() }
      }
      else -> { dismiss(c,id); p.edit().putString("lastOutcome","missed").commit() }
    }
  }
  fun dismiss(c: Context, id: String?) {
    val p = prefs(c)
    if (id == null || id != p.getString("activeId", null)) return
    cancelSnooze(c,id,p.getLong("snoozeAt",0))
    check(p.edit().remove("snoozeAt").remove("snoozeUsed").remove("activeId").remove("activeAt").remove("activeUntil").remove("activeDate").remove("activeSlot").putString("lastOutcome","dismissed").commit())
    runCatching { notifications(c).cancel(ID) }
  }
  fun silence(c: Context, id: String?) {
    if (active(c, id)) notifications(c).cancel(ID)
  }
  fun answer(activity: Activity, id: String?) {
    if (!unlocked(activity) || !active(activity, id)) return
    val p = prefs(activity)
    val date = p.getString("activeDate", null) ?: return
    val slot = p.getString("activeSlot", null) ?: return
    answeredOwner = p.getString("owner", null)
    answered = mapOf("id" to id!!, "at" to p.getLong("activeAt", 0), "date" to date, "slot" to slot)
    dismiss(activity, id)
    try {
      val launch = requireNotNull(activity.packageManager.getLaunchIntentForPackage(activity.packageName))
      activity.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    } catch (_: Exception) { answered = null; answeredOwner = null }
  }
  fun consume(c: Context, owner: String): Map<String, Any>? {
    if (!unlocked(c)) return null
    val item = answered ?: return null
    val valid = answeredOwner == owner && prefs(c).getString("owner", null) == owner &&
      currentBriefing(item["at"] as Long, System.currentTimeMillis())
    answered = null; answeredOwner = null
    return if (valid) item else null
  }
}

class BuddyBriefingAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    try { BriefingAlarm.receive(context, intent) } catch (_: Exception) { /* ordinary push remains independent */ }
  }
}

class BuddyBriefingAlarmActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var id: String? = null
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    id = intent.getStringExtra("id")
    if (!BriefingAlarm.validInvitation(this, id)) { finish(); return }
    if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
    val content = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
      setPadding(32, 32, 32, 32)
      addView(TextView(context).apply { text = "Buddy briefing"; textSize = 32f; gravity = Gravity.CENTER })
      addView(TextView(context).apply { text = "Answer to listen and talk. Unlock required."; textSize = 18f; gravity = Gravity.CENTER; setPadding(0, 24, 0, 24) })
      addView(Button(context).apply { text = "Answer"; setOnClickListener { accept() } })
      addView(Button(context).apply { text = "Snooze 1 min"; setOnClickListener { if (BriefingAlarm.snooze(this@BuddyBriefingAlarmActivity,this@BuddyBriefingAlarmActivity.id)) finish() } })
      addView(Button(context).apply { text = "Dismiss"; setOnClickListener { reject() } })
    }
    setContentView(content)
    handler.post(object : Runnable {
      override fun run() {
        if (!BriefingAlarm.validInvitation(this@BuddyBriefingAlarmActivity, id)) { finish(); return }
        handler.postDelayed(this, 1000L)
      }
    })
  }
  private fun accept() {
    if (!BriefingAlarm.validInvitation(this, id)) { finish(); return }
    BriefingAlarm.silence(this, id)
    if (unlocked(this)) { BriefingAlarm.answer(this, id); finish(); return }
    if (Build.VERSION.SDK_INT < 26) { reject(); return }
    getSystemService(KeyguardManager::class.java)?.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() { if (!isFinishing && !isDestroyed && unlocked(this@BuddyBriefingAlarmActivity)) BriefingAlarm.answer(this@BuddyBriefingAlarmActivity, id); finish() }
      override fun onDismissCancelled() { reject() }
      override fun onDismissError() { reject() }
    }) ?: reject()
  }
  private fun reject() { BriefingAlarm.dismiss(this, id); finish() }
  @Suppress("DEPRECATION")
  override fun onBackPressed() { reject() }
  override fun onDestroy() { handler.removeCallbacksAndMessages(null); super.onDestroy() }
}
