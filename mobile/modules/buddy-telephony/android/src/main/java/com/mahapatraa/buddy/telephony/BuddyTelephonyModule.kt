package com.mahapatraa.buddy.telephony

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract.CommonDataKinds.Phone
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Device-only lookup and dialer handoff. Never places a call or reads the call log. */
class BuddyTelephonyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BuddyTelephony")

    AsyncFunction("findContacts") { name: String ->
      require(name.isNotBlank() && name.length <= 80)
      val context = requireNotNull(appContext.reactContext)
      check(context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED)

      val uri = Uri.withAppendedPath(Phone.CONTENT_FILTER_URI, Uri.encode(name))
      val results = linkedSetOf<Map<String, String>>()
      val cursor = context.contentResolver.query(
        uri, arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER), null, null, null
      ) ?: error("Contacts unavailable")
      cursor.use {
        while (it.moveToNext()) {
          val displayName = it.getString(0)?.trim() ?: continue
          // The provider may return partial or phone-number matches; never select those.
          if (!displayName.equals(name.trim(), ignoreCase = true)) continue
          val number = it.getString(1)?.trim() ?: continue
          if (!Regex("^[+0-9 ().-]{3,40}$").matches(number)) continue
          val normalized = number.filter { ch -> ch == '+' || ch in '0'..'9' }
          if (!Regex("^\\+?[0-9]{3,15}$").matches(normalized)) continue
          results.add(mapOf("name" to displayName, "number" to normalized))
          check(results.size <= 50) { "Too many matching numbers" }
        }
      }
      results.toList()
    }

    AsyncFunction("openDialer") { number: String ->
      require(Regex("^\\+?[0-9]{3,15}$").matches(number))
      val activity = requireNotNull(appContext.currentActivity)
      check(!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus())
      // No ACTION_CALL or CALL_PHONE permission. The system phone app owns the final call.
      activity.startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)))
    }.runOnQueue(Queues.MAIN)
  }
}
