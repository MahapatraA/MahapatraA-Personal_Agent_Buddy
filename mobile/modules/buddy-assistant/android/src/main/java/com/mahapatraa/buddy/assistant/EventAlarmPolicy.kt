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


internal const val STANDALONE_ALARM_PREFIX = "buddy-reminder:"
internal fun validStandaloneAlarm(label: String, at: Long, now: Long) =
  label.isNotBlank() && label == label.trim() && label.length <= 100 &&
    label.none { Character.isISOControl(it) || Character.getType(it) == Character.FORMAT.toInt() } &&
    at > now && at - now >= 1000L && at - now <= 30L * 86400000L
internal fun alarmSnooze(standalone: Boolean, start: Long, now: Long): Long? =
  if (standalone) now + EVENT_ALARM_SNOOZE_MS else eventAlarmSnooze(start, now)

// At most 30 days of future standalone approval + a clock-change safety margin.
internal const val STANDALONE_TOMBSTONE_MS = 31L * 86_400_000L
internal fun standaloneHistoryAvailable(consumed: Int, active: Int) =
  consumed >= 0 && active >= 0 && consumed.toLong() + active < 512
