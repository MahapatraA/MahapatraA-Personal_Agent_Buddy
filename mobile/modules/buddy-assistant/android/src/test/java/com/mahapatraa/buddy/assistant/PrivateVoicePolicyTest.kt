package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class PrivateVoicePolicyTest {
  @Test fun localCallRangeMustBePastAndBounded() {
    val now=100L*86400000L
    assertTrue(PrivateVoicePolicy.callRange(now-86400000L,now,now))
    assertFalse(PrivateVoicePolicy.callRange(now-32L*86400000L,now,now))
    assertFalse(PrivateVoicePolicy.callRange(now,now-1,now))
    assertFalse(PrivateVoicePolicy.callRange(now,now+600000,now))
  }
  @Test fun scopesMustBeExplicitAndUnique() {
    assertTrue(PrivateVoicePolicy.validScopes(listOf("email", "alarm")))
    assertFalse(PrivateVoicePolicy.validScopes(emptyList()))
    assertFalse(PrivateVoicePolicy.validScopes(listOf("email", "email")))
    assertFalse(PrivateVoicePolicy.validScopes(listOf("calendar-write")))
  }
  @Test fun deadlinesCannotBeExtendedAndStaleCallbacksCannotRead() {
    assertEquals(121000L, PrivateVoicePolicy.deadline(1000, 5000, 120, 120))
    assertNull(PrivateVoicePolicy.deadline(1000, 121000, 120, 120))
    assertNull(PrivateVoicePolicy.deadline(1000, 2000, 121, 120))
    assertNull(PrivateVoicePolicy.deadline(1000, 2000, 0, 120))
    assertTrue(PrivateVoicePolicy.canRead(1000, 2000, true, true))
    assertFalse(PrivateVoicePolicy.canRead(2000, 2000, true, true))
    assertFalse(PrivateVoicePolicy.canRead(1000, 2000, false, true))
    assertFalse(PrivateVoicePolicy.canRead(1000, 2000, true, false))
    assertTrue(PrivateVoicePolicy.canStartTurn(7))
    assertFalse(PrivateVoicePolicy.canStartTurn(8))
    assertFalse(PrivateVoicePolicy.token("access.jwt.value"))
    assertTrue(PrivateVoicePolicy.token("x".repeat(43)))
  }
  @Test fun privateInterruptionCannotPreserveParentForPublicRearm() {
    assertTrue(PrivateVoicePolicy.mustRevoke(false,true))
    assertTrue(PrivateVoicePolicy.mustRevoke(true,false))
    assertFalse(PrivateVoicePolicy.mustRevoke(false,false))
  }
  @Test fun historyRequiresAllFourIndependentGates() {
    assertTrue(PrivateVoicePolicy.historyAllowed(true,true,true,true))
    assertFalse(PrivateVoicePolicy.historyAllowed(false,true,true,true))
    assertFalse(PrivateVoicePolicy.historyAllowed(true,false,true,true))
    assertFalse(PrivateVoicePolicy.historyAllowed(true,true,false,true))
    assertFalse(PrivateVoicePolicy.historyAllowed(true,true,true,false))
  }
}
