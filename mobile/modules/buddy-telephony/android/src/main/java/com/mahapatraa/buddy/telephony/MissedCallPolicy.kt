package com.mahapatraa.buddy.telephony

internal object MissedCallPolicy {
  // The Assistant role is eligible for call-log authorization without replacing
  // the default Phone app; independent candidate, foreground and permission
  // checks still apply. This must not be used for call-control capabilities.
  fun eligibleRole(phone: Boolean, assistant: Boolean) = phone || assistant

  fun status(candidate: Boolean, supported: Boolean, foreground: Boolean, roleAvailable: Boolean, roleHeld: Boolean, permission: Boolean): String = when {
    !supported -> "unsupported"
    !candidate -> "candidateRequired"
    !foreground -> "foregroundRequired"
    !roleAvailable -> "roleUnavailable"
    !roleHeld -> "roleRequired"
    !permission -> "permissionRequired"
    else -> "available"
  }

  fun allowed(optedInCandidate: Boolean, role: Boolean, foreground: Boolean, permission: Boolean) =
    optedInCandidate && role && foreground && permission

  fun number(raw: String?, presentationAllowed: Boolean): String? =
    if (!presentationAllowed) null else raw?.takeIf { Regex("^[+0-9 ().-]{3,40}$").matches(it) }?.filter { it == '+' || it in '0'..'9' }
      ?.takeIf { Regex("^\\+?[0-9]{3,15}$").matches(it) }

  fun name(raw: String?, presentationAllowed: Boolean): String? =
    if (!presentationAllowed) null else raw?.trim()?.take(80)?.takeIf { it.isNotBlank() }
}
