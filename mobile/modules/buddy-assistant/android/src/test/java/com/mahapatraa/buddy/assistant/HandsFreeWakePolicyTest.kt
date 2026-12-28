package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class HandsFreeWakePolicyTest {
  @Test fun exactFinalPhraseOnly() {
    assertTrue(HandsFreeWakePolicy.matches(" Hey BUDDY! "))
    assertTrue(HandsFreeWakePolicy.matches("hey   buddy"))
    assertFalse(HandsFreeWakePolicy.matches("hey buddy call someone"))
    assertFalse(HandsFreeWakePolicy.matches("say hey buddy"))
    assertFalse(HandsFreeWakePolicy.matches("buddy"))
    assertFalse(HandsFreeWakePolicy.matches(""))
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
    assertNull(HandsFreeWakePolicy.durationMs(60, false))
    assertEquals(240 * 60_000L, HandsFreeWakePolicy.durationMs(240, true) ?: -1L)
    assertNull(HandsFreeWakePolicy.durationMs(241, true))
    assertNull(HandsFreeWakePolicy.durationMs(-1, true))
    val budget = HandsFreeWakePolicy.attemptBudget(240 * 60_000L)
    assertEquals(28_800, budget)
    assertTrue(HandsFreeWakePolicy.canListen(100, 200, 181, 0, true, true, budget))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, budget, 0, true, true, budget))
    assertTrue(HandsFreeWakePolicy.retryDelay(4) > HandsFreeWakePolicy.retryDelay(1))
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
