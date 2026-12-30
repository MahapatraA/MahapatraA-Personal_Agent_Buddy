package com.mahapatraa.buddy.assistant

internal const val PUSH_MAX_LIFETIME = 300_000L
internal const val PUSH_HISTORY_LIMIT = 100
internal const val PUSH_GRANT_MS = 30L * 86_400_000L
internal val pushKinds = setOf("test", "update", "briefing", "briefing_voice", "reminder")
internal fun pushUuid(value: String?) = value != null && runCatching {
  java.util.UUID.fromString(value).toString() == value
}.getOrDefault(false)
internal fun pushBinding(value: String?) = value != null && Regex("[0-9a-f]{64}").matches(value)
internal fun validPushReceipt(binding: String?, expected: String?, id: String?, kind: String?, expires: Long,
  now: Long, grantUntil: Long, testId: String?): Boolean =
  pushBinding(binding) && binding == expected && pushUuid(id) && kind in pushKinds &&
    now < grantUntil && expires > now && expires - now <= PUSH_MAX_LIFETIME + 60_000L &&
    (testId == null || kind == "test" && pushUuid(testId))
