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

/** Local, explicitly opted-in alarms. No event title, OAuth token, audio or chat text
 * is stored for Calendar alarms. Standalone labels are kept only in private app storage and never in notifications. Generic ringing is independent of Firebase, network and the briefing schedule. */
internal object EventAlarm {
  private const val CHANNEL = "buddy_event_alarm"
  private const val RING = "buddy.event.RING"
  private const val DISMISS = "buddy.event.DISMISS"
  private const val SNOOZE = "buddy.event.SNOOZE"
  private const val NOTIFICATION_ID = 3820
  private const val MAX = 32
  private val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
  private data class Entry(val id: String, val eventId: String, val start: Long, val at: Long,
    val ringing: Boolean = false, val scheduled: Boolean = false, val label: String? = null,
    val recurrence: RecurringAlarmRule? = null, val nextAt: Long? = null,
    val connectionId: String? = null, val leadMs: Long? = null) {
    val standalone get() = label != null
    fun json() = JSONObject().put("id", id).put("eventId", eventId).put("start", start).put("at", at)
      .put("ringing", ringing).put("scheduled", scheduled).put("label", label ?: JSONObject.NULL)
      .put("recurrence", recurrence?.let { JSONObject().put("zone",it.zone).put("time",it.time).put("days",JSONArray(it.days)) } ?: JSONObject.NULL)
      .put("nextAt",nextAt ?: JSONObject.NULL).put("connectionId",connectionId ?: JSONObject.NULL).put("leadMs",leadMs ?: JSONObject.NULL)
    fun view() = mapOf<String, Any>("id" to id, "eventId" to eventId, "start" to start, "at" to at, "ringing" to ringing, "scheduled" to scheduled) +
      (label?.let { mapOf("label" to it) } ?: emptyMap()) +
      (recurrence?.let { mapOf("recurrence" to mapOf("zone" to it.zone,"time" to it.time,"days" to it.days)) } ?: emptyMap()) +
      (nextAt?.let { mapOf("nextAt" to it) } ?: emptyMap()) +
      (connectionId?.let { mapOf("connectionId" to it) } ?: emptyMap())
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
      Entry(obj.getString("id"), obj.getString("eventId"), obj.getLong("start"), obj.getLong("at"), obj.optBoolean("ringing"), obj.optBoolean("scheduled"), if (obj.isNull("label")) null else obj.getString("label"),
        obj.optJSONObject("recurrence")?.let { rule -> RecurringAlarmRule(rule.getString("zone"),rule.getString("time"),
          rule.getJSONArray("days").let { days -> (0 until days.length()).map { days.getInt(it) } }) },
        if (obj.isNull("nextAt")) null else obj.getLong("nextAt"),
        if (obj.isNull("connectionId")) null else obj.getString("connectionId"),
        if (obj.isNull("leadMs")) null else obj.getLong("leadMs"))
    }
  }
  // Standalone IDs are approval/occurrence IDs. Keep cancellation/consumption
  // tombstones even after an entry leaves the active list; never rearm a replay.
  private fun consumed(c: Context, now: Long): Map<String, Long> {
    val obj = JSONObject(prefs(c).getString("consumed", "{}") ?: "{}")
    return obj.keys().asSequence().map { it to obj.getLong(it) }.filter { it.second > now }.toMap()
  }
  private var watchVersion=0L
  fun watchRevision()=watchVersion
  private fun save(c: Context, entries: List<Entry>, removed: List<Entry> = emptyList(), outcome: String? = null) {
    val now = System.currentTimeMillis()
    val history = consumed(c, now).toMutableMap()
    removed.filter { it.standalone }.forEach { history[it.eventId] = maxOf(now, it.at) + STANDALONE_TOMBSTONE_MS }
    val editor = prefs(c).edit().putString("entries", JSONArray(entries.map { it.json() }).toString())
      .putString("consumed", JSONObject(history).toString())
    if (outcome != null) editor.putString("lastOutcome",outcome).putLong("lastOutcomeAt",now)
    check(editor.commit())
    watchVersion++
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
      Intent(c, BuddyEventAlarmReceiver::class.java).setAction(RING).setData(Uri.parse("buddy-event-alarm:" + item.id))) + listOfNotNull(item.nextAt?.let { alarmIntent(c,item.id,RING,it) })) {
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
    CalendarAlarmWatch.clear(c)
    check(prefs(c).edit().clear().commit())
    watchVersion++
    old.forEach { try { stop(c, it) } catch (_: Exception) { /* records are already invalidated */ } }
  }
  fun clearCalendar(c: Context, owner: String) {
    check(sessionOwner == owner && unlocked(c))
    if (prefs(c).getString("owner", null) != owner) return
    val old = entries(c)
    CalendarAlarmWatch.clear(c)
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
  private fun scheduleSaved(c: Context, item: Entry) {
    if (!exact(c) || !canNotify(c)) return
    if (item.ringing) {
      item.nextAt?.let { schedule(c,item.copy(at=it)) }
    } else {
      if (item.at <= System.currentTimeMillis()) {
        receive(c, Intent().setAction(RING).putExtra("id",item.id).putExtra("at",item.at))
      } else {
        schedule(c,item)
        replace(c,item.copy(scheduled=true))
        item.nextAt?.let { schedule(c,item.copy(at=it)) }
      }
    }
  }
  // Persist the replacement before cancelling the old registration. A stale
  // PendingIntent for the consumed occurrence cannot match the new timestamp.
  private fun finishOccurrence(c: Context, item: Entry, reason: String) {
    val rule = item.recurrence
    if (rule == null) { remove(c,item.id); outcome(c,reason); return }
    val next = recurringAdvance(rule,item.start,item.at,item.nextAt,System.currentTimeMillis())
    val replacement = item.copy(start=next,at=next,ringing=false,scheduled=false,nextAt=null)
    replace(c,replacement)
    stop(c,item)
    outcome(c,reason)
    try { scheduleSaved(c,replacement) } catch (_: Exception) { outcome(c,"registration_failed") }
  }
  private fun restore(c: Context) {
    val now = System.currentTimeMillis()
    val activeTags = runCatching { manager(c).activeNotifications.filter { it.id == NOTIFICATION_ID }.map { it.tag }.toSet() }.getOrNull()
    val allowed = exact(c) && canNotify(c)
    for (item in entries(c)) {
      if (item.ringing && (!allowed || !eventAlarmRinging(item.at,now) || (activeTags != null && item.id !in activeTags))) {
        finishOccurrence(c,item,if (!allowed) "blocked" else "ended")
      } else if (!item.ringing && item.at <= now && !eventAlarmRinging(item.at,now)) {
        finishOccurrence(c,item,"missed")
      } else {
        if (!item.ringing) {
          cancelRegistration(c,item)
          replace(c,item.copy(scheduled=false))
        }
        try { scheduleSaved(c,item) } catch (_: Exception) { outcome(c,"registration_failed") }
      }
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
      entries(c).any { (it.ringing && (!eventAlarmRinging(it.at, now) || it.nextAt != null)) || (!it.ringing && (!it.scheduled || it.at <= now || it.nextAt != null)) }))
      restore(c)
    val list = if (matching) entries(c).filter { if (it.ringing) eventAlarmRinging(it.at, now) else it.at > now || eventAlarmRinging(it.at, now) } else emptyList()
    return mapOf("supported" to (Build.VERSION.SDK_INT >= 26), "exact" to exact(c), "notifications" to allowed,
      "lastOutcome" to (if (matching) prefs(c).getString("lastOutcome","") ?: "" else ""),
      "lastOutcomeAt" to (if (matching) prefs(c).getLong("lastOutcomeAt",0) else 0L),
      "fullscreen" to fullscreen(c), "audible" to (Build.VERSION.SDK_INT < 26 || manager(c).getNotificationChannel(CHANNEL)?.sound != null),
      "backgroundWatch" to (if(matching) CalendarAlarmWatch.status(c,owner) else mapOf("enabled" to false,"expiresAt" to 0L,"lastCheckedAt" to 0L,"scheduled" to false)),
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
  fun addRecurring(c: Context, owner: String, id: String, label: String, at: Long, rule: RecurringAlarmRule): Map<String, Any> {
    check(Build.VERSION.SDK_INT >= 26 && unlocked(c) && sessionOwner == owner && exact(c) && canNotify(c))
    check(manager(c).getNotificationChannel(CHANNEL)?.sound != null)
    require(runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false))
    require(validStandaloneAlarm(label,at,System.currentTimeMillis()) && nextRecurringAlarm(rule,at-1) == at)
    return addAuthorized(c,owner,STANDALONE_ALARM_PREFIX+id,at,at,label,rule)
  }
  fun addFollowing(c: Context, owner: String, eventId: String, start: Long, at: Long, connection: String): Map<String, Any> {
    check(Build.VERSION.SDK_INT >= 26 && unlocked(c) && sessionOwner == owner && exact(c) && canNotify(c))
    require(!eventId.startsWith(STANDALONE_ALARM_PREFIX) && !eventId.startsWith("buddy-test:"))
    require(runCatching { UUID.fromString(connection).toString() == connection }.getOrDefault(false))
    return addAuthorized(c,owner,eventId,start,at,connectionId=connection,leadMs=start-at)
  }
  fun reconcileCalendar(c: Context, owner: String, id: String, start: Long, at: Long, connection: String,
    state: String, nextStart: Long?): Boolean {
    check(sessionOwner == owner && unlocked(c))
    watchVersion++
    return reconcileCalendarRecord(c,owner,id,start,at,connection,state,nextStart)
  }
  fun watchSnapshot(c:Context,owner:String):List<WatchedCalendarAlarm>{
    if(prefs(c).getString("owner",null)!=owner)return emptyList()
    return entries(c).filter{!it.standalone && it.connectionId!=null}.map{WatchedCalendarAlarm(it.id,it.eventId,it.connectionId!!,it.start,it.at)}
  }
  fun configureWatch(c:Context,owner:String,enabled:Boolean) {
    check(sessionOwner==owner && unlocked(c) && prefs(c).getString("owner",null)==owner)
    CalendarAlarmWatch.setConsent(c,owner,enabled)
  }
  fun grantWatch(c:Context,owner:String,origin:String,connection:String,ids:List<String>,token:String,expiry:Long){
    check(sessionOwner==owner && unlocked(c) && prefs(c).getString("owner",null)==owner)
    CalendarAlarmWatch.configure(c,owner,origin,connection,ids,token,expiry)
  }
  fun applyWatched(c:Context,owner:String,snapshot:WatchedCalendarAlarm,state:String,nextStart:Long?):Boolean {
    // Called only by the native job after matching the current encrypted grant.
    if(!CalendarAlarmWatch.consent(c,owner))return false
    return reconcileCalendarRecord(c,owner,snapshot.id,snapshot.start,snapshot.at,snapshot.connection,state,nextStart)
  }
  private fun reconcileCalendarRecord(c:Context,owner:String,id:String,start:Long,at:Long,connection:String,state:String,nextStart:Long?):Boolean {
    if (prefs(c).getString("owner",null) != owner) return false
    val item = entries(c).find { it.id == id } ?: return false
    if (!matchingCalendarAlarm(item.connectionId,connection,item.start,start,item.at,at,item.standalone)) return false
    val lead = item.leadMs ?: return false
    if (state == "cancelled" || state == "untimed" || state == "connection_changed") {
      remove(c,id); outcome(c,"calendar_"+state); return true
    }
    if (state != "timed" || nextStart == null || nextStart == start) return false
    val nextAt = nextStart-lead
    if (!validEventAlarm(nextStart,nextAt,System.currentTimeMillis())) {
      remove(c,id); outcome(c,"calendar_outside_window"); return true
    }
    val replacement = item.copy(id=UUID.randomUUID().toString(),start=nextStart,at=nextAt,ringing=false,scheduled=false)
    save(c,entries(c).map { if (it.id == id) replacement else it })
    stop(c,item)
    outcome(c,"calendar_rescheduled")
    try { scheduleSaved(c,replacement) } catch (_: Exception) { outcome(c,"registration_failed") }
    return true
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
  fun addStandaloneFromVoice(c: Context, owner: String, wakeToken: String, id: String, label: String, at: Long, recurrence:RecurringAlarmRule?=null) {
    val session = HandsFreeWake.session
    check(session != null && session.owner == owner && session.token == wakeToken &&
      android.os.SystemClock.elapsedRealtime() < session.until &&
      PublicVoicePolicy.hasScope(session.publicVoice?.scopes ?: 0, PublicVoicePolicy.REMINDER) && voiceReady(c, owner))
    require(runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false))
    require(validStandaloneAlarm(label, at, System.currentTimeMillis()))
    val key = STANDALONE_ALARM_PREFIX + id
    require(recurrence==null || nextRecurringAlarm(recurrence,at-1)==at)
    addAuthorized(c, owner, key, at, at, label,recurrence)
    check(entries(c).any { it.eventId == key && it.label == label && it.at == at && it.scheduled && it.recurrence==recurrence })
  }
  private fun addAuthorized(c: Context, owner: String, eventId: String, start: Long, at: Long, label: String? = null, recurrence: RecurringAlarmRule? = null, connectionId: String? = null, leadMs: Long? = null): Map<String, Any> {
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
        check(previous.label == label && previous.recurrence == recurrence)
        return status(c, owner)
      }
      check(old.none{it.standalone && equivalentStandaloneAlarm(label,start,recurrence,it.label,it.start,it.recurrence)}){"An equivalent standalone alarm already exists."}
      check(standaloneHistoryAvailable(history.size, old.count { it.standalone })) { "Alarm history is full. Try again after earlier occurrences expire." }
    } else if (previous != null && previous.start == start && previous.at == at && previous.connectionId == connectionId) return status(c,owner)
    check(previous == null || !previous.ringing)
    check(old.size < MAX || previous != null)
    val item = Entry(UUID.randomUUID().toString(), eventId, start, at, label = label, recurrence=recurrence, connectionId=connectionId,leadMs=leadMs)
    val next = old.filterNot { it.eventId == eventId } + item
    check(prefs(c).edit().putString("owner", owner).commit())
    save(c, next)
    try { schedule(c, item); replace(c, item.copy(scheduled = true)) }
    catch (e: Exception) { cancelRegistration(c, item); save(c, old); throw e }
    previous?.let { stop(c, it) }
    return status(c, owner)
  }
  private fun recurringSnapshot(c:Context,owner:String,id:String,start:Long,at:Long):Entry {
    check(sessionOwner==owner && unlocked(c) && prefs(c).getString("owner",null)==owner)
    return requireNotNull(entries(c).find{matchingRecurringAlarm(it.id,id,it.start,start,it.at,at,it.standalone,it.recurrence!=null)})
  }
  fun previewRecurringEdit(c:Context,owner:String,id:String,start:Long,at:Long,time:String,days:List<Int>):Long {
    val old=recurringSnapshot(c,owner,id,start,at)
    val rule=RecurringAlarmRule(old.recurrence!!.zone,time,days)
    return nextRecurringAlarm(rule,System.currentTimeMillis()+5000)
  }
  fun editRecurring(c:Context,owner:String,id:String,start:Long,at:Long,time:String,days:List<Int>,first:Long):Map<String,Any>{
    val old=recurringSnapshot(c,owner,id,start,at)
    val rule=RecurringAlarmRule(old.recurrence!!.zone,time,days)
    replaceRecurring(c,old,rule,first)
    return status(c,owner)
  }
  private fun replaceRecurring(c:Context,old:Entry,rule:RecurringAlarmRule,first:Long):Entry {
    check(old.recurrence?.zone==rule.zone)
    check(exact(c) && canNotify(c) && manager(c).getNotificationChannel(CHANNEL)?.sound!=null)
    require(validStandaloneAlarm(old.label!!,first,System.currentTimeMillis()) && nextRecurringAlarm(rule,first-1)==first)
    check(first==nextRecurringAlarm(rule,System.currentTimeMillis()+1000))
    if(rule==old.recurrence)return old
    check(entries(c).none{it.id!=old.id && it.label.equals(old.label,ignoreCase=true) && it.recurrence==rule})
    val replacement=old.copy(id=UUID.randomUUID().toString(),start=first,at=first,ringing=false,scheduled=false,recurrence=rule,nextAt=null)
    val original=entries(c)
    save(c,original.map{if(it.id==old.id)replacement else it})
    try{schedule(c,replacement);replace(c,replacement.copy(scheduled=true))}
    catch(e:Exception){cancelRegistration(c,replacement);save(c,original);throw e}
    stop(c,old)
    return replacement.copy(scheduled=true)
  }
  private fun snapshot(item:Entry):RecurringAlarmSnapshot? =
    item.recurrence?.let { rule -> item.label?.takeIf { item.eventId.startsWith(STANDALONE_ALARM_PREFIX) }?.let { label ->
      RecurringAlarmSnapshot(item.id,item.eventId,label,item.start,item.at,item.nextAt,item.ringing,rule)
    } }
  private fun privateEditAllowed(c:Context,owner:String,wake:String,key:PrivateVoiceKey,authorized:()->Boolean):Boolean {
    val active=HandsFreeWake.session
    return active!=null && PrivateAlarmEditPolicy.eligible(android.os.SystemClock.elapsedRealtime(),active.until,
      sessionOwner==owner && (prefs(c).getString("owner",null)==owner || prefs(c).getString("owner",null)==null) && key.owner==owner,
      active.owner==owner && active.token==wake && active.publicVoice?.privateKey===key,
      PrivateAlarmEditPolicy.SCOPE in key.scopes,authorized() && PrivateVoiceKeys.supported(c))
  }
  fun privateRecurringInventory(c:Context,owner:String,wake:String,key:PrivateVoiceKey,authorized:()->Boolean):List<RecurringAlarmSnapshot> {
    check(privateEditAllowed(c,owner,wake,key,authorized))
    return entries(c).mapNotNull(::snapshot).sortedBy { it.at }
  }
  fun applyPrivateRecurring(c:Context,owner:String,wake:String,key:PrivateVoiceKey,privateSession:String,
    approval:PrivateAlarmApproval,proof:String,authorized:()->Boolean):RecurringAlarmSnapshot? {
    check(privateEditAllowed(c,owner,wake,key,authorized))
    check(approval.consume(key,owner,wake,privateSession,android.os.SystemClock.elapsedRealtime(),proof))
    val proposal=approval.proposal
    val old=requireNotNull(entries(c).find { snapshot(it)==proposal.old })
    check(privateEditAllowed(c,owner,wake,key,authorized))
    if(proposal.cancel) {
      remove(c,old.id)
      return null
    }
    return snapshot(replaceRecurring(c,old,requireNotNull(proposal.rule),requireNotNull(proposal.first)))
  }
  fun cancelRecurring(c:Context,owner:String,id:String,start:Long,at:Long):Map<String,Any> {
    recurringSnapshot(c,owner,id,start,at)
    remove(c,id)
    return status(c,owner)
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
  private fun snoozeAt(item: Entry, now: Long) = if (item.recurrence != null) recurringSnooze(now,item.nextAt) else alarmSnooze(item.standalone,item.start,now)
  fun canSnooze(c: Context, id: String?) = active(c, id)?.let { snoozeAt(it,System.currentTimeMillis()) != null } == true
  fun standalone(c: Context, id: String?) = active(c, id)?.standalone == true
  fun dismiss(c: Context, id: String?) { active(c,id)?.let { finishOccurrence(c,it,"dismissed") } }
  fun snooze(c: Context, id: String?) {
    val current = active(c, id) ?: return
    val next = snoozeAt(current,System.currentTimeMillis()) ?: return
    if (!exact(c) || !canNotify(c)) return
    val old = entries(c)
    val item = current.copy(start = if (current.standalone && current.recurrence == null) next else current.start, at = next, ringing = false, scheduled = false)
    save(c, old.map { if (it.id == item.id) item else it })
    try { schedule(c, item); replace(c, item.copy(scheduled = true)) }
    catch (_: Exception) { cancelRegistration(c, item.copy(nextAt=null)); save(c, old); return }
    var successorFailed=false
    item.nextAt?.let { try { schedule(c,item.copy(at=it)) } catch (_:Exception) { successorFailed=true } }
    manager(c).cancel(item.id, NOTIFICATION_ID)
    outcome(c,if (successorFailed) "registration_failed" else "snoozed")
  }
  fun receive(c: Context, intent: Intent) {
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
      AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> restore(c)
      DISMISS -> { val item = active(c, intent.getStringExtra("id")); if (item != null && item.at == intent.getLongExtra("at", 0)) dismiss(c, item.id) }
      SNOOZE -> { val item = active(c, intent.getStringExtra("id")); if (item != null && item.at == intent.getLongExtra("at", 0)) snooze(c, item.id) }
      RING -> {
        val id = intent.getStringExtra("id")
        val due = intent.getLongExtra("at",0)
        var item = entries(c).firstOrNull { it.id == id } ?: return
        val now = System.currentTimeMillis()
        // The successor is independently registered before notification posting.
        // It can advance the series even when Android never sends deleteIntent.
        if (item.nextAt == due && item.recurrence != null) {
          if (now < due) {
            if (exact(c) && canNotify(c)) schedule(c,item.copy(at=due))
            return
          }
          val old = item
          item = item.copy(start=due,at=due,ringing=false,scheduled=false,nextAt=null)
          replace(c,item); stop(c,old)
        }
        if (item.ringing || item.at != due) return
        if (now < item.at) { // Preserve the exact same occurrence.
          if (!exact(c) || !canNotify(c)) { replace(c, item.copy(scheduled = false)); outcome(c,"blocked"); return }
          try { schedule(c, item); replace(c, item.copy(scheduled = true)) }
          catch (_: Exception) { replace(c, item.copy(scheduled = false)) }
          return
        }
        if (!eventAlarmRinging(item.at, now)) { finishOccurrence(c,item,"missed"); return }
        if (!exact(c) || !canNotify(c)) { replace(c, item.copy(scheduled = false)); outcome(c,"blocked"); return }
        val successor = item.recurrence?.let { item.nextAt ?: nextRecurringAlarm(it,maxOf(item.start,item.at,now)) }
        val ringing = item.copy(ringing = true, scheduled = false,nextAt=successor)
        save(c, entries(c).map { if (it.id == item.id) ringing else it })
        var successorFailed = false
        if (successor != null) try { schedule(c,ringing.copy(at=successor)) } catch (_: Exception) { successorFailed = true }
        try { post(c, ringing); outcome(c,if (successorFailed) "registration_failed" else "posted") }
        catch (_: Exception) { finishOccurrence(c,ringing,"post_failed") }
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
