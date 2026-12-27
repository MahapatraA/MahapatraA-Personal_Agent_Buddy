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
