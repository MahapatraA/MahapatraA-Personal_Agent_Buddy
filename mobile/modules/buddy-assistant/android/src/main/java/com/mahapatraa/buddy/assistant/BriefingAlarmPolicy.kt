package com.mahapatraa.buddy.assistant

import java.time.Instant
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

internal data class BriefingOccurrence(val at: Long, val date: String, val slot: String)

/** Match the server's wall-time policy: first overlap, first valid minute after a gap,
 * coalesce equal occurrences and never ring for an entire skipped date. */
internal fun nextBriefingOccurrence(times: List<String>, timezone: String, now: Long): BriefingOccurrence? {
  require(times.size in 1..6 && times.distinct().size == times.size)
  require(times.all { Regex("([01][0-9]|2[0-3]):[0-5][0-9]").matches(it) })
  // The server's Intl accepts case-insensitive IANA identifiers; java.time
  // expects exact case. Match the same zone without falling back to device UTC.
  val zone = runCatching { ZoneId.of(timezone) }.getOrElse { original ->
    val canonical = ZoneId.getAvailableZoneIds().firstOrNull { it.equals(timezone, ignoreCase = true) }
      ?: throw original
    ZoneId.of(canonical)
  }
  val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
  return (0L..3L).flatMap { day ->
    val date = today.plusDays(day)
    times.sorted().mapNotNull { slot ->
      val local = LocalDateTime.of(date, LocalTime.parse(slot))
      val offsets = zone.rules.getValidOffsets(local)
      val resolved = if (offsets.isEmpty()) zone.rules.getTransition(local).dateTimeAfter else local
      if (resolved.toLocalDate() != date) null else {
        val instant = resolved.toInstant(zone.rules.getValidOffsets(resolved).first()).toEpochMilli()
        if (instant > now) BriefingOccurrence(instant, date.toString(), slot) else null
      }
    }
  }.minWithOrNull(compareBy<BriefingOccurrence> { it.at }.thenBy { it.slot })
}

internal const val BRIEFING_INVITATION_MS = 5 * 60 * 1000L
internal const val BRIEFING_LEASE_MS = 7 * 24 * 60 * 60 * 1000L
internal fun currentBriefing(at: Long, now: Long) = at > 0 && now >= at && now - at < BRIEFING_INVITATION_MS

internal enum class BriefingDisposition { INVALID, FUTURE, DUE, EXPIRED }
internal fun briefingDisposition(at: Long, now: Long, handledAt: Long): BriefingDisposition = when {
  at <= 0 || at <= handledAt -> BriefingDisposition.INVALID
  now < at -> BriefingDisposition.FUTURE
  currentBriefing(at, now) -> BriefingDisposition.DUE
  else -> BriefingDisposition.EXPIRED
}

/** One short snooze cannot extend invitation authority or collide with a new slot. */
internal fun briefingSnoozeAt(originalAt: Long, now: Long, lease: Long, nextAt: Long, used: Boolean): Long? {
  val due = now + 60_000L
  return due.takeIf { !used && currentBriefing(originalAt, now) &&
    it < originalAt + BRIEFING_INVITATION_MS && it < lease && (nextAt <= 0 || it < nextAt) }
}

/** Re-register an existing snooze, never grant a new invitation or extend its lease. */
internal fun recoverBriefingSnooze(original: Long, due: Long, now: Long, lease: Long, next: Long, allowed: Boolean): BriefingDisposition =
  if (!allowed || due <= original || !currentBriefing(original, now) || now >= lease ||
      due >= lease || due - original >= BRIEFING_INVITATION_MS || (next > 0 && due >= next))
    BriefingDisposition.INVALID
  else if (now < due) BriefingDisposition.FUTURE else BriefingDisposition.DUE
