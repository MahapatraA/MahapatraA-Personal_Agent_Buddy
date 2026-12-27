package com.mahapatraa.buddy.telephony

import org.junit.Assert.*
import org.junit.Test

class CallLifecyclePolicyTest {
  @Test fun restoresLostNotificationWithoutRepeatedFullScreen() {
    val ledger = CallNotificationLedger()
    assertTrue(ledger.shouldPost(7, true, false))
    assertTrue(ledger.claimFullScreen(7, true, true))
    ledger.markPosted(7, true)
    assertFalse(ledger.shouldPost(7, true, true))
    assertTrue(ledger.shouldPost(7, true, false))
    assertFalse(ledger.claimFullScreen(7, true, true))
    assertTrue(ledger.shouldPost(7, false, true))
    ledger.markPosted(7, false)
    assertFalse(ledger.shouldPost(7, false, true))
    assertTrue(ledger.shouldPost(7, false, false))
    assertFalse(ledger.claimFullScreen(7, false, true))
  }

  @Test fun fullScreenDeniedInitiallyIsNotLaunchedOnLateRecovery() {
    val ledger = CallNotificationLedger()
    assertFalse(ledger.claimFullScreen(7, true, false))
    assertFalse(ledger.claimFullScreen(7, true, true))
    assertTrue(ledger.claimFullScreen(8, true, true))
  }

  @Test fun obsoleteCallIdsArePurgedAndDoNotAffectOtherCalls() {
    val ledger = CallNotificationLedger()
    ledger.claimFullScreen(7, true, true)
    ledger.markPosted(8, false)
    assertEquals(setOf(7), ledger.obsolete(setOf(8)))
    ledger.forget(7)
    assertTrue(ledger.obsolete(setOf(8)).isEmpty())
    assertFalse(ledger.shouldPost(8, false, true))
    ledger.clear()
    assertTrue(ledger.shouldPost(8, false, true))
    assertTrue(ledger.obsolete(emptySet()).isEmpty())
  }

  @Test fun onlyExplicitMissedOutcomeAfterRingingNotifiesExactlyOnce() {
    val tracker = MissedCallTracker()
    assertFalse(tracker.observe(true, false, false))
    assertFalse(tracker.observe(false, true, false))
    assertTrue(tracker.observe(false, true, true))
    assertFalse(tracker.observe(false, true, true))
  }

  @Test fun noMissedNoticeForRejectedAnsweredUnknownOrUnobservedCalls() {
    val tracker = MissedCallTracker()
    assertFalse(tracker.observe(false, true, true))
    for (i in 1..3) {
      val observed = MissedCallTracker()
      assertFalse(observed.observe(true, false, false))
      assertFalse(observed.observe(false, false, false))
      assertFalse(observed.observe(false, true, false))
    }
  }
}
