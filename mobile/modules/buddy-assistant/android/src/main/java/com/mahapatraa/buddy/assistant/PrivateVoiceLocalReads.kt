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
  private data class Page(val rows: List<PrivateLocalItem>, val page: Int, val selected: Int = -1,
    val from: Long = 0L, val to: Long = 0L, val scope: String = "")
  private val pages = mutableMapOf<String,Page>()
  fun clear() { pages.clear() }
  private fun live() = authorized() && HandsFreeWake.session?.let { it.owner == owner && it.token == wake } == true
  private fun callAllowed(): Boolean = runCatching {
    val info = context.packageManager.getServiceInfo(ComponentName(context, "com.mahapatraa.buddy.telephony.BuddyInCallService"), 0)
    val roles = context.getSystemService(RoleManager::class.java)
    PrivateVoicePolicy.historyAllowed(info.enabled && info.exported && info.permission == Manifest.permission.BIND_INCALL_SERVICE,
      roles != null && listOf(RoleManager.ROLE_DIALER, RoleManager.ROLE_ASSISTANT).any { roles.isRoleAvailable(it) && roles.isRoleHeld(it) },
      context.checkSelfPermission(Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED, live() && "call" in scopes)
  }.getOrDefault(false)
  private fun calls(from: Long, to: Long): Pair<List<PrivateLocalItem>, Boolean> {
    check(callAllowed() && PrivateVoicePolicy.callRange(from,to,System.currentTimeMillis()))
    val found = linkedMapOf<String, PrivateLocalItem>()
    var count = 0
    val rows = context.contentResolver.query(CallLog.Calls.CONTENT_URI,
      arrayOf(CallLog.Calls._ID, CallLog.Calls.CACHED_NAME, CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.NUMBER_PRESENTATION),
      "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} >= ? AND ${CallLog.Calls.DATE} < ?",
      arrayOf(CallLog.Calls.MISSED_TYPE.toString(), from.toString(), to.toString()),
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
    return found.values.toList() to (count > 100)
  }
  fun answer(source: String, selector: String, index: Int, reference: String = "", requestedFrom: Long = 0L, requestedTo: Long = 0L, requestedScope: String = ""): String {
    if (!live() || source !in scopes || source !in setOf("alarm","call")) { clear(); return "Private device information is unavailable." }
    if (source == "call" && !callAllowed()) { pages.remove(source); return "Missed calls are unavailable. Check the Android role and call history authorization while unlocked." }
    return try {
      val saved = pages[source]
      val now = System.currentTimeMillis()
      val from = if (selector == "list") (if (requestedFrom == 0L && requestedTo == 0L) now-86400000L else requestedFrom) else saved?.from ?: 0L
      val to = if (selector == "list") (if (requestedFrom == 0L && requestedTo == 0L) now else requestedTo) else saved?.to ?: 0L
      val requested = requestedScope.replace(Regex("[\\p{Cc}\\p{Cf}]")," ").take(80)
      val scopeLabel = if (selector == "list") requested.ifBlank { "last 24 hours" } else saved?.scope.orEmpty()
      val (rows, truncated) = if (source == "call") calls(from,to) else EventAlarm.privatePending(context, owner, wake).let { it to false }
      check(live() && (source != "call" || callAllowed()))
      if (selector == "list" || selector == "page") {
        if (selector == "page" && (saved == null || saved.rows != rows)) {
          pages.remove(source); return "Device results changed. List this source again."
        }
        val offset = if (selector == "page") requireNotNull(saved).page + 5 else 0
        val entries = rows.drop(offset).take(5)
        if (entries.isEmpty()) {
          if (offset == 0) pages.remove(source)
          return if (offset > 0) (if (truncated) "No further results in this limited retrieval." else "No further authorized device results.") else "No " + if (source == "call") "missed calls for $scopeLabel." else "pending alarms."
        }
        pages[source] = Page(rows, offset, if (entries.size == 1) 0 else -1, from, to, scopeLabel)
        val scope = if (source == "call") "Missed calls for $scopeLabel: " else "Pending device alarms: "
        scope + entries.mapIndexed { i, row -> "${i+1}. ${describe(row)}" }.joinToString(". ") +
          if (rows.size > offset + 5) ". Say next page for more." else if (truncated && source == "call") ". History retrieval was limited." else ""
      } else {
        check(saved != null)
        val entries = saved.rows.drop(saved.page).take(5)
        val i = when(selector) {
          "number" -> index; "selected" -> saved.selected; "next" -> saved.selected + 1
          "match" -> {
            val matches = entries.indices.filter { ContactMatchPolicy.rank(reference,entries[it].title) > 0 }
            if (matches.size != 1) return "Choose a numbered item; the reference was unclear."
            matches.single()
          }
          else -> -1
        }
        val row = entries.getOrNull(i) ?: return "Choose a numbered item from this list."
        if (row !in rows) { pages.remove(source); return "That result changed. List this source again." }
        check(live() && (source != "call" || callAllowed()))
        pages[source] = saved.copy(selected = i)
        describe(row)
      }
    } catch (_: Exception) { pages.remove(source); "Device information is unavailable. Open Buddy to check access." }
  }
  private fun describe(row: PrivateLocalItem): String = row.title.replace(Regex("[\\p{Cc}\\p{Cf}]+"), " ").take(100) +
    ", " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(row.at)) +
    (if (row.count > 1) ", ${row.count} missed calls" else "")
}
