package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class PublicVoicePolicyTest {
  @Test fun secureOriginAndScopedCredential() {
    val token = "X".repeat(43)
    assertTrue(PublicVoicePolicy.validGrant("https://buddy.example", token))
    assertFalse(PublicVoicePolicy.validGrant("http://buddy.example", token))
    assertFalse(PublicVoicePolicy.validGrant("https://x@y.example", token))
    assertFalse(PublicVoicePolicy.validGrant("https://buddy.example/other", token))
    assertFalse(PublicVoicePolicy.validGrant("https://buddy.example?x=y", token))
    assertFalse(PublicVoicePolicy.validGrant("https://buddy.example", "access.jwt.value"))
  }

  @Test fun rearmRequiresConsentLiveLeaseAndSuccessfulContextReset() {
    assertEquals(PublicVoicePolicy.SpokenEnd.CONVERSATION, PublicVoicePolicy.spokenEnd("End voice chat."))
    assertEquals(PublicVoicePolicy.SpokenEnd.CONVERSATION, PublicVoicePolicy.spokenEnd("Rearm Hey Buddy"))
    assertEquals(PublicVoicePolicy.SpokenEnd.DISARM, PublicVoicePolicy.spokenEnd("Stop listening"))
    assertEquals(PublicVoicePolicy.SpokenEnd.NONE, PublicVoicePolicy.spokenEnd("Explain stop listening"))
    assertTrue(PublicVoicePolicy.canRearm(true, true, true))
    assertFalse(PublicVoicePolicy.canRearm(false, true, true))
    assertFalse(PublicVoicePolicy.canRearm(true, false, true))
    assertFalse(PublicVoicePolicy.canRearm(true, true, false))
  }

  @Test fun exactStopAndPrivateCommandGate() {
    assertTrue(PublicVoicePolicy.stop("End voice chat."))
    assertTrue(PublicVoicePolicy.stop("Stop listening"))
    assertFalse(PublicVoicePolicy.stop("How do I stop listening to music?"))
    for (command in listOf("Call Maa", "Can you call Maa", "Summarise Gmail", "What is on my calendar?", "Set alarm for seven"))
      assertTrue(command, PublicVoicePolicy.requiresUnlock(command))
    assertFalse(PublicVoicePolicy.requiresUnlock("What is the Taj Mahal?"))
  }
}
