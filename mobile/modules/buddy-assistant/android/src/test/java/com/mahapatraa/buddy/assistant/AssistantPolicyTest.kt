package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class AssistantPolicyTest {
  @Test fun entryIsSingleUseAndExpires() {
    val lease = AssistantEntryLease()
    assertFalse(lease.consume(1, true))
    lease.issue(100)
    assertTrue(lease.consume(101, true))
    assertFalse(lease.consume(102, true))
    lease.issue(1000)
    assertFalse(lease.consume(16000, true))
  }
  @Test fun lockedAttemptConsumesEntry() {
    val lease = AssistantEntryLease()
    lease.issue(100)
    assertFalse(lease.consume(101, false))
    assertFalse(lease.consume(102, true))
  }
  @Test fun privateDraftRequiresTapAuthenticationOwnerAndSingleUse() {
    val lease = PrivateVoiceEntryLease()
    assertTrue(lease.issue("a", "token", "Read my email", 100L, 90000L))
    assertNull(lease.consume("a", 101L, true))
    assertFalse(lease.authorize("wrong", 102L, true))
    assertFalse(lease.authorize("token", 102L, false))
    assertTrue(lease.authorize("token", 103L, true))
    assertNull(lease.consume("a", 104L, false))
    assertEquals("Read my email", lease.consume("a", 105L, true))
    assertNull(lease.consume("a", 106L, true))
  }
  @Test fun privateDraftExpiresCancelsAndCannotCrossAccount() {
    val lease = PrivateVoiceEntryLease()
    assertTrue(lease.issue("a", "first", "Read my emails", 100L, 200L))
    assertFalse(lease.authorize("first", 200L, true))
    assertTrue(lease.issue("a", "second", "Read my emails", 300L, 90000L))
    assertFalse(lease.cancel("first"))
    assertTrue(lease.authorize("second", 301L, true))
    assertNull(lease.consume("b", 302L, true))
    assertNull(lease.consume("a", 303L, true))
    assertTrue(lease.issue("a", "third", "Read my emails", 400L, 90000L))
    lease.reconcile(null)
    assertFalse(lease.authorize("third", 401L, true))
    assertFalse(lease.issue("a", "x", "X".repeat(351), 400L, 90000L))
  }
  @Test fun chargingRequiresAllThreeConditions() {
    for (fg in listOf(false, true)) for (unlocked in listOf(false, true)) for (plugged in listOf(false, true))
      assertEquals(fg && unlocked && plugged, AssistantPolicy.canKeepScreenOn(fg, unlocked, plugged))
    assertEquals(900000L, AssistantPolicy.CHARGING_MS)
  }
}
