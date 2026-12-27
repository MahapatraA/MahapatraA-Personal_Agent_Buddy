package com.mahapatraa.buddy.telephony

import java.util.Locale

/** Shared by the native voice capture and its native JVM tests. */
internal object DialerPolicy {
  fun command(text: String): String? {
    val normalized = text.trim().lowercase(Locale.ROOT)
      .replace(Regex("^buddy[, ]+"), "").replace(Regex("[.!?]$"), "").trim()
    val match = Regex("^(answer|reject|decline)(?:(?: this| the)? call)?$").matchEntire(normalized)
      ?: return null
    return if (match.groupValues[1] == "answer") "answer" else "reject"
  }
  // Reject URI syntax, pauses, MMI/USSD and arbitrary intent parameters.
  fun number(text: String): String? = text.takeIf { Regex("^\\+?[0-9]{1,15}$").matches(it) }
}
