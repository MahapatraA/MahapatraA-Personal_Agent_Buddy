package com.mahapatraa.buddy.assistant

import java.text.Normalizer
import java.util.Locale

/** Device-only conservative matching. Exact names win; otherwise every query
 * word must match a distinct saved name word. No edit-distance auto-dial. */
object ContactMatchPolicy {
  private fun key(value: String) = Normalizer.normalize(value.trim(), Normalizer.Form.NFC).lowercase(Locale.ROOT)
  private fun words(value: String) = Regex("[\\p{L}\\p{M}\\p{N}]+").findAll(key(value)).map { it.value }.toList()
  fun rank(query: String, name: String): Int {
    if (key(query) == key(name)) return 2
    val requested = words(query)
    val available = words(name).toMutableList()
    if (requested.isEmpty()) return 0
    for (word in requested.sortedByDescending { it.length }) {
      val i = available.indexOfFirst { it == word }
      val match = if (i >= 0) i else available.indexOfFirst { word.length >= 3 && it.startsWith(word) }
      if (match < 0) return 0
      available.removeAt(match)
    }
    return 1
  }
  fun providerQuery(query: String) = words(query).firstOrNull().orEmpty()
}
