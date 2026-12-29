package com.mahapatraa.buddy.telephony

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DialerPolicyTest {
  @Test fun exactCommands() {
    listOf("answer", "Buddy, answer call", "Answer the call.").forEach { assertEquals("answer", DialerPolicy.command(it)) }
    listOf("reject call", "Decline this call", "Buddy, reject!").forEach { assertEquals("reject", DialerPolicy.command(it)) }
    listOf("don't answer", "answer or reject", "please answer the call", "hang up", "reject my last call", "answer? reject")
      .forEach { assertNull(DialerPolicy.command(it)) }
  }

  @Test fun automaticIncomingRequiresFullWakeAndExactAction() {
    assertEquals("answer", DialerPolicy.automaticCommand("Hey Buddy, answer call."))
    assertEquals("reject", DialerPolicy.automaticCommand("Hey Buddy decline the call"))
    assertEquals("answer", DialerPolicy.automaticCommand("Hey Buddy pick up the call"))
    assertEquals("answer", DialerPolicy.automaticCommand("Hey Buddy accept this call"))
    listOf("answer call", "Buddy answer call", "Hey Buddy answer", "Hey Buddy answer or reject call",
      "Do not say Hey Buddy answer call", "Hey Buddy reject call and dial Maa").forEach {
        assertNull(DialerPolicy.automaticCommand(it))
      }
  }

  @Test fun incomingConsentHasOnlyExplicitBoundedDurations() {
    assertEquals(900_000L, DialerPolicy.incomingLeaseMillis(15))
    assertEquals(3_600_000L, DialerPolicy.incomingLeaseMillis(60))
    assertEquals(28_800_000L, DialerPolicy.incomingLeaseMillis(480))
    listOf(-1, 0, 1, 481, Int.MAX_VALUE).forEach { assertNull(DialerPolicy.incomingLeaseMillis(it)) }
  }

  @Test fun onlySafeDialPrefill() {
    assertEquals("+919999999999", DialerPolicy.number("+919999999999"))
    assertEquals("123", DialerPolicy.number("123"))
    listOf("", "12;3", "*123#", "tel:123", "12,3", " 123", "123\n", "1".repeat(16))
      .forEach { assertNull(DialerPolicy.number(it)) }
  }
}
