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
  fun requiresUnlock(text: String): Boolean {
    val privateData = Regex("\\b(?:my|our|someone.s)\\s+(?:[\\w-]+\\s+){0,2}(?:emails?|gmails?|mail|inbox|calendar|schedule|events?|appointments?|contacts?|messages?|passwords?|accounts?|resume|applications?|briefing|memories|data|files?)\\b", RegexOption.IGNORE_CASE)
    val action = Regex("^(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you\\s+)?(?:please\\s+)?(?:call|dial|text|email|send|forward|delete|schedule|book|remind|set|cancel|change|apply|submit|monitor|track|open|read|summari[sz]e|summeri[sz]e)\\b", RegexOption.IGNORE_CASE)
    return privateData.containsMatchIn(text) || action.containsMatchIn(text)
  }
}
