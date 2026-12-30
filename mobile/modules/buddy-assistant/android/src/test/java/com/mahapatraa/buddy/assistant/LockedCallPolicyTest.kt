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
  @Test fun boundedNameAndContextualSelection() {
    assertEquals(2, ContactMatchPolicy.rank("Maa","MAA"))
    assertEquals(1, ContactMatchPolicy.rank("Ani Mah","Anish Mahapatra"))
    assertEquals(0, ContactMatchPolicy.rank("nish","Anish"))
    assertEquals(0, ContactMatchPolicy.rank("Ani Ani","Anish Mahapatra"))
    assertEquals("Anish", LockedCallPolicy.contact("Ring Anish"))
    assertTrue(LockedCallPolicy.lookupOnly("Find contact Anish"))
    assertTrue(LockedCallPolicy.contextual("Call them"))
    assertNull(LockedCallPolicy.contact("Call them"))
    val a=LockedCallPolicy.Contact("Anish Das","9876543210")
    val b=LockedCallPolicy.Contact("Anish Mahapatra","9876543211")
    val options=requireNotNull(LockedCallPolicy.safeOptions(listOf(a,b)))
    val choices=LockedCallPolicy.Choices(options,100,"Anish")
    val selected=LockedCallPolicy.select(choices,"Call the second one",50,options)
    assertEquals(b,selected?.contact)
    assertEquals("Anish",selected?.query)
    assertFalse(LockedCallPolicy.mayConfirmOptions(selected,"Confirm call",51,true,listOf(b)))
    assertTrue(LockedCallPolicy.mayConfirmOptions(selected,"Confirm call",51,true,options))
  }

  @Test fun microphoneClaimCannotBeReleasedByStaleActivity() {
    val claim=CallMicClaim()
    assertTrue(claim.reserve("first"))
    assertFalse(claim.reserve("second"))
    claim.release("second")
    assertEquals("first",claim.token)
    claim.release("first")
    assertTrue(claim.reserve("second"))
    claim.release("first")
    assertEquals("second",claim.token)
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
  }

  @Test fun disambiguationRequiresExplicitChoiceAndSeparateConfirmation() {
    val first = LockedCallPolicy.Contact("Maa", "+919876543210")
    val second = LockedCallPolicy.Contact("Maa", "+919876543211")
    val options = requireNotNull(LockedCallPolicy.safeOptions(listOf(second, first, second)))
    assertEquals(listOf(first, second), options)
    val choices = LockedCallPolicy.Choices(options, 100)
    val selected = requireNotNull(LockedCallPolicy.select(choices, "choose number two", 50, options))
    assertEquals(second, selected.contact)
    assertEquals(100L, selected.expires)
    assertFalse(LockedCallPolicy.mayConfirmOptions(selected, "choose number two", 60, true, options))
    assertTrue(LockedCallPolicy.mayConfirmOptions(selected, "confirm call", 60, true, options))
    assertFalse(LockedCallPolicy.mayConfirmOptions(selected, "confirm call", 100, true, options))
    assertFalse(LockedCallPolicy.mayConfirmOptions(selected, "confirm call", 60, true, listOf(second)))
    assertFalse(LockedCallPolicy.mayConfirmOptions(selected, "confirm call", 60, false, options))
    assertNull(LockedCallPolicy.select(choices, "choose number three", 50, options))
    assertNull(LockedCallPolicy.select(choices, "choose number two", 100, options))
    assertNull(LockedCallPolicy.select(choices, "choose number two", 50, listOf(second)))
    assertNull(LockedCallPolicy.select(choices, "choose number two then call", 50, options))
    assertNull(LockedCallPolicy.safeOptions(listOf(first, first.copy(number = "+918765543210"))))
    assertNull(LockedCallPolicy.safeOptions(listOf(first, second, first.copy(number = "1234567"), first.copy(number = "1234568"))))
  }

  @Test fun callAndStandaloneAlarmScopesAreIndependent() {
    val call = PublicVoicePolicy.CALL
    val reminder = PublicVoicePolicy.REMINDER
    assertTrue(PublicVoicePolicy.hasScope(call, call))
    assertFalse(PublicVoicePolicy.hasScope(PublicVoicePolicy.WEB or PublicVoicePolicy.CALENDAR, call))
    assertFalse(PublicVoicePolicy.hasScope(reminder, call))
    assertFalse(PublicVoicePolicy.hasScope(call, reminder))
    assertTrue(PublicVoicePolicy.hasScope(call or reminder, call))
    assertTrue(PublicVoicePolicy.hasScope(call or reminder, reminder))
    // Unknown bits must still invalidate the entire grant, even with CALL set.
    assertFalse(PublicVoicePolicy.hasScope(32 or call, call))
    assertFalse(PublicVoicePolicy.hasScope(-1, call))
  }
}
