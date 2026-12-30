package com.mahapatraa.buddy.assistant

import java.net.URI
import java.util.Locale

internal object PublicVoicePolicy {
  const val MAX_TURNS = 12
  const val MINUTES = 15
  fun validGrant(origin: String, token: String): Boolean = runCatching {
    val uri = URI(origin)
    uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.rawUserInfo == null &&
      uri.rawQuery == null && uri.rawFragment == null && uri.rawPath.orEmpty().isEmpty() &&
      (uri.port == -1 || uri.port in 1..65535) && token.matches(Regex("[A-Za-z0-9_-]{43}"))
  }.getOrDefault(false)

  enum class SpokenEnd { NONE, CONVERSATION, DISARM }
  fun spokenEnd(text: String): SpokenEnd {
    val clean = text.lowercase(Locale.ROOT).trim().replace(Regex("[.!?,]+$"), "").replace(Regex("\\s+"), " ")
    return when (clean) {
      "end voice chat", "goodbye buddy", "rearm hey buddy" -> SpokenEnd.CONVERSATION
      "stop", "stop buddy", "stop listening" -> SpokenEnd.DISARM
      else -> SpokenEnd.NONE
    }
  }

  fun stop(text: String) = spokenEnd(text) != SpokenEnd.NONE
  fun canRearm(autoRearm: Boolean, allowed: Boolean, resetSucceeded: Boolean) =
    autoRearm && allowed && resetSucceeded
  const val WEB = 1
  const val CALENDAR = 2
  const val CALL = 4
  const val REMINDER = 8
  const val CALL_RECOVERY = 16
  fun validScopes(scopes: Int) = scopes in 0..31
  fun callRecovery(scopes: Int, autoRearm: Boolean) = autoRearm && (hasScope(scopes, CALL) || hasScope(scopes, CALL_RECOVERY))
  fun hasScope(scopes: Int, scope: Int) = validScopes(scopes) && (scopes and scope) != 0
  private fun cleanCommand(text: String) = text.trim().replace(Regex("^(?:hey[ ,]+)?buddy[,: ]+", RegexOption.IGNORE_CASE), "").replace(Regex("[.!?]+$"), "").trim()
  fun confirmsEvent(text: String) = Regex("^(?:confirm(?: the)? event|yes confirm(?: the)? event)$", RegexOption.IGNORE_CASE).matches(cleanCommand(text))
  fun confirmsReminder(text: String) = Regex("^confirm(?: the)? (?:alarm|reminder)$", RegexOption.IGNORE_CASE).matches(cleanCommand(text))
  fun reminderUtterance(text: String): Boolean {
    val clean = cleanCommand(text)
    return confirmsReminder(text) || Regex("^(?:(?:can|could|would|will) you )?(?:please )?(?:wake me up (?:every |daily|weekdays|weekends)|remind me (?:to |in |at |today|tomorrow|on |next |every |daily|weekdays|weekends|[0-9])|(?:set|create|schedule) (?:an? )?(?:buddy |device |ringing )?(?:alarm|reminder)\\b|cancel(?: the)? (?:alarm|reminder)$)", RegexOption.IGNORE_CASE).containsMatchIn(clean)
  }
  fun mayScheduleStandalone(scopes: Int, confirmed: Boolean, live: Boolean) = hasScope(scopes, REMINDER) && confirmed && live
  fun calendarUtterance(text: String): Boolean {
    val clean = cleanCommand(text)
    val event = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:(?:schedule|create|add|book)\\b|i (?:have|want to (?:do|schedule|attend))\\b|my\\b)", RegexOption.IGNORE_CASE)
    // Calendar capability also permits bounded partial requests, and an exact
    // reminder fragment. The backend must have a matching active draft before
    // interpreting a fragment. No new permission or local confirmation.
    val partial = Regex("^(?:(?:can|could|would|will) you )?(?:please )?(?:i want to )?(?:schedule(?:\\s|$)|(?:create|add|book|arrange|set up) (?=(?:an? |the |my )?(?:(?:calendar )?event|meeting|interview|appointment|assessment|oa)\\b))", RegexOption.IGNORE_CASE)
    val generic = Regex("^(?:(?:can|could|would|will) you )?(?:please )?(?:i want to )?schedule (?:an? |the )?(?:generic )?reminder\\b", RegexOption.IGNORE_CASE)
    val number = "(?:[0-9]{1,5}|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?)"
    val units = "(?:minutes?|mins?|hours?|hrs?)"
    val amount = "(?:$number $units|half an hour|an hour(?: and a half)?|one and a half hours?|(?:a|one) quarter of an hour)"
    val fragment = Regex("^remind me (?:before $amount|$amount(?: before(?: (?:it|the event) starts)?| earlier| prior)?|at (?:the )?(?:event )?start time|at the time of (?:the )?event|when (?:the )?event starts)$", RegexOption.IGNORE_CASE)
    return confirmsEvent(text) || Regex("^(?:cancel(?: the)? event|no|cancel|do not create(?: the)? event)$", RegexOption.IGNORE_CASE).matches(clean) ||
      (partial.containsMatchIn(clean) && !generic.containsMatchIn(clean)) || fragment.matches(clean) ||
      (event.containsMatchIn(clean) && Regex("\\b(?:remind me|calendar event)\\b", RegexOption.IGNORE_CASE).containsMatchIn(clean))
  }
  fun mayScheduleAlarm(scopes: Int, confirmed: Boolean, live: Boolean) = hasScope(scopes, CALENDAR) && confirmed && live
  fun privateReadRequest(text: String): Boolean =
    Regex("""^(?:(?:hey )?buddy[,: ]+)?(?:what|which|how many|any|do i have any) (?:unread |recent |new )?e-?mails?\b""", RegexOption.IGNORE_CASE).containsMatchIn(text) ||
    Regex("""\b(?:what|when|which|where|how many|read|check|list|show|fetch|tell me|summari[sz]e)\b.{0,50}\b(?:my|our) (?:[\w-]+ ){0,3}(?:calendar|schedule|e-?mails?|events?|meetings?|appointments?|reminders?|alarms?|memories|missed calls?)\b""", RegexOption.IGNORE_CASE).containsMatchIn(text) ||
    Regex("""^\s*(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you )?(?:please )?(?:read(?: me)?|check|list|show(?: me)?|summari[sz]e|fetch|find|search(?: for)?)\s+(?:my |the )?(?:(?:recent|pending|upcoming|saved|unread|all|interview|assessment|important|today) ){0,3}(?:gmail|inbox|calendar|e-?mails?|meetings?|appointments?|events?|reminders?|alarms?|memories|missed calls?)\b""", RegexOption.IGNORE_CASE).containsMatchIn(text) ||
    Regex("""\b(?:unread (?:e-?mails?|messages?)|missed calls?|who called me|(?:what|when|where|which) (?:is |are |will be )?my next (?:meeting|appointment|interview|event|alarm|reminder)|(?:what|when|where|which|how many) (?:[\w-]+ ){0,5}(?:my|our) (?:calendar|schedule|appointments?|reminders?|alarms?|contacts?|emails?|messages?)|(?:alarms|reminders|events|meetings|appointments) (?:do i have|are pending|are scheduled)|my (?:saved )?memories|my (?:daily )?briefing|my inbox|my gmail)\b""", RegexOption.IGNORE_CASE).containsMatchIn(text) ||
    Regex("""\b(?:read|check|list|show|fetch|summari[sz]e|tell me about|search)\b.{0,80}\b(?:my|the|second|first|other)\s+(?:[\w-]+\s+){0,3}(?:e-?mails?|inbox|calendar|contacts?|reminders?|alarms?|messages?)\b""", RegexOption.IGNORE_CASE).containsMatchIn(text)
  fun requiresUnlock(text: String): Boolean {
    val privateData = Regex("\\b(?:my|our|someone.s)\\s+(?:[\\w-]+\\s+){0,2}(?:emails?|gmails?|mail|inbox|calendar|schedule|events?|appointments?|contacts?|messages?|passwords?|accounts?|resume|applications?|briefing|memories|data|files?)\\b", RegexOption.IGNORE_CASE)
    val action = Regex("^(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you\\s+)?(?:please\\s+)?(?:call|dial|text|email|send|forward|delete|schedule|book|remind|set|cancel|change|apply|submit|monitor|track|open|read|summari[sz]e|summeri[sz]e)\\b", RegexOption.IGNORE_CASE)
    return privateReadRequest(text) || privateData.containsMatchIn(text) || action.containsMatchIn(text)
  }
}
