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

// Persist a wall-clock rule in the explicitly selected zone, not a fixed
// 24-hour interval. ISO weekday 1 is Monday. A DST gap moves to the first
// valid instant; an overlap rings only at its earlier instant.
internal data class RecurringAlarmRule(val zone: String, val time: String, val days: List<Int>) {
  init {
    require(zone.length <= 128 && java.time.ZoneId.of(zone).id.isNotEmpty())
    require(Regex("([01][0-9]|2[0-3]):[0-5][0-9]").matches(time))
    require(days.isNotEmpty() && days.size <= 7 && days.distinct().size == days.size && days.all { it in 1..7 })
  }
}
internal fun equivalentStandaloneAlarm(title:String, start:Long, rule:RecurringAlarmRule?, otherTitle:String?, otherStart:Long, otherRule:RecurringAlarmRule?):Boolean {
  fun normalized(value:String)=java.text.Normalizer.normalize(value,java.text.Normalizer.Form.NFC).trim()
    .replace(Regex("\\s+")," ").lowercase(java.util.Locale.ROOT).trimEnd('.','!','?').trim()
  return otherTitle!=null && normalized(title)==normalized(otherTitle) && rule==otherRule && (rule!=null || start==otherStart)
}
internal fun nextRecurringAlarm(rule: RecurringAlarmRule, after: Long): Long {
  val zone = java.time.ZoneId.of(rule.zone)
  val today = java.time.Instant.ofEpochMilli(after).atZone(zone).toLocalDate()
  for (offset in 0L..14L) {
    val date = today.plusDays(offset)
    if (date.dayOfWeek.value !in rule.days) continue
    val local = date.atTime(java.time.LocalTime.parse(rule.time))
    val offsets = zone.rules.getValidOffsets(local)
    val resolved = if (offsets.isEmpty()) zone.rules.getTransition(local).dateTimeAfter else local
    if (resolved.toLocalDate() != date) continue
    val at = resolved.toInstant(zone.rules.getValidOffsets(resolved).first()).toEpochMilli()
    if (at > after) return at
  }
  error("No future occurrence")
}
internal fun recurringAdvance(rule: RecurringAlarmRule, start: Long, at: Long, reserved: Long?, now: Long): Long {
  val floor = maxOf(start, at)
  return reserved?.takeIf { it > floor && (it > now || eventAlarmRinging(it, now)) }
    ?: nextRecurringAlarm(rule, maxOf(floor, now))
}
internal fun recurringSnooze(now: Long, nextAt: Long?) =
  (now + EVENT_ALARM_SNOOZE_MS).takeIf { nextAt != null && it < nextAt }

internal fun matchingCalendarAlarm(actualConnection: String?, connection: String,
  actualStart: Long, start: Long, actualAt: Long, at: Long, standalone: Boolean) =
  !standalone && actualConnection == connection && actualStart == start && actualAt == at

internal fun matchingRecurringAlarm(actualId:String,id:String,actualStart:Long,start:Long,actualAt:Long,at:Long,standalone:Boolean,recurring:Boolean) =
  standalone && recurring && actualId==id && actualStart==start && actualAt==at
internal fun matchingWatchScope(connection:String,currentConnection:String,eventId:String,allowed:Set<String>) =
   connection==currentConnection && eventId in allowed
