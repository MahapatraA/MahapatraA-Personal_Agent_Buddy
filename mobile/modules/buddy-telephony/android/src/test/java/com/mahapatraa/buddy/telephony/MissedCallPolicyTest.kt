package com.mahapatraa.buddy.telephony

import org.junit.Assert.*
import org.junit.Test

class MissedCallPolicyTest {
  @Test fun requiresEveryCapability() {
    assertTrue(MissedCallPolicy.allowed(true,true,true,true))
    assertFalse(MissedCallPolicy.allowed(false,true,true,true))
    assertFalse(MissedCallPolicy.allowed(true,false,true,true))
    assertFalse(MissedCallPolicy.allowed(true,true,false,true))
    assertFalse(MissedCallPolicy.allowed(true,true,true,false))
  }
  @Test fun hidesRestrictedPresentationAndRejectsMalformedNumbers() {
    assertNull(MissedCallPolicy.number("+123456",false))
    assertNull(MissedCallPolicy.name("Private",false))
    assertEquals("+123456",MissedCallPolicy.number("+123 456",true))
    assertNull(MissedCallPolicy.number("",true))
    assertNull(MissedCallPolicy.number("++123",true))
  }
}
