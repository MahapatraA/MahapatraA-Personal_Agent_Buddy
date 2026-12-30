package com.mahapatraa.buddy.assistant

import java.time.Instant
import org.junit.Assert.*
import org.junit.Test

class BriefingAlarmPolicyTest {
  private fun ms(s: String) = Instant.parse(s).toEpochMilli()
  @Test fun multipleIndiaSlotsAndDayRollover() {
    val slots = listOf("08:00", "21:57")
    assertEquals(BriefingOccurrence(ms("2026-12-27T16:27:00Z"), "2026-12-27", "21:57"),
      nextBriefingOccurrence(slots, "Asia/Kolkata", ms("2026-12-27T16:26:00Z")))
    assertEquals(BriefingOccurrence(ms("2026-12-28T02:30:00Z"), "2026-12-28", "08:00"),
      nextBriefingOccurrence(slots, "Asia/Kolkata", ms("2026-12-27T16:27:00Z")))
  }
  @Test fun caseInsensitiveIanaIdentifiersMatchServer() {
    val now = ms("2026-12-27T16:26:00Z")
    assertEquals(nextBriefingOccurrence(listOf("21:57"), "Asia/Kolkata", now),
      nextBriefingOccurrence(listOf("21:57"), "asia/kolkata", now))
    assertEquals(nextBriefingOccurrence(listOf("21:57"), "UTC", now),
      nextBriefingOccurrence(listOf("21:57"), "utc", now))
  }
  @Test fun gapCoalescesAndOverlapOnlyFirst() {
    assertEquals(BriefingOccurrence(ms("2026-03-08T07:00:00Z"), "2026-03-08", "02:15"),
      nextBriefingOccurrence(listOf("02:45", "02:15", "03:00"), "America/New_York", ms("2026-03-08T06:00:00Z")))
    assertEquals(BriefingOccurrence(ms("2026-11-01T05:30:00Z"), "2026-11-01", "01:30"),
      nextBriefingOccurrence(listOf("01:30"), "America/New_York", ms("2026-11-01T04:00:00Z")))
    assertEquals("2026-11-02",
      nextBriefingOccurrence(listOf("01:30"), "America/New_York", ms("2026-11-01T05:31:00Z"))?.date)
  }
  @Test fun rejectsStaleAndFutureInvitations() {
    assertFalse(currentBriefing(0, 100))
    assertFalse(currentBriefing(100, 99))
    assertTrue(currentBriefing(100, 100))
    assertFalse(currentBriefing(100, 100 + BRIEFING_INVITATION_MS))
  }
  @Test fun recoveryDoesNotAdvanceEarlyOrReplayConsumedSlots() {
    val at = ms("2026-12-27T16:27:00Z")
    assertEquals(BriefingDisposition.FUTURE, briefingDisposition(at, at - 1, 0))
    assertEquals(BriefingDisposition.DUE, briefingDisposition(at, at + BRIEFING_INVITATION_MS - 1, 0))
    assertEquals(BriefingDisposition.EXPIRED, briefingDisposition(at, at + BRIEFING_INVITATION_MS, 0))
    assertEquals(BriefingDisposition.INVALID, briefingDisposition(at, at - 100, at))
    assertEquals(BriefingDisposition.INVALID, briefingDisposition(at, at, at))
    assertEquals(BriefingDisposition.INVALID, briefingDisposition(0, at, 0))
  }
  @Test fun snoozeNeverExtendsAuthorityOrReplays() {
    val at=ms("2026-12-27T16:27:00Z")
    assertEquals(at+60_000L,briefingSnoozeAt(at,at,at+BRIEFING_LEASE_MS,at+600_000L,false))
    assertNull(briefingSnoozeAt(at,at,at+BRIEFING_LEASE_MS,0,true))
    assertNull(briefingSnoozeAt(at,at+240_000L,at+BRIEFING_LEASE_MS,0,false))
    assertNull(briefingSnoozeAt(at,at,at+30_000L,0,false))
    assertNull(briefingSnoozeAt(at,at,at+BRIEFING_LEASE_MS,at+30_000L,false))
  }
  @Test fun snoozeRecoverySurvivesRebootAndRejectsEarlyReplayOrRevocation() {
    val at=ms("2026-12-27T16:27:00Z")
    val due=at+60_000L
    val lease=at+BRIEFING_LEASE_MS
    assertEquals(BriefingDisposition.FUTURE,recoverBriefingSnooze(at,due,at+20_000L,lease,0,true))
    assertEquals(BriefingDisposition.DUE,recoverBriefingSnooze(at,due,due,lease,0,true))
    assertEquals(BriefingDisposition.INVALID,recoverBriefingSnooze(at,due,at-1,lease,0,true))
    assertEquals(BriefingDisposition.INVALID,recoverBriefingSnooze(at,due,due,lease,0,false))
    assertEquals(BriefingDisposition.INVALID,recoverBriefingSnooze(at,due,due,due,0,true))
    assertEquals(BriefingDisposition.INVALID,recoverBriefingSnooze(at,due,at+BRIEFING_INVITATION_MS,lease,0,true))
    assertEquals(BriefingDisposition.INVALID,recoverBriefingSnooze(at,due,due,lease,due,true))
  }
  @Test(expected = IllegalArgumentException::class) fun duplicateSlotsRejected() {
    nextBriefingOccurrence(listOf("08:00", "08:00"), "UTC", 100)
  }
}
