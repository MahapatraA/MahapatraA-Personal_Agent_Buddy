package com.mahapatraa.buddy.assistant

import java.util.Locale

internal object HandsFreeWakePolicy {
  const val SESSION_MS = 15 * 60 * 1000L
  fun durationMs(minutes: Int, chargingOnly: Boolean): Long? =
    if (minutes in (if (chargingOnly) setOf(15, 60, 240) else setOf(15, 30))) minutes * 60_000L else null
  // Bound even a broken engine that produces results almost instantly.
  fun attemptBudget(durationMs: Long): Int = (durationMs / 500L).toInt().coerceIn(1, 28_800)
  fun retryDelay(failures: Int): Long = if (failures <= 0) 750L else (1200L shl (failures - 1).coerceIn(0, 3)).coerceAtMost(10_000L)
  const val ENTRY_MS = 60 * 1000L
  const val MAX_ATTEMPTS = 180
  const val MAX_FAILURES = 5
  fun matches(text: String): Boolean =
    text.lowercase(Locale.ROOT).trim().replace(Regex("[.!?,]+$"), "")
      .replace(Regex("\\s+"), " ").trim() == "hey buddy"
  fun confidentWord(index: Int, word: String, confidence: Double): Boolean =
    word == listOf("hey", "buddy").getOrNull(index) && confidence in 0.85..1.0
  fun canListen(now: Long, until: Long, attempts: Int, failures: Int, chargingOnly: Boolean, plugged: Boolean, maxAttempts: Int = MAX_ATTEMPTS) =
    now < until && attempts < maxAttempts && failures < MAX_FAILURES && (!chargingOnly || plugged)
}

/** One-use, account-bound handoff; no commands or audio in the lease. */
internal class WakeVoiceEntryLease {
  private var owner: String? = null
  private var until = 0L
  fun issue(account: String, now: Long) { owner = account; until = now + 15_000L }
  fun clear() { owner = null; until = 0L }
  fun reconcile(account: String?) { if (owner != account) clear() }
  fun consume(account: String, now: Long, unlocked: Boolean): Boolean {
    val valid = owner == account && now < until && unlocked
    clear()
    return valid
  }
}
