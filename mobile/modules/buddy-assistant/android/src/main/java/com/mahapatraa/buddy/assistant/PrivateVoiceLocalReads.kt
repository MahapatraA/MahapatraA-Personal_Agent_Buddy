package com.mahapatraa.buddy.assistant

import android.Manifest
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CallLog
import java.text.DateFormat
import java.util.Date

internal data class PrivateLocalItem(val title: String, val at: Long, val count: Int = 1)

/** No device history is returned to the server, notifications, or public voice.
 * The ordinary build never gains call-log permission or a new dialer role. */
internal class PrivateVoiceLocalReads(private val context: Context, private val owner: String, private val wake: String,
  private val scopes: Set<String>, private val authorized: () -> Boolean) {
  private var kind: String? = null
  private var entries = emptyList<PrivateLocalItem>()
  private var selected = -1
  fun clear() { entries = emptyList(); kind = null; selected = -1 }
  private fun live() = authorized() && HandsFreeWake.session?.let { it.owner == owner && it.token == wake } == true
  private fun callAllowed(): Boolean = runCatching {
    val info = context.packageManager.getServiceInfo(ComponentName(context, "com.mahapatraa.buddy.telephony.BuddyInCallService"), 0)
    val roles = context.getSystemService(RoleManager::class.java)
    PrivateVoicePolicy.historyAllowed(info.enabled && info.exported && info.permission == Manifest.permission.BIND_INCALL_SERVICE,
      roles != null && listOf(RoleManager.ROLE_DIALER, RoleManager.ROLE_ASSISTANT).any { roles.isRoleAvailable(it) && roles.isRoleHeld(it) },
      context.checkSelfPermission(Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED, live() && "call" in scopes)
  }.getOrDefault(false)
  private fun calls(): Pair<List<PrivateLocalItem>, Boolean> {
    check(callAllowed())
    val now = System.currentTimeMillis()
    val found = linkedMapOf<String, PrivateLocalItem>()
    var count = 0
    val rows = context.contentResolver.query(CallLog.Calls.CONTENT_URI,
      arrayOf(CallLog.Calls._ID, CallLog.Calls.CACHED_NAME, CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.NUMBER_PRESENTATION),
      "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} >= ? AND ${CallLog.Calls.DATE} <= ?",
      arrayOf(CallLog.Calls.MISSED_TYPE.toString(), (now - 86400000L).toString(), now.toString()),
      "${CallLog.Calls.DATE} DESC, ${CallLog.Calls._ID} DESC") ?: error("Unavailable")
    rows.use {
      while (it.moveToNext()) {
        if (++count > 100) break
        val permitted = it.getInt(4) == CallLog.Calls.PRESENTATION_ALLOWED
        val number = if (permitted) it.getString(2)?.trim().orEmpty() else ""
        val key = number.ifBlank { "unknown:" + it.getLong(0) }
        val name = if (number.isNotBlank()) it.getString(1)?.trim()?.take(80).orEmpty() else ""
        val title = if (number.isBlank()) "Unknown caller" else (name.ifBlank { "Caller" } + ", number ending " + number.takeLast(4))
        val old = found[key]
        found[key] = if (old == null) PrivateLocalItem(title, it.getLong(3)) else old.copy(count = old.count + 1)
      }
    }
    check(callAllowed())
    return found.values.toList() to (count > 100 || found.size > 5)
  }
  fun answer(source: String, selector: String, index: Int): String {
    if (!live() || source !in scopes || source !in setOf("alarm","call")) { clear(); return "Private device information is unavailable." }
    if (source == "call" && !callAllowed()) { clear(); return "Missed calls are unavailable. Check the Android role and call history authorization while unlocked." }
    return try {
      val fresh = selector == "list" || (selector == "next" && kind != source)
      if (fresh) {
        clear()
        val (rows, truncated) = if (source == "call") calls() else EventAlarm.privatePending(context, owner, wake).let { it to (it.size > 5) }
        check(live())
        entries = rows.take(5); kind = source
        if (entries.isEmpty()) return "No " + if (source == "call") "missed calls in the last 24 hours." else "pending alarms."
        if (entries.size == 1 || selector == "next") selected = 0
        val scope = if (source == "call") "Missed calls in the last 24 hours: " else "Pending device alarms: "
        scope + entries.mapIndexed { i, row -> "${i+1}. ${describe(row)}" }.joinToString(". ") + if (truncated) ". Limited results." else ""
      } else {
        check(kind == source)
        val i = when(selector) { "number" -> index; "selected" -> selected; "next" -> selected + 1; else -> -1 }
        val row = entries.getOrNull(i) ?: return "Choose a numbered item from this list."
        // Re-read permission and current alarm availability before a repeated detail.
        if (source == "alarm" && row !in EventAlarm.privatePending(context, owner, wake)) { clear(); return "That alarm is no longer pending." }
        if (source == "call" && row !in calls().first) { clear(); return "That missed-call result changed. List missed calls again." }
        check(live() && (source != "call" || callAllowed()))
        selected = i; describe(row)
      }
    } catch (_: Exception) { clear(); "Device information is unavailable. Open Buddy to check access." }
  }
  private fun describe(row: PrivateLocalItem): String = row.title.replace(Regex("[\\p{Cc}\\p{Cf}]+"), " ").take(100) +
    ", " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(row.at)) +
    (if (row.count > 1) ", ${row.count} missed calls" else "")
}
