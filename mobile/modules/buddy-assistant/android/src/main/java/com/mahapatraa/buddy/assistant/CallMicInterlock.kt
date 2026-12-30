package com.mahapatraa.buddy.assistant

/** Main-thread process-local reservation shared by the two native modules.
 * A stale activity can never release another activity's microphone claim. */
internal class CallMicClaim {
  var token: String? = null
    private set
  fun reserve(value: String): Boolean {
    if (value.isBlank() || token != null && token != value) return false
    token = value
    return true
  }
  fun release(value: String) { if (token == value) token = null }
}

/** The candidate call UI must wait for actual wake-capture teardown, not an
 * assumed delay. No permission, role, call token or lease is granted here. */
object CallMicInterlock {
  private val claim = CallMicClaim()
  private var wakeOwner: String? = null
  private var interrupt: (() -> Unit)? = null
  private var wakeReleased: (() -> Boolean)? = null
  val held: Boolean get() = claim.token != null
  internal fun attach(owner: String, interrupt: () -> Unit, released: () -> Boolean) {
    wakeOwner = owner; this.interrupt = interrupt; wakeReleased = released
  }
  internal fun detach(owner: String) {
    if (wakeOwner == owner) { wakeOwner = null; interrupt = null; wakeReleased = null }
  }
  fun reserve(token: String): Boolean {
    if (!claim.reserve(token)) return false
    interrupt?.invoke()
    return true
  }
  fun ready(token: String): Boolean = claim.token == token && !OfflineWakeEngine.busy &&
    (wakeReleased?.invoke() ?: true)
  fun release(token: String) = claim.release(token)
}
