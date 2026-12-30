package com.mahapatraa.buddy.assistant

import android.app.Activity
import android.app.AlarmManager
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
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Local, explicitly opted-in one-shot alarms. No event title, OAuth token, audio or chat text
 * is stored for Calendar alarms. Standalone labels are kept only in private app storage and never in notifications. Generic ringing is independent of Firebase, network and the briefing schedule. */
internal object EventAlarm {
  private const val CHANNEL = "buddy_event_alarm"
  private const val RING = "buddy.event.RING"
  private const val DISMISS = "buddy.event.DISMISS"
  private const val SNOOZE = "buddy.event.SNOOZE"
  private const val NOTIFICATION_ID = 3820
  private const val MAX = 32
  private val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
  private data class Entry(val id: String, val eventId: String, val start: Long, val at: Long, val ringing: Boolean = false, val scheduled: Boolean = false, val label: String? = null) {
    val standalone get() = label != null
    fun json() = JSONObject().put("id", id).put("eventId", eventId).put("start", start).put("at", at).put("ringing", ringing).put("scheduled", scheduled).put("label", label ?: JSONObject.NULL)
    fun view() = mapOf<String, Any>("id" to id, "eventId" to eventId, "start" to start, "at" to at, "ringing" to ringing, "scheduled" to scheduled) + (label?.let { mapOf("label" to it) } ?: emptyMap())
  }
  private fun prefs(c: Context) = c.getSharedPreferences("buddy_event_alarms", Context.MODE_PRIVATE)
  private fun manager(c: Context) = requireNotNull(c.getSystemService(NotificationManager::class.java))
  private fun alarms(c: Context) = requireNotNull(c.getSystemService(AlarmManager::class.java))
  private fun exact(c: Context) = Build.VERSION.SDK_INT < 31 || alarms(c).canScheduleExactAlarms()
  private fun fullscreen(c: Context) = Build.VERSION.SDK_INT < 34 || manager(c).canUseFullScreenIntent()
  private fun channel(c: Context) {
    if (Build.VERSION.SDK_INT >= 26) manager(c).createNotificationChannel(
      NotificationChannel(CHANNEL, "Buddy reminders and Calendar alarms", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Calendar and standalone alarms you explicitly set"
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        enableVibration(true)
        setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
          AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
      })
  }
  private fun canNotify(c: Context): Boolean {
    channel(c)
    return manager(c).areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
      manager(c).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
  }
  private fun entries(c: Context): List<Entry> {
    val array = JSONArray(prefs(c).getString("entries", "[]") ?: "[]")
    return (0 until minOf(array.length(), MAX)).map { i ->
      val obj = array.getJSONObject(i)
      Entry(obj.getString("id"), obj.getString("eventId"), obj.getLong("start"), obj.getLong("at"), obj.optBoolean("ringing"), obj.optBoolean("scheduled"), if (obj.isNull("label")) null else obj.getString("label"))
    }
  }
  // Standalone IDs are approval/occurrence IDs. Keep cancellation/consumption
  // tombstones even after an entry leaves the active list; never rearm a replay.
  private fun consumed(c: Context, now: Long): Map<String, Long> {
    val obj = JSONObject(prefs(c).getString("consumed", "{}") ?: "{}")
    return obj.keys().asSequence().map { it to obj.getLong(it) }.filter { it.second > now }.toMap()
  }
  private fun save(c: Context, entries: List<Entry>, removed: List<Entry> = emptyList(), outcome: String? = null) {
    val now = System.currentTimeMillis()
    val history = consumed(c, now).toMutableMap()
    removed.filter { it.standalone }.forEach { history[it.eventId] = maxOf(now, it.at) + STANDALONE_TOMBSTONE_MS }
    val editor = prefs(c).edit().putString("entries", JSONArray(entries.map { it.json() }).toString())
      .putString("consumed", JSONObject(history).toString())
    if (outcome != null) editor.putString("lastOutcome",outcome).putLong("lastOutcomeAt",now)
    check(editor.commit())
  }
  private fun outcome(c: Context, value: String) {
    prefs(c).edit().putString("lastOutcome",value).putLong("lastOutcomeAt",System.currentTimeMillis()).commit()
  }
  private fun alarmIntent(c: Context, id: String, action: String, at: Long) =
    Intent(c, BuddyEventAlarmReceiver::class.java).setAction(action)
      .setData(Uri.parse(eventAlarmIdentity(id, at))).putExtra("id", id).putExtra("at", at)
  private fun pending(c: Context, id: String, action: String, at: Long): PendingIntent =
    PendingIntent.getBroadcast(c, 0, alarmIntent(c, id, action, at), flags)
  private fun cancelRegistration(c: Context, item: Entry) {
    // Cancel legacy registrations without creating or updating any PendingIntent.
    for (intent in listOf(alarmIntent(c, item.id, RING, item.at),
      Intent(c, BuddyEventAlarmReceiver::class.java).setAction(RING).setData(Uri.parse("buddy-event-alarm:" + item.id)))) {
      runCatching {
        PendingIntent.getBroadcast(c, 0, intent, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)
          ?.let { alarms(c).cancel(it); it.cancel() }
      }
    }
  }
  private fun stop(c: Context, item: Entry) {
    cancelRegistration(c, item)
    runCatching { manager(c).cancel(item.id, NOTIFICATION_ID) }
  }
  private fun schedule(c: Context, item: Entry) {
    val launch = requireNotNull(c.packageManager.getLaunchIntentForPackage(c.packageName))
    val show = PendingIntent.getActivity(c, 3821, launch, flags)
    alarms(c).setAlarmClock(AlarmManager.AlarmClockInfo(item.at, show), pending(c, item.id, RING, item.at))
  }
  fun clear(c: Context, owner: String? = null) {
    if (owner != null && prefs(c).getString("owner", null) != owner) return
    val old = entries(c)
    check(prefs(c).edit().clear().commit())
    old.forEach { try { stop(c, it) } catch (_: Exception) { /* records are already invalidated */ } }
  }
  fun clearCalendar(c: Context, owner: String) {
    check(sessionOwner == owner && unlocked(c))
    if (prefs(c).getString("owner", null) != owner) return
    val old = entries(c)
    save(c, old.filter { it.standalone })
    old.filterNot { it.standalone }.forEach { stop(c, it) }
  }
  private var sessionOwner: String? = null
  fun reconcile(c: Context, owner: String?) {
    sessionOwner = owner
    if (owner == null || prefs(c).getString("owner", null) != owner) clear(c)
    else restore(c)
  }
  private fun replace(c: Context, item: Entry) = save(c, entries(c).map { if (it.id == item.id) item else it })
  private fun restore(c: Context) {
    val now = System.currentTimeMillis()
    val old = entries(c)
    val activeTags = runCatching { manager(c).activeNotifications.filter { it.id == NOTIFICATION_ID }.map { it.tag }.toSet() }.getOrNull()
    val allowed = exact(c) && canNotify(c)
    val keep = old.filter {
      if (it.ringing) allowed && eventAlarmRinging(it.at, now) && (activeTags == null || it.id in activeTags)
      else it.at > now || eventAlarmRinging(it.at, now)
    }
    val removed = old.filter { it !in keep }
    if (removed.isNotEmpty()) save(c, keep, removed, if (removed.any { !it.ringing }) "missed" else if (!allowed) "blocked" else "ended")
    removed.forEach { stop(c, it) }
    keep.filterNot { it.ringing }.forEach { item ->
      cancelRegistration(c, item)
      replace(c, item.copy(scheduled = false))
      if (allowed) try {
        if (item.at <= now) receive(c, Intent().setAction(RING).putExtra("id", item.id).putExtra("at", item.at))
        else { schedule(c, item); replace(c, item.copy(scheduled = true)) }
      } catch (_: Exception) { cancelRegistration(c, item); outcome(c,"registration_failed") }
    }
  }
  /** Read only; unlike foreground status this never repairs or registers alarms. */
  fun privatePending(c: Context, owner: String, wake: String): List<PrivateLocalItem> {
    check(sessionOwner == owner && HandsFreeWake.session?.let { it.owner == owner && it.token == wake && it.until > android.os.SystemClock.elapsedRealtime() } == true)
    if (prefs(c).getString("owner", null) != owner) return emptyList()
    return entries(c).filter { it.at > System.currentTimeMillis() && !it.ringing }.sortedBy { it.at }
      .map { PrivateLocalItem((it.label ?: "Calendar alarm") + if (!it.scheduled || !exact(c)) " (not registered)" else "", it.at) }
  }
  fun status(c: Context, owner: String): Map<String, Any> {
    val matching = sessionOwner == owner && unlocked(c) && prefs(c).getString("owner", null) == owner
    val allowed = canNotify(c)
    val now = System.currentTimeMillis()
    // Refresh can repair a failed registration without depending on a network request.
    if (matching && (!exact(c) || !allowed ||
      entries(c).any { (it.ringing && !eventAlarmRinging(it.at, now)) || (!it.ringing && (!it.scheduled || it.at <= now)) }))
      restore(c)
    val list = if (matching) entries(c).filter { if (it.ringing) eventAlarmRinging(it.at, now) else it.at > now || eventAlarmRinging(it.at, now) } else emptyList()
    return mapOf("supported" to (Build.VERSION.SDK_INT >= 26), "exact" to exact(c), "notifications" to allowed,
      "lastOutcome" to (if (matching) prefs(c).getString("lastOutcome","") ?: "" else ""),
      "lastOutcomeAt" to (if (matching) prefs(c).getLong("lastOutcomeAt",0) else 0L),
      "fullscreen" to fullscreen(c), "audible" to (Build.VERSION.SDK_INT < 26 || manager(c).getNotificationChannel(CHANNEL)?.sound != null),
      "items" to list.sortedBy { it.at }.map { it.copy(scheduled = it.scheduled && it.at > now && exact(c) && allowed).view() })
  }
  fun add(c: Context, owner: String, eventId: String, start: Long, at: Long): Map<String, Any> {
    check(Build.VERSION.SDK_INT >= 26 && unlocked(c) && sessionOwner == owner && exact(c) && canNotify(c))
    require(!eventId.startsWith(STANDALONE_ALARM_PREFIX))
    return addAuthorized(c, owner, eventId, start, at)
  }
  fun addStandalone(c: Context, owner: String, id: String, label: String, at: Long): Map<String, Any> {
    check(Build.VERSION.SDK_INT >= 26 && unlocked(c) && sessionOwner == owner && exact(c) && canNotify(c))
    check(manager(c).getNotificationChannel(CHANNEL)?.sound != null)
    require(runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false))
    require(validStandaloneAlarm(label, at, System.currentTimeMillis()))
    return addAuthorized(c, owner, STANDALONE_ALARM_PREFIX + id, at, at, label)
  }
  // Only the live native voice service can use this path. Never exposed over the JS bridge.
  fun voiceReady(c: Context, owner: String): Boolean = runCatching {
    sessionOwner == owner && exact(c) && canNotify(c) &&
      manager(c).getNotificationChannel(CHANNEL)?.sound != null &&
      (prefs(c).getString("owner", null) != owner || entries(c).count { it.at > System.currentTimeMillis() || it.ringing } < MAX)
  }.getOrDefault(false)
  fun addFromVoice(c: Context, owner: String, wakeToken: String, eventId: String, start: Long, at: Long) {
    val session = HandsFreeWake.session
    check(session != null && session.owner == owner && session.token == wakeToken &&
      android.os.SystemClock.elapsedRealtime() < session.until &&
      PublicVoicePolicy.hasScope(session.publicVoice?.scopes ?: 0, PublicVoicePolicy.CALENDAR) && voiceReady(c, owner))
    require(!eventId.startsWith(STANDALONE_ALARM_PREFIX))
    addAuthorized(c, owner, eventId, start, at)
  }
  fun addStandaloneFromVoice(c: Context, owner: String, wakeToken: String, id: String, label: String, at: Long) {
    val session = HandsFreeWake.session
    check(session != null && session.owner == owner && session.token == wakeToken &&
      android.os.SystemClock.elapsedRealtime() < session.until &&
      PublicVoicePolicy.hasScope(session.publicVoice?.scopes ?: 0, PublicVoicePolicy.REMINDER) && voiceReady(c, owner))
    require(runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false))
    require(validStandaloneAlarm(label, at, System.currentTimeMillis()))
    val key = STANDALONE_ALARM_PREFIX + id
    addAuthorized(c, owner, key, at, at, label)
    check(entries(c).any { it.eventId == key && it.label == label && it.at == at && it.scheduled })
  }
  private fun addAuthorized(c: Context, owner: String, eventId: String, start: Long, at: Long, label: String? = null): Map<String, Any> {
    require(owner.isNotBlank() && eventId.isNotBlank() && eventId.length <= 1024 && validEventAlarm(start, at, System.currentTimeMillis()))
    if (prefs(c).getString("owner", null) != owner) clear(c) else restore(c)
    val old = entries(c)
    val previous = old.find { it.eventId == eventId }
    // Repeated delivery of an already-approved occurrence returns its actual
    // registration; never replace a ringing/snoozed standalone reminder.
    if (label != null) {
      val now = System.currentTimeMillis()
      val history = consumed(c,now)
      check(eventId !in history) { "Alarm occurrence was already consumed or cancelled." }
      if (previous != null) {
        check(previous.label == label)
        return status(c, owner)
      }
      check(standaloneHistoryAvailable(history.size, old.count { it.standalone })) { "Alarm history is full. Try again after earlier occurrences expire." }
    } else if (previous != null && previous.start == start && previous.at == at) return status(c,owner)
    check(previous == null || !previous.ringing)
    check(old.size < MAX || previous != null)
    val item = Entry(UUID.randomUUID().toString(), eventId, start, at, label = label)
    val next = old.filterNot { it.eventId == eventId } + item
    check(prefs(c).edit().putString("owner", owner).commit())
    save(c, next)
    try { schedule(c, item); replace(c, item.copy(scheduled = true)) }
    catch (e: Exception) { cancelRegistration(c, item); save(c, old); throw e }
    previous?.let { stop(c, it) }
    return status(c, owner)
  }
  fun cancel(c: Context, owner: String, id: String): Map<String, Any> {
    check(sessionOwner == owner && unlocked(c) && prefs(c).getString("owner", null) == owner)
    remove(c, id)
    return status(c, owner)
  }
  private fun remove(c: Context, id: String) {
    val old = entries(c)
    if (old.none { it.id == id }) return
    val removed = old.filter { it.id == id }
    save(c, old.filterNot { it.id == id },removed,"dismissed")
    removed.forEach { stop(c, it) }
  }
  private fun active(c: Context, id: String?): Entry? = entries(c).firstOrNull {
    it.id == id && it.ringing && eventAlarmRinging(it.at, System.currentTimeMillis()) && exact(c) && canNotify(c)
  }
  fun valid(c: Context, id: String?, at: Long) = active(c, id)?.at == at
  fun canSnooze(c: Context, id: String?) = active(c, id)?.let { alarmSnooze(it.standalone, it.start, System.currentTimeMillis()) != null } == true
  fun standalone(c: Context, id: String?) = active(c, id)?.standalone == true
  fun dismiss(c: Context, id: String?) { if (active(c, id) != null && id != null) remove(c, id) }
  fun snooze(c: Context, id: String?) {
    val current = active(c, id) ?: return
    val next = alarmSnooze(current.standalone, current.start, System.currentTimeMillis()) ?: return
    if (!exact(c) || !canNotify(c)) return
    val old = entries(c)
    val item = current.copy(start = if (current.standalone) next else current.start, at = next, ringing = false, scheduled = false)
    save(c, old.map { if (it.id == item.id) item else it })
    try { schedule(c, item); replace(c, item.copy(scheduled = true)) }
    catch (_: Exception) { cancelRegistration(c, item); save(c, old); return }
    manager(c).cancel(item.id, NOTIFICATION_ID)
    outcome(c,"snoozed")
  }
  fun receive(c: Context, intent: Intent) {
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
      AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> restore(c)
      DISMISS -> { val item = active(c, intent.getStringExtra("id")); if (item != null && item.at == intent.getLongExtra("at", 0)) dismiss(c, item.id) }
      SNOOZE -> { val item = active(c, intent.getStringExtra("id")); if (item != null && item.at == intent.getLongExtra("at", 0)) snooze(c, item.id) }
      RING -> {
        val id = intent.getStringExtra("id")
        val item = entries(c).firstOrNull { it.id == id && !it.ringing && it.at == intent.getLongExtra("at", 0) } ?: return
        val now = System.currentTimeMillis()
        if (now < item.at) { // Preserve the exact same occurrence.
          if (!exact(c) || !canNotify(c)) { replace(c, item.copy(scheduled = false)); outcome(c,"blocked"); return }
          try { schedule(c, item); replace(c, item.copy(scheduled = true)) }
          catch (_: Exception) { replace(c, item.copy(scheduled = false)) }
          return
        }
        if (!eventAlarmRinging(item.at, now)) { remove(c, item.id); outcome(c,"missed"); return }
        if (!exact(c) || !canNotify(c)) { replace(c, item.copy(scheduled = false)); outcome(c,"blocked"); return }
        val ringing = item.copy(ringing = true, scheduled = false)
        save(c, entries(c).map { if (it.id == item.id) ringing else it })
        try { post(c, ringing); outcome(c,"posted") }
        catch (_: Exception) { remove(c,item.id); outcome(c,"post_failed") }
      }
    }
  }
  private fun post(c: Context, item: Entry) {
    val intent = Intent(c, BuddyEventAlarmActivity::class.java).setData(Uri.parse("buddy-event-alarm:" + item.id + ":" + item.at)).putExtra("id", item.id).putExtra("at", item.at)
    val open = PendingIntent.getActivity(c, 0, intent, flags)
    val dismiss = pending(c, item.id, DISMISS, item.at)
    val builder = Notification.Builder(c, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
      .setContentTitle(if (item.standalone) "Buddy reminder" else "Buddy Calendar reminder").setContentText("Unlock and open Buddy for details.")
      .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_ALARM)
      .setContentIntent(open).setDeleteIntent(dismiss).setTimeoutAfter((item.at + EVENT_ALARM_GRACE_MS - System.currentTimeMillis()).coerceAtLeast(1))
      .setAutoCancel(false).addAction(Notification.Action.Builder(null, "Dismiss", dismiss).build())
    if (canSnooze(c, item.id)) builder.addAction(Notification.Action.Builder(null, "Snooze 5 min", pending(c, item.id, SNOOZE, item.at)).build())
    if (fullscreen(c) && (manager(c).getNotificationChannel(CHANNEL)?.importance ?: 0) >= NotificationManager.IMPORTANCE_HIGH) builder.setFullScreenIntent(open, true)
    manager(c).notify(item.id, NOTIFICATION_ID, builder.build().apply { this.flags = this.flags or Notification.FLAG_INSISTENT or Notification.FLAG_LOCAL_ONLY })
  }
}

class BuddyEventAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    try { EventAlarm.receive(context, intent) } catch (_: Exception) { /* Google Calendar reminder remains independent. */ }
  }
}

class BuddyEventAlarmActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var alarmId: String? = null
  private var alarmAt = 0L
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    alarmId = intent.getStringExtra("id")
    alarmAt = intent.getLongExtra("at", 0)
    if (!EventAlarm.valid(this, alarmId, alarmAt)) { finish(); return }
    if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
    setContentView(LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setPadding(32, 32, 32, 32)
      addView(TextView(context).apply { text = if (EventAlarm.standalone(context, alarmId)) "Buddy reminder" else "Buddy Calendar reminder"; textSize = 30f; gravity = Gravity.CENTER })
      addView(TextView(context).apply { text = "Unlock and open Buddy for details."; textSize = 18f; gravity = Gravity.CENTER; setPadding(0, 24, 0, 24) })
      if (EventAlarm.canSnooze(context, alarmId)) addView(Button(context).apply {
        text = "Snooze 5 minutes"; setOnClickListener { if (EventAlarm.valid(context, alarmId, alarmAt)) EventAlarm.snooze(context, alarmId); if (!EventAlarm.valid(context, alarmId, alarmAt)) finish() }
      })
      addView(Button(context).apply {
        text = "Open Buddy"
        setOnClickListener {
          if (EventAlarm.valid(context, alarmId, alarmAt)) packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
          finish()
        }
      })
      addView(Button(context).apply { text = "Dismiss"; setOnClickListener { reject() } })
    })
    handler.post(object : Runnable {
      override fun run() {
        if (!EventAlarm.valid(this@BuddyEventAlarmActivity, alarmId, alarmAt)) { finish(); return }
        handler.postDelayed(this, 1000L)
      }
    })
  }
  private fun reject() { if (EventAlarm.valid(this, alarmId, alarmAt)) EventAlarm.dismiss(this, alarmId); finish() }
  @Suppress("DEPRECATION")
  override fun onBackPressed() { reject() }
  override fun onDestroy() { handler.removeCallbacksAndMessages(null); super.onDestroy() }
}
