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

  @Test fun boundedSessionAndCharger() {
    assertTrue(HandsFreeWakePolicy.canListen(100, 200, 0, 0, true, true))
    assertTrue(HandsFreeWakePolicy.canListen(100, 200, 0, 0, false, false))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, 0, 0, true, false))
    assertFalse(HandsFreeWakePolicy.canListen(200, 200, 0, 0, false, true))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, HandsFreeWakePolicy.MAX_ATTEMPTS, 0, false, true))
    assertFalse(HandsFreeWakePolicy.canListen(100, 200, 0, HandsFreeWakePolicy.MAX_FAILURES, false, true))
  }
}
