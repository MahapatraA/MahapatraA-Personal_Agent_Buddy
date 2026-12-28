package com.mahapatraa.buddy.assistant

import java.util.Locale

internal object HandsFreeWakePolicy {
  const val SESSION_MS = 15 * 60 * 1000L
  const val ENTRY_MS = 60 * 1000L
  const val MAX_ATTEMPTS = 180
  const val MAX_FAILURES = 3
  fun matches(text: String): Boolean =
    text.lowercase(Locale.ROOT).trim().replace(Regex("[.!?,]+$"), "")
      .replace(Regex("\\s+"), " ").trim() == "hey buddy"
  fun canListen(now: Long, until: Long, attempts: Int, failures: Int, chargingOnly: Boolean, plugged: Boolean) =
    now < until && attempts < MAX_ATTEMPTS && failures < MAX_FAILURES && (!chargingOnly || plugged)
}
