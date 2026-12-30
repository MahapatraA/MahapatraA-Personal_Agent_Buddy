package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class HandsFreeWakePolicyTest {
  @Test fun withdrawalMatchesOnlyCurrentOwnerAndRelevantScopes() {
    assertTrue(HandsFreeWakePolicy.matchesWithdrawal("owner", "owner", "memory", setOf("memory"), 0))
    assertFalse(HandsFreeWakePolicy.matchesWithdrawal("other", "owner", "memory", setOf("memory"), 0))
    assertFalse(HandsFreeWakePolicy.matchesWithdrawal("owner", "owner", "memory", setOf("gmail"), 10))
    assertTrue(HandsFreeWakePolicy.matchesWithdrawal("owner", "owner", "actions", setOf("alarm_edit"), 0))
    assertTrue(HandsFreeWakePolicy.matchesWithdrawal("owner", "owner", "actions", emptySet(), 2))
    assertTrue(HandsFreeWakePolicy.matchesWithdrawal("owner", "owner", "actions", emptySet(), 8))
    assertFalse(HandsFreeWakePolicy.matchesWithdrawal("owner", "owner", "actions", setOf("memory"), 4))
    assertFalse(HandsFreeWakePolicy.matchesWithdrawal("owner", null, "actions", setOf("alarm_edit"), 10))
  }
  @Test fun failedServiceStopCannotSkipPrivateKeyAndInvitationCleanup() {
    val calls = mutableListOf<String>()
    assertFalse(HandsFreeWakePolicy.cleanupRevokedWake(
      { calls.add("revoke"); throw IllegalStateException("mock revoke failure") },
      { calls.add("stop"); throw SecurityException("mock platform failure") },
      { calls.add("keys") }, { calls.add("invitation") }))
    assertEquals(listOf("revoke", "stop", "keys", "invitation"), calls)
  }

  @Test fun systemInvocationRequiresSelectedRoleLiveServiceAndScopedLease() {
    for (selected in listOf(false, true)) for (owns in listOf(false, true)) for (scoped in listOf(false, true)) {
      assertEquals(selected && owns && scoped, HandsFreeWakePolicy.mayInvokeSystemAssistant(selected, owns, scoped, 1, 2))
      assertFalse(HandsFreeWakePolicy.mayInvokeSystemAssistant(selected, owns, scoped, 2, 2))
    }
    assertFalse(HandsFreeWakePolicy.roleAuthorized(true, false))
    assertTrue(HandsFreeWakePolicy.roleAuthorized(true, true))
    assertTrue(HandsFreeWakePolicy.roleAuthorized(false, false))
  }
  @Test fun batteryReserveStopsUnpluggedCaptureButNotChargingOrUnknown() {
    assertFalse(HandsFreeWakePolicy.powerAllowed(false, 10))
    assertFalse(HandsFreeWakePolicy.powerAllowed(false, 0))
    assertTrue(HandsFreeWakePolicy.powerAllowed(true, 5))
    assertTrue(HandsFreeWakePolicy.powerAllowed(false, 11))
    assertTrue(HandsFreeWakePolicy.powerAllowed(false, null))
  }
  @Test fun exactFinalPhraseOnly() {
    assertTrue(HandsFreeWakePolicy.matches(" Hey BUDDY! "))
    assertTrue(HandsFreeWakePolicy.matches("hey   buddy"))
    assertFalse(HandsFreeWakePolicy.matches("hey buddy call someone"))
    assertFalse(HandsFreeWakePolicy.matches("say hey buddy"))
    assertFalse(HandsFreeWakePolicy.matches("buddy"))
    assertFalse(HandsFreeWakePolicy.matches(""))
  }

  @Test fun unifiedCommandsOnlyInPublicVoiceWithExactPrefix() {
    assertEquals("", HandsFreeWakePolicy.wakeCommand("Hey Buddy!", true))
    assertEquals("Call Maa", HandsFreeWakePolicy.wakeCommand("Hey Buddy, Call Maa", true))
    assertEquals("schedule an interview tomorrow", HandsFreeWakePolicy.wakeCommand("hey buddy schedule an interview tomorrow", true))
    assertNull(HandsFreeWakePolicy.wakeCommand("hey buddy call Maa", false))
    assertNull(HandsFreeWakePolicy.wakeCommand("say hey buddy call Maa", true))
    assertNull(HandsFreeWakePolicy.wakeCommand("hey buddyx call Maa", true))
    assertNull(HandsFreeWakePolicy.wakeCommand("hey buddy [unk]", true))
    assertNull(HandsFreeWakePolicy.wakeCommand("hey buddy " + "x".repeat(351), true))
  }

  @Test fun callPauseNeedsObservedBusyStableIdleAndOriginalConsent() {
    val paused = CallPausePolicy(0L, false)
    assertEquals(CallPausePolicy.Result.WAIT, paused.update(1_000, false, true))
    assertEquals(CallPausePolicy.Result.WAIT, paused.update(2_000, true, true))
    assertEquals(CallPausePolicy.Result.WAIT, paused.update(3_000, false, true))
    assertEquals(CallPausePolicy.Result.WAIT, paused.update(4_999, false, true))
    assertEquals(CallPausePolicy.Result.RESUME, paused.update(5_000, false, true))
    assertEquals(CallPausePolicy.Result.WAIT, paused.update(5_001, true, true))
    assertEquals(CallPausePolicy.Result.WAIT, paused.update(5_002, false, true))
    assertEquals(CallPausePolicy.Result.STOP, paused.update(6_000, null, true))
    assertEquals(CallPausePolicy.Result.STOP, paused.update(7_000, false, false))
    assertEquals(CallPausePolicy.Result.STOP, CallPausePolicy(0L, false).update(20_000, false, true))
  }

  @Test fun offlineWakeRequiresExactConfidentWords() {
    assertTrue(HandsFreeWakePolicy.confidentWord(0, "hey", 0.85))
    assertTrue(HandsFreeWakePolicy.confidentWord(1, "buddy", 1.0))
    assertFalse(HandsFreeWakePolicy.confidentWord(1, "[unk]", 1.0))
    assertFalse(HandsFreeWakePolicy.confidentWord(0, "buddy", 1.0))
    assertFalse(HandsFreeWakePolicy.confidentWord(1, "buddy", 0.84))
    assertFalse(HandsFreeWakePolicy.confidentWord(1, "buddy", Double.NaN))
    assertFalse(HandsFreeWakePolicy.confidentWord(1, "buddy", Double.POSITIVE_INFINITY))
    assertFalse(HandsFreeWakePolicy.confidentWord(2, "buddy", 1.0))
  }

  @Test fun boundedSessionAndCharger() {
    assertTrue(HandsFreeWakePolicy.canListen(100, 200, 0, 0, true, true))
    assertTrue(HandsFreeWakePolicy.canListen(100, 200, 0, 0, false, false))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, 0, 0, true, false))
    assertFalse(HandsFreeWakePolicy.canListen(200, 200, 0, 0, false, true))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, HandsFreeWakePolicy.MAX_ATTEMPTS, 0, false, true))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, 0, HandsFreeWakePolicy.MAX_FAILURES, false, true))
  }

  @Test fun extendedDurationHasPowerSpecificLimits() {
    assertEquals(15 * 60_000L, HandsFreeWakePolicy.durationMs(15, false) ?: -1L)
    assertEquals(30 * 60_000L, HandsFreeWakePolicy.durationMs(30, false) ?: -1L)
    assertEquals(480 * 60_000L, HandsFreeWakePolicy.durationMs(480, false) ?: -1L)
    assertEquals(480 * 60_000L, HandsFreeWakePolicy.durationMs(480, true) ?: -1L)
    assertNull(HandsFreeWakePolicy.durationMs(481, false))
    assertEquals(57_600, HandsFreeWakePolicy.attemptBudget(480 * 60_000L))
    assertFalse(HandsFreeWakePolicy.leaseValid(100, 200, 0, true, false))
    assertFalse(HandsFreeWakePolicy.leaseValid(200, 200, 0, false, false))
    assertEquals(240 * 60_000L, HandsFreeWakePolicy.durationMs(240, true) ?: -1L)
    assertNull(HandsFreeWakePolicy.durationMs(241, true))
    assertNull(HandsFreeWakePolicy.durationMs(-1, true))
    val budget = HandsFreeWakePolicy.attemptBudget(240 * 60_000L)
    assertEquals(28_800, budget)
    assertTrue(HandsFreeWakePolicy.canListen(100, 200, 181, 0, true, true, budget))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, budget, 0, true, true, budget))
    assertTrue(HandsFreeWakePolicy.retryDelay(4) > HandsFreeWakePolicy.retryDelay(1))
  }

  @Test fun readyIdleWindowsDoNotDisarmAndResetTheFailureStreak() {
    var failures = 4
    repeat(20) {
      failures = HandsFreeWakePolicy.nextFailures(failures, HandsFreeWakePolicy.windowTimedOut(true))
      assertEquals(0, failures)
      assertTrue(HandsFreeWakePolicy.leaseValid(100, 200, failures, false, false))
    }
    repeat(HandsFreeWakePolicy.MAX_FAILURES) {
      failures = HandsFreeWakePolicy.nextFailures(failures, HandsFreeWakePolicy.windowTimedOut(false))
    }
    assertFalse(HandsFreeWakePolicy.leaseValid(100, 200, failures, false, false))
  }

  @Test fun attemptBudgetDoesNotInterruptTheFinalSuccessfulConversation() {
    assertTrue(HandsFreeWakePolicy.leaseValid(100, 200, 0, true, true))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, 180, 0, true, true))
    assertFalse(HandsFreeWakePolicy.leaseValid(200, 200, 0, true, true))
    assertFalse(HandsFreeWakePolicy.leaseValid(100, 200, 0, true, false))
  }

  @Test fun delayedRearmCannotCrossCancellationCallOrConversation() {
    assertTrue(HandsFreeWakePolicy.scheduledAttempt(3, 3, false, false, false))
    assertFalse(HandsFreeWakePolicy.scheduledAttempt(3, 4, false, false, false))
    assertFalse(HandsFreeWakePolicy.scheduledAttempt(3, 3, true, false, false))
    assertFalse(HandsFreeWakePolicy.scheduledAttempt(3, 3, false, true, false))
    assertFalse(HandsFreeWakePolicy.scheduledAttempt(3, 3, false, false, true))
  }

  @Test fun offlineWorkerHoldsMicrophoneUntilActualRelease() {
    val lease = OfflineWorkerLease()
    val first = requireNotNull(lease.acquire())
    assertTrue(lease.busy)
    assertNull(lease.acquire())
    lease.release(first)
    val next = requireNotNull(lease.acquire())
    lease.release(first)
    assertTrue(lease.busy)
    assertNull(lease.acquire())
    lease.release(next)
    assertFalse(lease.busy)
  }

  @Test fun directVoiceEntryIsOneUseOwnerBoundAndUnlocked() {
    val lease = WakeVoiceEntryLease()
    lease.issue("alice", 100)
    assertFalse(lease.consume("bob", 101, true))
    assertFalse(lease.consume("alice", 102, true))
    lease.issue("alice", 100)
    assertFalse(lease.consume("alice", 101, false))
    lease.issue("alice", 100)
    assertFalse(lease.consume("alice", 15_100, true))
    lease.issue("alice", 100)
    assertTrue(lease.consume("alice", 101, true))
    assertFalse(lease.consume("alice", 102, true))
    lease.issue("alice", 100)
    lease.reconcile(null)
    assertFalse(lease.consume("alice", 101, true))
  }
}
