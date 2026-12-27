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
  @Test(expected = IllegalArgumentException::class) fun duplicateSlotsRejected() {
    nextBriefingOccurrence(listOf("08:00", "08:00"), "UTC", 100)
  }
}
