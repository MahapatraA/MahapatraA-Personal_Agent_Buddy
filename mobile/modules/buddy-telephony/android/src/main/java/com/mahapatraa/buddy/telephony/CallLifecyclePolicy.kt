package com.mahapatraa.buddy.telephony

/** In-memory only; never persists caller identities or a previous process's call tokens. */
internal class CallNotificationLedger {
  private val posted = mutableMapOf<Int, Boolean>()
  private val fullScreenAttempted = mutableSetOf<Int>()

  fun obsolete(currentIds: Set<Int>): Set<Int> =
    (posted.keys + fullScreenAttempted).filter { it !in currentIds }.toSet()

  fun shouldPost(id: Int, ringing: Boolean, visible: Boolean): Boolean =
    !visible || posted[id] != ringing

  // Recovery of a dismissed/lost notification must not relaunch the lock screen repeatedly.
  fun claimFullScreen(id: Int, ringing: Boolean, allowed: Boolean): Boolean =
    ringing && fullScreenAttempted.add(id) && allowed

  fun markPosted(id: Int, ringing: Boolean) { posted[id] = ringing }
  fun forget(id: Int) { posted.remove(id); fullScreenAttempted.remove(id) }
  fun clear() { posted.clear(); fullScreenAttempted.clear() }
}

/** Only Telecom's explicit missed outcome, never a guessed rejection or disappearance. */
internal class MissedCallTracker {
  private var observedRinging = false
  private var reported = false
  fun observe(ringing: Boolean, disconnected: Boolean, telecomMissed: Boolean): Boolean {
    if (ringing) observedRinging = true
    if (!observedRinging || reported || !disconnected || !telecomMissed) return false
    reported = true
    return true
  }
}
