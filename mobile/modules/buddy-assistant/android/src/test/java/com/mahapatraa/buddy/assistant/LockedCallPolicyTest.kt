package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class LockedCallPolicyTest {
  @Test fun routingAndExactNames() {
    for (command in listOf("Call Maa", "Hey Buddy, call Maa.", "Could you please dial contact Maa", "Make a call to Maa")) {
      assertTrue(command, LockedCallPolicy.handles(command))
      assertEquals("Maa", LockedCallPolicy.contact(command))
    }
    assertTrue(LockedCallPolicy.nameMatches("Maa", "MAA"))
    assertTrue(LockedCallPolicy.nameMatches("Café", "Café"))
    assertFalse(LockedCallPolicy.nameMatches("Cafe", "Café"))
    assertNull(LockedCallPolicy.contact("Call Maa and summarize emails"))
    assertFalse(LockedCallPolicy.nameMatches("Maa", "Maa office"))
    for (command in listOf("Call 1234567890", "Call *123#", "Call Maa and then send email", "Call me", "Answer call", "Confirm call")) {
      assertTrue(command, LockedCallPolicy.handles(command))
      assertNull(command, LockedCallPolicy.contact(command))
    }
    assertFalse(LockedCallPolicy.handles("What is the Taj Mahal?"))
  }
  @Test fun rejectsUnsafeNumberSyntax() {
    assertEquals("+919876543210", LockedCallPolicy.number("+91 (98765) 43210"))
    for (number in listOf("112", "911", "*123#", "1234567;123", "1234567,123", "tel:1234567", "1234567#")) assertNull(number, LockedCallPolicy.number(number))
  }
  @Test fun confirmationMustBeExactFreshAndBoundToSameContact() {
    val contact = LockedCallPolicy.Contact("Maa", "+919876543210")
    val pending = LockedCallPolicy.Pending(contact, 100)
    assertTrue(LockedCallPolicy.mayConfirm(pending, "Confirm call", 99, true, contact))
    assertFalse(LockedCallPolicy.mayConfirm(pending, "yes", 99, true, contact))
    assertFalse(LockedCallPolicy.mayConfirm(pending, "Confirm call", 100, true, contact))
    assertFalse(LockedCallPolicy.mayConfirm(pending, "Confirm call", 99, false, contact))
    assertFalse(LockedCallPolicy.mayConfirm(pending, "Confirm call", 99, true, contact.copy(number = "123456789")))
    assertFalse(LockedCallPolicy.mayConfirm(null, "Confirm call", 99, true, contact))
    assertTrue(LockedCallPolicy.cancels("cancel call"))
    assertTrue(PublicVoicePolicy.hasScope(4, PublicVoicePolicy.CALL))
    assertFalse(PublicVoicePolicy.hasScope(3, PublicVoicePolicy.CALL))
    assertFalse(PublicVoicePolicy.hasScope(12, PublicVoicePolicy.CALL))
  }
}
