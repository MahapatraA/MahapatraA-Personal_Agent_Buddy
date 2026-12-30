package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class PublicVoicePolicyTest {
  @Test fun identifiesExplicitPrivateReadsWithoutPublicToolAccess() {
    for (text in listOf("What is my next meeting?", "Who called me?", "Read the second email", "What other unread emails do I have?", "Search the web for my inbox", "Check Gmail", "Search emails from recruiter@example.org", "What emails did I receive from recruiter@example.org yesterday?", "Show me Calendar events between 2026-12-01 and 2026-12-10", "List reminders", "Show calendar", "Read saved memories"))
      assertTrue(text, PublicVoicePolicy.privateReadRequest(text))
    assertFalse(PublicVoicePolicy.privateReadRequest("Search the web for cricket"))
    assertFalse(PublicVoicePolicy.privateReadRequest("Schedule interview tomorrow at ten AM"))
  }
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

  @Test fun lockedCalendarOnlyAllowsScopedConfirmationAndLiveAlarm() {
    assertTrue(PublicVoicePolicy.calendarUtterance("Buddy, I have an interview tomorrow at ten am remind me before fifteen minutes"))
    assertTrue(PublicVoicePolicy.calendarUtterance("Schedule interview tomorrow at 10 am remind me 15 minutes before"))
    assertTrue(PublicVoicePolicy.confirmsEvent("Yes confirm event."))
    assertFalse(PublicVoicePolicy.confirmsEvent("yes"))
    assertFalse(PublicVoicePolicy.confirmsEvent("do not confirm event"))
    assertFalse(PublicVoicePolicy.calendarUtterance("Read my calendar"))
    assertFalse(PublicVoicePolicy.calendarUtterance("Call Maa"))
    assertTrue(PublicVoicePolicy.mayScheduleAlarm(2, true, true))
    assertFalse(PublicVoicePolicy.mayScheduleAlarm(1, true, true))
    assertFalse(PublicVoicePolicy.mayScheduleAlarm(2, false, true))
    assertFalse(PublicVoicePolicy.mayScheduleAlarm(3, true, false))
    assertTrue(PublicVoicePolicy.mayScheduleAlarm(7, true, true))
    assertFalse(PublicVoicePolicy.mayScheduleAlarm(8, true, true))
  }

  @Test fun scopedCalendarClarificationPassesOnlyIntendedPartialCommands() {
    for (command in listOf("Schedule my interview", "Schedule interview tomorrow", "Create an event", "Arrange an interview",
      "Remind me fifteen minutes before", "Remind me 15 minutes", "Remind me before 2 hours", "Remind me half an hour before", "Remind me at the start time",
      "My interview is next Friday at noon remind me half an hour before"))
      assertTrue(command, PublicVoicePolicy.calendarUtterance(command))
    for (command in listOf("Schedule a reminder in 15 minutes", "Set alarm for 10 am", "Remind me in 20 minutes",
      "Remind me to send email", "Read my calendar", "Call Maa", "Send an email"))
      assertFalse(command, PublicVoicePolicy.calendarUtterance(command))
    assertTrue(PublicVoicePolicy.requiresUnlock("Schedule my interview"))
    assertTrue(PublicVoicePolicy.requiresUnlock("Remind me fifteen minutes before"))
    assertFalse(PublicVoicePolicy.mayScheduleAlarm(PublicVoicePolicy.CALENDAR, false, true))
  }

  @Test fun standaloneAlarmScopeIsIndependentAndRequiresExactConfirmation() {
    assertTrue(PublicVoicePolicy.reminderUtterance("Hey Buddy, remind me to study in 20 minutes"))
    assertTrue(PublicVoicePolicy.reminderUtterance("Set an alarm for 10 am"))
    assertTrue(PublicVoicePolicy.confirmsReminder("confirm alarm."))
    assertFalse(PublicVoicePolicy.confirmsReminder("yes"))
    assertFalse(PublicVoicePolicy.confirmsReminder("confirm event"))
    assertFalse(PublicVoicePolicy.reminderUtterance("Read my email"))
    assertTrue(PublicVoicePolicy.mayScheduleStandalone(8, true, true))
    assertTrue(PublicVoicePolicy.mayScheduleStandalone(15, true, true))
    assertFalse(PublicVoicePolicy.mayScheduleStandalone(2, true, true))
    assertFalse(PublicVoicePolicy.mayScheduleStandalone(8, false, true))
    assertFalse(PublicVoicePolicy.mayScheduleStandalone(8, true, false))
    assertTrue(PublicVoicePolicy.validScopes(16))
    assertFalse(PublicVoicePolicy.validScopes(32))
    assertTrue(PublicVoicePolicy.callRecovery(16, true))
    assertTrue(PublicVoicePolicy.callRecovery(4, true))
    assertFalse(PublicVoicePolicy.callRecovery(16, false))
    assertFalse(PublicVoicePolicy.callRecovery(0, true))
    assertFalse(PublicVoicePolicy.hasScope(16, PublicVoicePolicy.CALL))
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
