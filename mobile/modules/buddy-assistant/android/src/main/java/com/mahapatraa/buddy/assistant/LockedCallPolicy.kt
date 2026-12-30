package com.mahapatraa.buddy.assistant

import java.util.Locale
import java.text.Normalizer

/** Local, deterministic grammar. Neither a model reply nor a network result can dial. */
internal object LockedCallPolicy {
  const val CONFIRM_MS = 60_000L
  private fun clean(text: String) = text.trim()
    .replace(Regex("^(?:hey[ ,]+)?buddy[,: ]+", RegexOption.IGNORE_CASE), "")
    .replace(Regex("[.!?]+$"), "").trim()
  private val request = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:call|dial|phone|ring|make a call to|find (?:a )?contact|look up (?:a )?contact)(?:\\s+(?:contact\\s+)?(.*))?$", RegexOption.IGNORE_CASE)
  private val control = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:(?:answer|reject|decline)(?:(?: this| the)? call)?$|hang up$|end (?:the )?call\\b|confirm(?: the)? call\\b|cancel(?: the)? call\\b|yes confirm(?: the)? call\\b)", RegexOption.IGNORE_CASE)
  private val choicePattern = Regex("^(?:(?:choose|select|call|dial) (?:the )?(?:number |option )?|option )(one|two|three|first|second|third|[123])(?: one)?$", RegexOption.IGNORE_CASE)
  fun selectionIntent(text: String) = choicePattern.matches(clean(text)) ||
    Regex("^(?:choose|select) (?:number|option)\\b", RegexOption.IGNORE_CASE).containsMatchIn(clean(text))
  fun contextual(text: String) = Regex("^(?:call|dial|phone|ring) (?:him|her|them|that contact|that person|this contact|this person|the selected contact)$", RegexOption.IGNORE_CASE).matches(clean(text))
  fun lookupOnly(text: String) = Regex("^(?:(?:can|could|would) you )?(?:please )?(?:find|look up) ", RegexOption.IGNORE_CASE).containsMatchIn(clean(text))
  fun handles(text: String): Boolean = request.matches(clean(text)) || control.containsMatchIn(clean(text)) || selectionIntent(text) || contextual(text)
  fun choice(text: String): Int? = when (choicePattern.matchEntire(clean(text))?.groupValues?.get(1)?.lowercase(Locale.ROOT)) {
    "one", "first", "1" -> 0; "two", "second", "2" -> 1; "three", "third", "3" -> 2; else -> null
  }
  fun confirms(text: String) = Regex("^(?:yes )?confirm(?: the)? call$", RegexOption.IGNORE_CASE).matches(clean(text))
  fun cancels(text: String) = Regex("^(?:cancel(?: the)? call|no|cancel)$", RegexOption.IGNORE_CASE).matches(clean(text))
  fun contact(text: String): String? {
    if (contextual(text) || selectionIntent(text)) return null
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
  data class Pending(val contact: Contact, val expires: Long, val options: List<Contact> = listOf(contact), val query: String = contact.name)
  data class Choices(val options: List<Contact>, val expires: Long, val query: String = options.firstOrNull()?.name.orEmpty())
  // The user can distinguish at most three numbers by their last four digits.
  // Ambiguous suffixes, unsafe numbers and changed options require unlocked selection.
  fun safeOptions(contacts: Collection<Contact>): List<Contact>? {
    val options = contacts.distinct().sortedWith(compareBy<Contact> { it.name }.thenBy { it.number })
    return options.takeIf { it.size in 1..3 && it.all { c -> number(c.number) == c.number } &&
      it.map { c -> c.number.takeLast(4) }.distinct().size == it.size }
  }
  fun select(choices: Choices?, text: String, now: Long, current: List<Contact>?): Pending? {
    if (choices == null || now >= choices.expires || choices.options != current) return null
    val contact = choices.options.getOrNull(choice(text) ?: return null) ?: return null
    return Pending(contact, choices.expires, choices.options, choices.query)
  }
  fun mayConfirmOptions(pending: Pending?, text: String, now: Long, permitted: Boolean, current: List<Contact>?): Boolean =
    pending != null && current == pending.options && pending.contact in pending.options &&
      mayConfirm(pending, text, now, permitted, pending.contact)
  fun mayConfirm(pending: Pending?, text: String, now: Long, permitted: Boolean, current: Contact?): Boolean =
    pending != null && permitted && now < pending.expires && confirms(text) && current == pending.contact
}
