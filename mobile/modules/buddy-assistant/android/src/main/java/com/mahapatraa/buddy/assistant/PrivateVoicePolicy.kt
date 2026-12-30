package com.mahapatraa.buddy.assistant

/** Pure, monotonic authorization bounds shared by the native session and JVM tests. */
internal object PrivateVoicePolicy {
  const val MAX_TURNS = 8
  val sources = setOf("email", "event", "reminder", "memory", "alarm", "call")
  fun validScopes(scopes: List<String>) = scopes.isNotEmpty() && scopes.size == scopes.distinct().size && (sources + PrivateAlarmEditPolicy.SCOPE).containsAll(scopes)
  fun token(value: String) = value.matches(Regex("[A-Za-z0-9_-]{43}"))
  fun deadline(start: Long, now: Long, seconds: Int, max: Int): Long? =
    if (start >= 0 && now >= start && seconds in 1..max && start + seconds * 1000L > now) start + seconds * 1000L else null
  fun canRead(now: Long, until: Long, ownerMatches: Boolean, leaseLive: Boolean) =
    ownerMatches && leaseLive && now < until
  fun mustRevoke(requested: Boolean, privateEngaged: Boolean) = requested || privateEngaged
  fun canStartTurn(turns: Int) = turns in 0 until MAX_TURNS
  fun callRange(from: Long, to: Long, now: Long) =
    from >= 0 && to > from && to-from <= 31L*86400000L && to <= now+300000L
  fun historyAllowed(candidate: Boolean, roleHeld: Boolean, permission: Boolean, authorized: Boolean) =
    candidate && roleHeld && permission && authorized
}
