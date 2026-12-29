package com.mahapatraa.buddy.telephony

internal object MissedCallPolicy {
  fun allowed(optedInCandidate: Boolean, role: Boolean, foreground: Boolean, permission: Boolean) =
    optedInCandidate && role && foreground && permission

  fun number(raw: String?, presentationAllowed: Boolean): String? =
    if (!presentationAllowed) null else raw?.takeIf { Regex("^[+0-9 ().-]{3,40}$").matches(it) }?.filter { it == '+' || it in '0'..'9' }
      ?.takeIf { Regex("^\\+?[0-9]{3,15}$").matches(it) }

  fun name(raw: String?, presentationAllowed: Boolean): String? =
    if (!presentationAllowed) null else raw?.trim()?.take(80)?.takeIf { it.isNotBlank() }
}
