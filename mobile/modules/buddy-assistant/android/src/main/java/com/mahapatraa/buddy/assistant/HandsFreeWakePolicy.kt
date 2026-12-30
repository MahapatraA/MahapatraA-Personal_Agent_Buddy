package com.mahapatraa.buddy.assistant

import java.util.Locale
import java.util.concurrent.atomic.AtomicReference

internal object HandsFreeWakePolicy {
  // Match only the active owner's authorized scope. Public Calendar (2) and
  // reminder (8) commands are also Actions; unrelated/call-only scope survives.
  fun matchesWithdrawal(owner: String, activeOwner: String?, scope: String, privateScopes: Set<String>, publicScopes: Int): Boolean =
    owner == activeOwner && when (scope) {
      "memory" -> "memory" in privateScopes
      "actions" -> PrivateAlarmEditPolicy.SCOPE in privateScopes || PublicVoicePolicy.hasScope(publicScopes, PublicVoicePolicy.CALENDAR) || PublicVoicePolicy.hasScope(publicScopes, PublicVoicePolicy.REMINDER)
      else -> false
    }

  // In-memory authorization must already be invalidated. A failed platform
  // callback cannot skip the remaining independent cleanup steps.
  fun cleanupRevokedWake(vararg steps: () -> Unit): Boolean {
    var all = true
    steps.forEach { if (runCatching { it() }.isFailure) all = false }
    return all
  }
  const val SESSION_MS = 15 * 60 * 1000L
  fun durationMs(minutes: Int, chargingOnly: Boolean): Long? =
    if (minutes in (if (chargingOnly) setOf(15, 60, 240, 480) else setOf(15, 30, 60, 120, 240, 480))) minutes * 60_000L else null
  // Bound even a broken engine that produces results almost instantly.
  fun attemptBudget(durationMs: Long): Int = (durationMs / 500L).toInt().coerceIn(1, 57_600)
  fun retryDelay(failures: Int): Long = if (failures <= 0) 750L else (1200L shl (failures - 1).coerceIn(0, 3)).coerceAtMost(10_000L)
  // Keep a reserve while running a bounded microphone foreground service.
  // Unknown capacity is not a fabricated low-battery reading.
  fun powerAllowed(plugged: Boolean, percent: Int?) = plugged || percent == null || percent > 10
  fun roleAuthorized(roleBound: Boolean, selected: Boolean) = !roleBound || selected
  fun mayInvokeSystemAssistant(selected: Boolean, serviceOwnsMic: Boolean, scoped: Boolean, now: Long, until: Long) =
    selected && serviceOwnsMic && scoped && now < until
  const val ENTRY_MS = 60 * 1000L
  const val MAX_ATTEMPTS = 180
  const val MAX_FAILURES = 5
  fun matches(text: String): Boolean =
    text.lowercase(Locale.ROOT).trim().replace(Regex("[.!?,]+$"), "")
      .replace(Regex("\\s+"), " ").trim() == "hey buddy"
  /** Null = no wake; empty = standalone wake; otherwise a bounded, local final command. */
  fun wakeCommand(text: String, unified: Boolean): String? {
    if (matches(text)) return ""
    if (!unified || text.length > 370 || text.any { it.isISOControl() }) return null
    val command = Regex("^hey\\s+buddy(?:[,:]\\s*|\\s+)(.+)$", RegexOption.IGNORE_CASE)
      .matchEntire(text.trim())?.groupValues?.get(1)?.trim() ?: return null
    return command.takeIf { it.length in 1..350 && it.first().isLetterOrDigit() && "[unk]" !in it.lowercase(Locale.ROOT) }
  }

  fun confidentWord(index: Int, word: String, confidence: Double): Boolean =
    word == listOf("hey", "buddy").getOrNull(index) && confidence in 0.85..1.0
  fun leaseValid(now: Long, until: Long, failures: Int, chargingOnly: Boolean, plugged: Boolean) =
    now < until && failures < MAX_FAILURES && (!chargingOnly || plugged)
  fun canListen(now: Long, until: Long, attempts: Int, failures: Int, chargingOnly: Boolean, plugged: Boolean, maxAttempts: Int = MAX_ATTEMPTS) =
    leaseValid(now, until, failures, chargingOnly, plugged) && attempts < maxAttempts

  // An idle window from a ready recognizer is normal, not an engine failure.
  fun nextFailures(previous: Int, failure: Boolean) = if (failure) previous + 1 else 0
  fun windowTimedOut(ready: Boolean) = !ready
  fun scheduledAttempt(expected: Int, generation: Int, finishing: Boolean, callPaused: Boolean, conversationActive: Boolean) =
    expected == generation && !finishing && !callPaused && !conversationActive
  const val MIC_RELEASE_WAIT_MS = 5_000L
}

/** A cancelled worker keeps ownership until its actual native release. A
 * stale worker must never clear another worker's lease. */
internal class OfflineWorkerLease {
  private val owner = AtomicReference<Any?>(null)
  val busy: Boolean get() = owner.get() != null
  fun acquire(): Any? = Any().takeIf { owner.compareAndSet(null, it) }
  fun release(token: Any) { owner.compareAndSet(token, null) }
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

/** Wait for a real call to be observed, then a stable idle period. Unknown state
 * or missing call observation must never cause microphone reactivation. */
internal class CallPausePolicy(private val started: Long, observedBusy: Boolean) {
  enum class Result { WAIT, RESUME, STOP }
  private var sawBusy = observedBusy
  private var idleSince: Long? = null
  fun update(now: Long, busy: Boolean?, authorized: Boolean): Result {
    if (!authorized || busy == null) return Result.STOP
    if (busy) {
      sawBusy = true
      idleSince = null
      return Result.WAIT
    }
    if (!sawBusy) return if (now - started >= 20_000L) Result.STOP else Result.WAIT
    val since = idleSince ?: now.also { idleSince = it }
    return if (now - since >= 2_000L) Result.RESUME else Result.WAIT
  }
}
