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
  @Test fun assistantCanAuthorizeHistoryWithoutGrantingPhoneRoleOrBypassingCandidate() {
    assertTrue(MissedCallPolicy.eligibleRole(false,true))
    assertTrue(MissedCallPolicy.eligibleRole(true,false))
    assertFalse(MissedCallPolicy.eligibleRole(false,false))
    assertTrue(MissedCallPolicy.allowed(true,MissedCallPolicy.eligibleRole(false,true),true,true))
    assertFalse(MissedCallPolicy.allowed(false,MissedCallPolicy.eligibleRole(false,true),true,true))
    assertFalse(MissedCallPolicy.allowed(true,MissedCallPolicy.eligibleRole(false,true),true,false))
  }
  @Test fun reportsOnlyEligibleRoleSetupAndPermission() {
    assertEquals("candidateRequired",MissedCallPolicy.status(false,true,true,true,true,true))
    assertEquals("unsupported",MissedCallPolicy.status(true,false,true,true,true,true))
    assertEquals("foregroundRequired",MissedCallPolicy.status(true,true,false,true,true,true))
    assertEquals("roleUnavailable",MissedCallPolicy.status(true,true,true,false,false,false))
    assertEquals("roleRequired",MissedCallPolicy.status(true,true,true,true,false,true))
    assertEquals("permissionRequired",MissedCallPolicy.status(true,true,true,true,true,false))
    assertEquals("available",MissedCallPolicy.status(true,true,true,true,true,true))
  }
  @Test fun hidesRestrictedPresentationAndRejectsMalformedNumbers() {
    assertNull(MissedCallPolicy.number("+123456",false))
    assertNull(MissedCallPolicy.name("Private",false))
    assertEquals("+123456",MissedCallPolicy.number("+123 456",true))
    assertNull(MissedCallPolicy.number("",true))
    assertNull(MissedCallPolicy.number("++123",true))
  }
}
