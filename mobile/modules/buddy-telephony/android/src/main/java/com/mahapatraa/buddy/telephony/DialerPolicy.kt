package com.mahapatraa.buddy.telephony

import java.util.Locale

/** Shared by the native voice capture and its native JVM tests. */
internal object DialerPolicy {
  fun command(text: String): String? {
    val normalized = text.trim().lowercase(Locale.ROOT)
      .replace(Regex("^buddy[, ]+"), "").replace(Regex("[.!?]$"), "").trim()
    val match = Regex("^(answer|accept|pick up|reject|decline)(?:(?: this| the)? call)?$").matchEntire(normalized)
      ?: return null
    return if (match.groupValues[1] in setOf("answer", "accept", "pick up")) "answer" else "reject"
  }
  // Auto-listening requires the complete wake-prefixed explicit action.
  fun automaticCommand(text: String): String? {
    val clean = text.trim().lowercase(Locale.ROOT).replace(Regex("[.!?]$"), "").trim()
    val action = Regex("^hey\\s+buddy[, ]+(answer|accept|pick up|reject|decline)(?:(?: this| the)? call)$").matchEntire(clean)
      ?.groupValues?.get(1) ?: return null
    return if (action in setOf("answer", "accept", "pick up")) "answer" else "reject"
  }
  // A retry is only capture recovery under the same live grant, never
  // a second Telecom dispatch or another automatic voice lease.
  fun incomingLeaseMillis(minutes: Int): Long? = when (minutes) {
    15, 60, 480 -> minutes * 60_000L
    else -> null
  }

  fun retryStartup(interruptedBeforeReady: Boolean, retries: Int, grantValid: Boolean): Boolean =
    interruptedBeforeReady && retries == 0 && grantValid

  // Reject URI syntax, pauses, MMI/USSD and arbitrary intent parameters.
  fun number(text: String): String? = text.takeIf { Regex("^\\+?[0-9]{1,15}$").matches(it) }
}
