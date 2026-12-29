package com.mahapatraa.buddy.telephony

import java.text.Normalizer
import java.util.Locale

/** Pure local policy. The native alert path uses the same rule semantics as the UI. */
internal object CallerAlertPolicy {
  data class Quiet(val start: Int, val end: Int)
  data class Rule(val label: String, val mode: String, val priority: Boolean)
  data class Rules(val identified: String, val unidentified: String, val quiet: Quiet?, val overrides: List<Rule>)
  fun key(name: String) = Normalizer.normalize(name, Normalizer.Form.NFC).lowercase(Locale.ROOT)
  fun validName(name: String) = name.length in 1..80 && name.trim() == name &&
    Regex("^[\\p{L}\\p{M} .’'_-]+$").matches(name) && Regex("\\p{L}").containsMatchIn(name)
  fun minute(value: String): Int? {
    if (!Regex("^(?:[01][0-9]|2[0-3]):[0-5][0-9]$").matches(value)) return null
    return value.take(2).toInt() * 60 + value.takeLast(2).toInt()
  }
  private fun mode(value: String) = value in setOf("name", "generic", "off")
  fun valid(rules: Rules): Boolean = mode(rules.identified) && rules.unidentified in setOf("generic", "off") &&
    (rules.quiet?.let { it.start in 0..1439 && it.end in 0..1439 && it.start != it.end } ?: true) &&
    rules.overrides.size <= 20 && rules.overrides.map { key(it.label) }.distinct().size == rules.overrides.size &&
    rules.overrides.all { validName(it.label) && mode(it.mode) && (!it.priority || it.mode != "off") }
  fun text(rules: Rules, label: String?, minute: Int): String? {
    if (!valid(rules) || minute !in 0..1439 || (label != null && !validName(label))) return null
    val override = label?.let { name -> rules.overrides.firstOrNull { key(it.label) == key(name) } }
    val quiet = rules.quiet?.let {
      if (it.start < it.end) minute >= it.start && minute < it.end else minute >= it.start || minute < it.end
    } ?: false
    if (quiet && override?.priority != true) return null
    return when (override?.mode ?: if (label == null) rules.unidentified else rules.identified) {
      "off" -> null
      "name" -> label?.let { "Incoming call from $it." }
      else -> if (label == null) "Incoming call from an unidentified caller." else "Incoming call."
    }
  }
}

/** A ringing capture is tied to a single call. Routine details/route callbacks
 * do not revoke it; eligibility changes do. Never renew on retries. */
internal class RingingVoiceLease<T : Any>(private val call: T, val token: String, private val until: Long) {
  private var consumed = false
  fun valid(current: T?, now: Long) = !consumed && current === call && now < until
  fun consume(current: T?, now: Long, supplied: String, action: String): T? {
    if (supplied != token || consumed) return null
    val allowed = valid(current, now) && action in setOf("answer", "reject")
    consumed = true
    return call.takeIf { allowed }
  }
}
