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
  fun validScopes(scopes: Int) = scopes in 0..7
  fun hasScope(scopes: Int, scope: Int) = validScopes(scopes) && (scopes and scope) != 0
  private fun cleanCommand(text: String) = text.trim().replace(Regex("^(?:hey[ ,]+)?buddy[,: ]+", RegexOption.IGNORE_CASE), "").replace(Regex("[.!?]+$"), "").trim()
  fun confirmsEvent(text: String) = Regex("^(?:confirm(?: the)? event|yes confirm(?: the)? event)$", RegexOption.IGNORE_CASE).matches(cleanCommand(text))
  fun calendarUtterance(text: String): Boolean {
    val clean = cleanCommand(text)
    val event = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:(?:schedule|create|add|book)\\b|i (?:have|want to (?:do|schedule|attend))\\b|my\\b)", RegexOption.IGNORE_CASE)
    return confirmsEvent(text) || Regex("^(?:cancel(?: the)? event|no|cancel|do not create(?: the)? event)$", RegexOption.IGNORE_CASE).matches(clean) ||
      (event.containsMatchIn(clean) && Regex("\\b(?:remind me|calendar event)\\b", RegexOption.IGNORE_CASE).containsMatchIn(clean))
  }
  fun mayScheduleAlarm(scopes: Int, confirmed: Boolean, live: Boolean) = hasScope(scopes, CALENDAR) && confirmed && live
  fun requiresUnlock(text: String): Boolean {
    val privateData = Regex("\\b(?:my|our|someone.s)\\s+(?:[\\w-]+\\s+){0,2}(?:emails?|gmails?|mail|inbox|calendar|schedule|events?|appointments?|contacts?|messages?|passwords?|accounts?|resume|applications?|briefing|memories|data|files?)\\b", RegexOption.IGNORE_CASE)
    val action = Regex("^(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you\\s+)?(?:please\\s+)?(?:call|dial|text|email|send|forward|delete|schedule|book|remind|set|cancel|change|apply|submit|monitor|track|open|read|summari[sz]e|summeri[sz]e)\\b", RegexOption.IGNORE_CASE)
    return privateData.containsMatchIn(text) || action.containsMatchIn(text)
  }
}
