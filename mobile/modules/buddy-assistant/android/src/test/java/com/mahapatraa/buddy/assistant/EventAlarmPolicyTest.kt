package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class EventAlarmPolicyTest {
  @Test fun futureAndBounded() {
    val now = 1000000L
    val start = now + 3600000L
    assertTrue(validEventAlarm(start, start - 900000L, now))
    assertTrue(validEventAlarm(start, start, now))
    assertFalse(validEventAlarm(start, now, now))
    assertFalse(validEventAlarm(start, start + 1L, now))
    assertFalse(validEventAlarm(now + EVENT_ALARM_MAX_MS + 1L, now + 1L, now))
    assertFalse(validEventAlarm(now + 8L * 86400000L, now + 1L, now))
  }
  @Test fun staleAndSnooze() {
    val at = 1000000L
    assertFalse(eventAlarmRinging(at, at - 1L))
    assertTrue(eventAlarmRinging(at, at))
    assertFalse(eventAlarmRinging(at, at + EVENT_ALARM_GRACE_MS))
    assertEquals(at + EVENT_ALARM_SNOOZE_MS, eventAlarmSnooze(at + EVENT_ALARM_SNOOZE_MS, at) ?: -1L)
    assertNull(eventAlarmSnooze(at + EVENT_ALARM_SNOOZE_MS - 1L, at))
  }
  @Test fun standaloneValidationAndSnooze() {
    val now = 1000000L
    assertTrue(validStandaloneAlarm("Interview", now + 10000, now))
    assertFalse(validStandaloneAlarm(" Private ", now + 10000, now))
    assertFalse(validStandaloneAlarm("Bad\nlabel", now + 10000, now))
    assertFalse(validStandaloneAlarm("Interview", now, now))
    assertFalse(validStandaloneAlarm("Interview", now + 31L * 86400000L, now))
    assertEquals(now + EVENT_ALARM_SNOOZE_MS, alarmSnooze(true, now, now) ?: -1L)
    assertNull(alarmSnooze(false, now, now))
  }
  @Test fun boundedTombstonesReserveCapacityForPendingOccurrences() {
    assertTrue(standaloneHistoryAvailable(480,31))
    assertFalse(standaloneHistoryAvailable(480,32))
    assertFalse(standaloneHistoryAvailable(512,0))
    assertFalse(standaloneHistoryAvailable(-1,0))
  }
  @Test fun snoozedOccurrenceHasDistinctIdentity() {
    assertNotEquals(eventAlarmIdentity("same-id", 1000), eventAlarmIdentity("same-id", 301000))
    assertNotEquals(eventAlarmIdentity("old-id", 1000), eventAlarmIdentity("new-id", 1000))
  }
}
