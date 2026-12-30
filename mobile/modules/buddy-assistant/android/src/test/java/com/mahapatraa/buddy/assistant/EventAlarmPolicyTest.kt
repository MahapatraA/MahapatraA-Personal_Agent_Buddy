package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class EventAlarmPolicyTest {
  @Test fun equivalentCrossEntryStandaloneOnlyMatchesSameEffect() {
    val rule=RecurringAlarmRule("UTC","08:00",listOf(1,3))
    assertTrue(equivalentStandaloneAlarm("INTERVIEW!",1000,null,"Interview",1000,null))
    assertFalse(equivalentStandaloneAlarm("Interview",1000,null,"Interview",2000,null))
    assertFalse(equivalentStandaloneAlarm("Interview",1000,null,"Round two",1000,null))
    assertTrue(equivalentStandaloneAlarm("Interview",1000,rule,"Interview",2000,rule))
    assertFalse(equivalentStandaloneAlarm("Interview",1000,rule,"Interview",1000,rule.copy(days=listOf(2))))
  }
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
  private fun instant(value: String) = java.time.Instant.parse(value).toEpochMilli()
  @Test fun recurrenceWeekdayDstAndClockRollback() {
    val daily = RecurringAlarmRule("America/New_York","02:30",(1..7).toList())
    assertEquals(instant("2027-03-14T07:00:00Z"), nextRecurringAlarm(daily,instant("2027-03-13T08:00:00Z")))
    val overlap = RecurringAlarmRule("America/New_York","01:30",listOf(7))
    val first = instant("2027-11-07T05:30:00Z")
    assertEquals(first,nextRecurringAlarm(overlap,first-1))
    assertEquals(instant("2027-11-14T06:30:00Z"),nextRecurringAlarm(overlap,first))
    assertEquals(instant("2027-11-14T06:30:00Z"),recurringAdvance(overlap,first,first,null,first-60000))
  }
  @Test fun recurrenceRecoveryAndSnoozeDoNotOverlap() {
    val rule=RecurringAlarmRule("UTC","08:00",(1..7).toList())
    val at=instant("2031-01-01T08:00:00Z")
    val next=at+86400000
    assertEquals(next,recurringAdvance(rule,at,at,next,next+1000))
    assertEquals(next+86400000,recurringAdvance(rule,at,at,next,next+EVENT_ALARM_GRACE_MS))
    assertNull(recurringSnooze(next-EVENT_ALARM_SNOOZE_MS,next))
    assertEquals(at+EVENT_ALARM_SNOOZE_MS,recurringSnooze(at,next))
  }
  @Test fun calendarReconciliationRejectsStaleOrUnboundSnapshots() {
    assertTrue(matchingCalendarAlarm("binding","binding",1000,1000,500,500,false))
    assertFalse(matchingCalendarAlarm(null,"binding",1000,1000,500,500,false))
    assertFalse(matchingCalendarAlarm("other","binding",1000,1000,500,500,false))
    assertFalse(matchingCalendarAlarm("binding","binding",1000,1000,800,500,false))
    assertFalse(matchingCalendarAlarm("binding","binding",1000,1000,500,500,true))
  }

  @Test fun recurringEditRejectsStaleOccurrenceAndNonRecurringAlarm() {
    assertTrue(matchingRecurringAlarm("id","id",1000,1000,500,500,true,true))
    assertFalse(matchingRecurringAlarm("new","id",1000,1000,500,500,true,true))
    assertFalse(matchingRecurringAlarm("id","id",1000,1000,800,500,true,true))
    assertFalse(matchingRecurringAlarm("id","id",1000,1000,500,500,true,false))
    assertFalse(matchingRecurringAlarm("id","id",1000,1000,500,500,false,true))
  }
  @Test fun backgroundWatchRejectsOtherConnectionOrEvent() {
    assertTrue(matchingWatchScope("binding","binding","e1",setOf("e1","e2")))
    assertFalse(matchingWatchScope("binding","new","e1",setOf("e1","e2")))
    assertFalse(matchingWatchScope("binding","binding","e3",setOf("e1","e2")))
  }
}
