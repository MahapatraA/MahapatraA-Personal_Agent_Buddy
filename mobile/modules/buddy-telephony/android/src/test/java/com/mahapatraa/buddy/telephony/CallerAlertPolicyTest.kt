package com.mahapatraa.buddy.telephony

import org.junit.Assert.*
import org.junit.Test

class CallerAlertPolicyTest {
  private val defaults = CallerAlertPolicy.Rules("name", "generic", null, emptyList())

  @Test fun callerLabelsAreLocalSafeAndAmbiguityIsGeneric() {
    assertEquals("Incoming call from Maa.", CallerAlertPolicy.text(defaults, "Maa", 12))
    assertEquals("Incoming call from an unidentified caller.", CallerAlertPolicy.text(defaults, null, 12))
    assertNull(CallerAlertPolicy.text(defaults, "+919999999999", 12))
    assertNull(CallerAlertPolicy.text(defaults, "<speak>Maa</speak>", 12))
    assertNull(CallerAlertPolicy.text(defaults, "Maa\nDad", 12))
    assertNull(CallerAlertPolicy.text(defaults, "Maa", 1440))
  }

  @Test fun quietHoursAndOverridesMatchTheForegroundPolicy() {
    val rules = defaults.copy(quiet = CallerAlertPolicy.Quiet(1320, 480), overrides = listOf(
      CallerAlertPolicy.Rule("Maa", "name", true), CallerAlertPolicy.Rule("Dad", "off", false),
      CallerAlertPolicy.Rule("Café", "generic", false)))
    assertNull(CallerAlertPolicy.text(rules, "Friend", 1320))
    assertNull(CallerAlertPolicy.text(rules, null, 479))
    assertEquals("Incoming call from MAA.", CallerAlertPolicy.text(rules, "MAA", 0))
    assertEquals("Incoming call from Friend.", CallerAlertPolicy.text(rules, "Friend", 480))
    assertNull(CallerAlertPolicy.text(rules, "Dad", 720))
    assertEquals("Incoming call.", CallerAlertPolicy.text(rules, "Café", 720))
  }

  @Test fun invalidRulesNeverSpeak() {
    assertNull(CallerAlertPolicy.text(defaults.copy(identified = "answer"), "Maa", 720))
    assertNull(CallerAlertPolicy.text(defaults.copy(quiet = CallerAlertPolicy.Quiet(60, 60)), "Maa", 720))
    assertNull(CallerAlertPolicy.text(defaults.copy(overrides = listOf(
      CallerAlertPolicy.Rule("Maa", "name", false), CallerAlertPolicy.Rule("maa", "generic", true))), "Maa", 720))
  }

  @Test fun leaseSurvivesBenignUpdatesButNotAnotherCallOrExpiry() {
    val first = Any(); val replacement = Any()
    val lease = RingingVoiceLease(first, "token", 100L)
    assertTrue(lease.valid(first, 50L))
    assertTrue(lease.valid(first, 99L))
    assertFalse(lease.valid(replacement, 50L))
    assertFalse(lease.valid(null, 50L))
    assertFalse(lease.valid(first, 100L))
    assertNull(lease.consume(first, 99L, "wrong", "answer"))
    assertSame(first, lease.consume(first, 99L, "token", "answer"))
    assertNull(lease.consume(first, 99L, "token", "reject"))
    assertFalse(lease.valid(first, 99L))
  }

  @Test fun expiredOrIneligibleGrantIsConsumedWithoutDispatch() {
    val first = Any()
    val lease = RingingVoiceLease(first, "t", 100L)
    assertNull(lease.consume(Any(), 50L, "t", "answer"))
    assertNull(lease.consume(first, 51L, "t", "answer"))
    assertNull(RingingVoiceLease(first, "t", 100L).consume(first, 100L, "t", "answer"))
    assertNull(RingingVoiceLease(first, "t", 100L).consume(first, 99L, "t", "hold"))
  }

  @Test fun startupRecoveryHasOneRetryAndRequiresLiveGrant() {
    assertTrue(DialerPolicy.retryStartup(true, 0, true))
    assertFalse(DialerPolicy.retryStartup(false, 0, true))
    assertFalse(DialerPolicy.retryStartup(true, 1, true))
    assertFalse(DialerPolicy.retryStartup(true, 0, false))
  }
}
