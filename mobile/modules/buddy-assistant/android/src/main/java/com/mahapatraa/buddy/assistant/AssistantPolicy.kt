package com.mahapatraa.buddy.assistant

/** Process-local, one-use entry signal; never contains an intent payload or command. */
internal class AssistantEntryLease {
  private var until = 0L
  fun issue(now: Long) { until = now + 15000L }
  fun clear() { until = 0L }
  fun consume(now: Long, unlocked: Boolean): Boolean {
    val valid = until > 0L && now < until && unlocked
    clear()
    return valid
  }
}

internal object AssistantPolicy {
  const val CHARGING_MS = 15 * 60 * 1000L
  fun canKeepScreenOn(foreground: Boolean, unlocked: Boolean, plugged: Boolean) =
    foreground && unlocked && plugged
}


/** The transcript never leaves process memory until a one-use, authenticated
 * entry is redeemed by the same authenticated Buddy account. */
internal class PrivateVoiceEntryLease {
  private data class Entry(val owner: String, val token: String, val text: String, val expires: Long, val authorized: Boolean = false)
  private var entry: Entry? = null
  fun issue(owner: String, token: String, text: String, now: Long, until: Long): Boolean {
    clear()
    if (owner.isBlank() || owner.length > 128 || token.isBlank() || text.length !in 1..350 ||
      text.isBlank() || text.any { it.isISOControl() } || until <= now) return false
    entry = Entry(owner, token, text, minOf(until, now + 60_000L))
    return true
  }
  fun valid(token: String?, now: Long) = entry?.let { it.token == token && now < it.expires && !it.authorized } == true
  fun authorize(token: String?, now: Long, unlocked: Boolean): Boolean {
    if (!unlocked || !valid(token, now)) return false
    entry = entry?.copy(authorized = true)
    return true
  }
  fun consume(owner: String, now: Long, unlocked: Boolean): String? {
    val current = entry ?: return null
    if (current.owner != owner || now >= current.expires) { clear(); return null }
    if (!unlocked || !current.authorized) return null
    clear()
    return current.text
  }
  fun reconcile(owner: String?): Boolean { if (entry == null || entry?.owner == owner) return false; clear(); return true }
  fun cancel(token: String?): Boolean { if (entry == null || entry?.token != token) return false; clear(); return true }
  fun clear() { entry = null }
}
