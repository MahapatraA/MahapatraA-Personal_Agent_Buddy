package com.mahapatraa.buddy.assistant

internal const val EVENT_ALARM_GRACE_MS = 120000L
internal const val EVENT_ALARM_MAX_MS = 366L * 86400000L
internal const val EVENT_ALARM_SNOOZE_MS = 300000L
internal fun validEventAlarm(start: Long, at: Long, now: Long) =
  at > now && start >= at && start - now <= EVENT_ALARM_MAX_MS &&
    start - at <= 7L * 86400000L
internal fun eventAlarmRinging(at: Long, now: Long) = now >= at && now - at < EVENT_ALARM_GRACE_MS
internal fun eventAlarmSnooze(start: Long, now: Long): Long? =
  (now + EVENT_ALARM_SNOOZE_MS).takeIf { it <= start }

internal fun eventAlarmIdentity(id: String, at: Long) = "buddy-event-alarm:$id:$at"
