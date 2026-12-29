package com.mahapatraa.buddy.assistant

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.telecom.TelecomManager
import android.telephony.TelephonyManager

/** Never exposes contacts to the JS bridge, backend, notifications or model. */
internal object LockedCall {
  private fun has(context: Context, permission: String) =
    context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
  fun supported(context: Context) = context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY) &&
    context.getSystemService(TelecomManager::class.java) != null
  fun inCall(context: Context): Boolean = has(context, Manifest.permission.READ_PHONE_STATE) &&
    runCatching { context.getSystemService(TelecomManager::class.java)?.isInCall == true }.getOrDefault(true)
  fun state(context: Context): Boolean? =
    if (!has(context, Manifest.permission.READ_PHONE_STATE)) null
    else runCatching { context.getSystemService(TelecomManager::class.java)?.isInCall }.getOrNull()
  fun authorized(context: Context) = supported(context) && has(context, Manifest.permission.READ_CONTACTS) &&
    has(context, Manifest.permission.CALL_PHONE) && has(context, Manifest.permission.READ_PHONE_STATE)
  fun ready(context: Context) = authorized(context) && state(context) == false

  fun resolveCandidates(context: Context, name: String): List<LockedCallPolicy.Contact>? {
    if (!ready(context)) return null
    val uri = Uri.withAppendedPath(Phone.CONTENT_FILTER_URI, Uri.encode(name))
    val results = linkedMapOf<String, LockedCallPolicy.Contact>()
    val cursor = context.contentResolver.query(uri, arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER), null, null, null) ?: return null
    cursor.use {
      var scanned = 0
      while (it.moveToNext()) {
        if (++scanned > 500) return null
        val display = it.getString(0) ?: continue
        if (!LockedCallPolicy.nameMatches(name, display)) continue
        // An exact contact with an unsupported number also makes selection ambiguous.
        val number = LockedCallPolicy.number(it.getString(1).orEmpty()) ?: return null
        results[number] = LockedCallPolicy.Contact(name, number)
        if (results.size > 3) return null
      }
    }
    val phone = context.getSystemService(TelephonyManager::class.java) ?: return null
    if (results.values.any { phone.isEmergencyNumber(it.number) }) return null
    return LockedCallPolicy.safeOptions(results.values)
  }

  fun place(context: Context, contact: LockedCallPolicy.Contact): Boolean = runCatching {
    check(ready(context) && LockedCallPolicy.number(contact.number) == contact.number)
    check(context.getSystemService(TelephonyManager::class.java)?.isEmergencyNumber(contact.number) == false)
    requireNotNull(context.getSystemService(TelecomManager::class.java)).placeCall(Uri.fromParts("tel", contact.number, null), Bundle())
    true
  }.getOrDefault(false)
}
