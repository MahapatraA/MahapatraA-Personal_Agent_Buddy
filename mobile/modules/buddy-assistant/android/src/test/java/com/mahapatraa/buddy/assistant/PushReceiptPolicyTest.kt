package com.mahapatraa.buddy.assistant

import org.junit.Assert.*
import org.junit.Test

class PushReceiptPolicyTest {
  @Test fun grantBindingExpiryAndKindsAreCheckedBeforePosting() {
    val a = "a".repeat(64)
    val id = "11111111-1111-4111-8111-111111111111"
    val now = 1000000L
    fun valid(binding: String? = a, expected: String? = a, kind: String? = "reminder", expires: Long = now + 1000L,
      grant: Long = now + PUSH_GRANT_MS, test: String? = null, delivery: String? = id) =
      validPushReceipt(binding,expected,delivery,kind,expires,now,grant,test)
    assertTrue(valid())
    assertFalse(valid(expected="b".repeat(64)))
    assertFalse(valid(expected=null))
    assertFalse(valid(expires=now))
    assertFalse(valid(expires=now+PUSH_MAX_LIFETIME+60_001L))
    assertFalse(valid(grant=now))
    assertFalse(valid(kind="private_email"))
    assertFalse(valid(test=id))
    assertFalse(valid(delivery="bad"))
    assertTrue(valid(kind="test",test=id))
  }
}
