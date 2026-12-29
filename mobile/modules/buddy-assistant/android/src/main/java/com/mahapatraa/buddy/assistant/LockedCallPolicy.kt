package com.mahapatraa.buddy.assistant

import java.util.Locale
import java.text.Normalizer

/** Local, deterministic grammar. Neither a model reply nor a network result can dial. */
internal object LockedCallPolicy {
  const val CONFIRM_MS = 60_000L
  private fun clean(text: String) = text.trim()
    .replace(Regex("^(?:hey[ ,]+)?buddy[,: ]+", RegexOption.IGNORE_CASE), "")
    .replace(Regex("[.!?]+$"), "").trim()
  private val request = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:call|dial|make a call to)(?:\\s+(?:contact\\s+)?(.*))?$", RegexOption.IGNORE_CASE)
  private val control = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:(?:answer|reject|decline)(?:(?: this| the)? call)?$|hang up$|end (?:the )?call\\b|confirm(?: the)? call\\b|cancel(?: the)? call\\b|yes confirm(?: the)? call\\b)", RegexOption.IGNORE_CASE)
  fun handles(text: String): Boolean = request.matches(clean(text)) || control.containsMatchIn(clean(text))
  fun confirms(text: String) = Regex("^(?:yes )?confirm(?: the)? call$", RegexOption.IGNORE_CASE).matches(clean(text))
  fun cancels(text: String) = Regex("^(?:cancel(?: the)? call|no|cancel)$", RegexOption.IGNORE_CASE).matches(clean(text))
  fun contact(text: String): String? {
    val name = request.matchEntire(clean(text))?.groupValues?.get(1)?.trim() ?: return null
    if (name.length !in 1..80 || !Regex("^[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N} .’'_-]*$").matches(name) ||
      !Regex("\\p{L}").containsMatchIn(name) || Regex("\\s{2,}").containsMatchIn(name) ||
      Regex("^(?:me|a|an|the)(?:\\s|$)|\\b(?:and|then) (?:then )?(?:call|dial|send|email|show|check|read|summari[sz]e|search|find|schedule|remind|apply|submit)\\b", RegexOption.IGNORE_CASE).containsMatchIn(name)) return null
    return name
  }
  fun nameMatches(name: String, saved: String) = Normalizer.normalize(name.trim(), Normalizer.Form.NFC).lowercase(Locale.ROOT) ==
    Normalizer.normalize(saved.trim(), Normalizer.Form.NFC).lowercase(Locale.ROOT)
  fun number(value: String): String? {
    if (!Regex("^[+0-9 ().-]{7,40}$").matches(value)) return null
    return value.filter { it == '+' || it in '0'..'9' }.takeIf { Regex("^\\+?[0-9]{7,15}$").matches(it) }
  }
  data class Contact(val name: String, val number: String)
  data class Pending(val contact: Contact, val expires: Long)
  fun mayConfirm(pending: Pending?, text: String, now: Long, permitted: Boolean, current: Contact?): Boolean =
    pending != null && permitted && now < pending.expires && confirms(text) && current == pending.contact
}
