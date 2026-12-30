package com.mahapatraa.buddy.assistant

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import java.util.UUID
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

/** Non-sensitive receipt evidence survives process death. No token, message body,
 * account identifier, credential or network access is needed by the headless handler.
 * All operations run on the native main queue, including logout and token rotation. */
internal object PushReceipts {
  private const val ID = 3835
  private const val TAG = "buddy-tracked-push:"
  private fun prefs(c: Context) = c.getSharedPreferences("buddy_push_receipts", Context.MODE_PRIVATE)
  private fun manager(c: Context) = requireNotNull(c.getSystemService(NotificationManager::class.java))
  private fun records(c: Context): List<JSONObject> {
    val a = JSONArray(prefs(c).getString("receipts", "[]") ?: "[]")
    return (0 until minOf(a.length(), PUSH_HISTORY_LIMIT)).map { a.getJSONObject(it) }
  }
  fun clear(c: Context) {
    check(prefs(c).edit().clear().commit())
    manager(c).activeNotifications.filter { it.id == ID && it.tag?.startsWith(TAG) == true }
      .forEach { manager(c).cancel(it.tag, ID) }
  }
  fun configure(c: Context, installation: String, binding: String) {
    require(pushUuid(installation) && pushBinding(binding))
    val p = prefs(c)
    if (p.getString("installation", null) != installation || p.getString("binding", null) != binding) clear(c)
    check(p.edit().putString("installation", installation).putString("binding", binding)
      .putLong("grantUntil", System.currentTimeMillis() + PUSH_GRANT_MS).commit())
  }
  private fun view(row: JSONObject) = mapOf<String, Any>(
    "deliveryId" to row.getString("deliveryId"), "kind" to row.getString("kind"),
    "receivedAt" to row.getLong("receivedAt"), "display" to row.getString("display")
  ) + (row.optString("testId").takeIf { pushUuid(it) }?.let { mapOf("testId" to it) } ?: emptyMap())
  fun history(c: Context, installation: String): List<Map<String, Any>> {
    val p = prefs(c)
    if (p.getString("installation", null) != installation || p.getLong("grantUntil", 0) <= System.currentTimeMillis()) return emptyList()
    return records(c).map { view(it) }
  }
  fun receive(c: Context, binding: String, id: String, kind: String, expiry: String, testId: String?): Map<String, Any>? {
    val p = prefs(c)
    val now = System.currentTimeMillis()
    val expires = expiry.toLongOrNull() ?: return null
    if (!validPushReceipt(binding, p.getString("binding", null), id, kind, expires, now, p.getLong("grantUntil", 0), testId)) return null
    val existing = records(c)
    if (existing.any { it.getString("deliveryId") == id }) return null
    // Retain all still-valid delivery IDs before evicting older observations.
    // Fail closed under a burst rather than forgetting IDs that could be replayed.
    val keep = if (existing.size < PUSH_HISTORY_LIMIT) existing else {
      val removable = existing.indexOfFirst { it.getLong("expiresAt") <= now }
      if (removable == -1) return null
      existing.filterIndexed { i, _ -> i != removable }
    }
    val row = JSONObject().put("deliveryId", id).put("kind", kind).put("receivedAt", now)
      .put("expiresAt", expires).put("display", "unknown").put("openNonce", UUID.randomUUID().toString())
    if (testId != null) row.put("testId", testId)
    val next = keep + row
    // Reserve durably BEFORE notification posting so replay never re-rings.
    check(p.edit().putString("receipts", JSONArray(next).toString()).commit())
    val result = runCatching { post(c, id, kind, row.getString("openNonce")) }.getOrDefault("unavailable")
    row.put("display", result)
    // A crash between post and save leaves an honest 'unknown', never another post.
    if (!p.edit().putString("receipts", JSONArray(next).toString()).commit()) row.put("display", "unknown")
    return view(row)
  }
  // Launch intents may reach an exported main activity: only a locally generated
  // one-use nonce from the actual notification can create an invitation.
  fun captureOpen(c: Context, intent: Intent?) {
    val id = intent?.getStringExtra("buddyPushId") ?: return
    val nonce = intent.getStringExtra("buddyPushOpen") ?: return
    if (!pushUuid(id) || !pushUuid(nonce)) return
    val now = System.currentTimeMillis()
    val p = prefs(c)
    if (p.getLong("grantUntil",0) <= now) return
    val list = records(c)
    val row = list.firstOrNull { it.optString("deliveryId") == id && it.optString("openNonce") == nonce &&
      it.getLong("expiresAt") > now } ?: return
    row.remove("openNonce")
    row.put("opened",true)
    check(p.edit().putString("receipts", JSONArray(list).toString()).commit())
  }
  fun consumeOpen(c: Context, installation: String): Map<String, Any>? {
    val p = prefs(c)
    val now = System.currentTimeMillis()
    if (!unlocked(c) || p.getString("installation",null) != installation || p.getLong("grantUntil",0) <= now) return null
    val list = records(c)
    val row = list.lastOrNull { it.optBoolean("opened") && it.getLong("expiresAt") > now } ?: return null
    // Consume all prior invitations: no repeated navigation or stale voice activation.
    list.forEach { it.remove("opened") }
    check(p.edit().putString("receipts",JSONArray(list).toString()).commit())
    return view(row)
  }
  private fun post(c: Context, id: String, kind: String, nonce: String): String {
    val m = manager(c)
    ensureChannels(m)
    val briefing = kind == "briefing" || kind == "briefing_voice"
    val channel = if (briefing) "buddy_briefings" else "buddy_updates"
    if (!m.areNotificationsEnabled() || (Build.VERSION.SDK_INT >= 26 &&
        m.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE)) return "blocked"
    @Suppress("DEPRECATION")
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(c, channel) else Notification.Builder(c)
    builder.setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(when { briefing -> "Buddy briefing ready"; kind == "reminder" -> "Buddy reminder"; else -> "Buddy" })
      .setContentText(if (kind == "test") "Test notification. Your device is connected." else "Open Buddy to view your update.")
      .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setOnlyAlertOnce(true)
    c.packageManager.getLaunchIntentForPackage(c.packageName)?.let {
      it.setData(Uri.parse("buddy-push-open:$id")).putExtra("buddyPushId",id).putExtra("buddyPushOpen",nonce)
      builder.setContentIntent(PendingIntent.getActivity(c, 3835, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    if (Build.VERSION.SDK_INT < 26) {
      @Suppress("DEPRECATION")
      builder.setDefaults(Notification.DEFAULT_SOUND or Notification.DEFAULT_VIBRATE)
    }
    m.notify(TAG + id, ID, builder.build())
    return "posted" // Android accepted notify(); not proof of sound, visibility, or user acknowledgment.
  }
}
