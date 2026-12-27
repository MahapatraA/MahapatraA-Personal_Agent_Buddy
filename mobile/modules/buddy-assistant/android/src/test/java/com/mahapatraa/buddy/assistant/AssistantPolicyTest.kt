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
  @Test fun chargingRequiresAllThreeConditions() {
    for (fg in listOf(false, true)) for (unlocked in listOf(false, true)) for (plugged in listOf(false, true))
      assertEquals(fg && unlocked && plugged, AssistantPolicy.canKeepScreenOn(fg, unlocked, plugged))
    assertEquals(900000L, AssistantPolicy.CHARGING_MS)
  }
}
