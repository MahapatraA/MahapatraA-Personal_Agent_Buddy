package com.mahapatraa.buddy.telephony

import com.mahapatraa.buddy.assistant.ContactMatchPolicy

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.os.Build
import android.provider.Settings
import android.provider.CallLog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract.CommonDataKinds.Phone
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Only local call-history authorization may use either eligible system role.
// IncomingCallControl retains its independent Phone-role-only production gate.
private fun historyRole(activity: Activity?, held: Boolean): Boolean {
  if (!BuildConfig.BUDDY_DIALER_PREVIEW || Build.VERSION.SDK_INT < 29 ||
      !IncomingCallControl.foreground(activity)) return false
  val manager = activity?.getSystemService(RoleManager::class.java) ?: return false
  fun eligible(role: String) = runCatching {
    manager.isRoleAvailable(role) && (!held || manager.isRoleHeld(role))
  }.getOrDefault(false)
  return MissedCallPolicy.eligibleRole(eligible(RoleManager.ROLE_DIALER), eligible(RoleManager.ROLE_ASSISTANT))
}

/** Device-only lookup and explicit handoff to system Phone or a debug-only native preview. */
class BuddyTelephonyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BuddyTelephony")
    Events("callerAnnouncement")
    OnActivityEntersForeground { CallerAnnouncements.foreground(true) }
    OnActivityEntersBackground { CallerAnnouncements.foreground(false); IncomingCallControl.cancel() }
    OnActivityDestroys { CallerAnnouncements.disable(); IncomingCallControl.cancel() }
    OnDestroy { CallerAnnouncements.disable(); IncomingCallControl.cancel() }

    AsyncFunction("dialerPreviewAvailable") {
      DIALER_UI_READY && Build.VERSION.SDK_INT >= 29
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("openDialerPreview") {
      val activity = requireNotNull(appContext.currentActivity)
      check(DIALER_UI_READY && Build.VERSION.SDK_INT >= 29 && IncomingCallControl.foreground(activity))
      activity.startActivity(Intent(activity, BuddyDialerActivity::class.java))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("incomingCallStatus") {
      IncomingCallControl.status(appContext.currentActivity)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("beginIncomingCallControl") {
      IncomingCallControl.begin(appContext.currentActivity)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("performIncomingCallControl") { token: String, action: String ->
      IncomingCallControl.perform(appContext.currentActivity, token, action)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelIncomingCallControl") { token: String ->
      IncomingCallControl.cancel(token)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("callerStatus") {
      val context = requireNotNull(appContext.reactContext)
      mapOf(
        "available" to (CallerAnnouncements.roleAvailable(context) || CallerAnnouncements.dialerHeld(context)),
        "dialerHeld" to CallerAnnouncements.dialerHeld(context),
        "screeningAvailable" to CallerAnnouncements.roleAvailable(context),
        "componentReady" to CallerAnnouncements.componentReady(context),
        "backgroundSupported" to (CallerAnnouncements.componentReady(context) || CallerAnnouncements.dialerHeld(context)),
        "phoneStateGranted" to CallerAnnouncements.phoneStateGranted(context),
        "backgroundEnabled" to CallerAnnouncements.backgroundEnabled(),
        "roleHeld" to CallerAnnouncements.roleHeld(context),
        "contactsGranted" to CallerAnnouncements.contactsGranted(context),
        "nativeEnabled" to CallerAnnouncements.enabled()
      )
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("callerWindowReady") {
      IncomingCallControl.foreground(appContext.currentActivity)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("requestScreeningRole") {
      val activity = requireNotNull(appContext.currentActivity)
      check(Build.VERSION.SDK_INT >= 29 && IncomingCallControl.foreground(activity) &&
        CallerAnnouncements.componentReady(activity) && CallerAnnouncements.roleAvailable(activity)) { "Android caller screening is unavailable on this device." }
      val roles = requireNotNull(activity.getSystemService(RoleManager::class.java))
      if (!roles.isRoleHeld(RoleManager.ROLE_CALL_SCREENING)) {
        // The caller checks the actual role on resume; a launched prompt is not consent.
        activity.startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_CALL_SCREENING), 2862)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("manageScreeningRole") {
      val activity = requireNotNull(appContext.currentActivity)
      check(activity.hasWindowFocus())
      activity.startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setCallerAnnouncements") { enabled: Boolean ->
      if (!enabled) {
        CallerAnnouncements.disable()
        null
      } else {
        val activity = requireNotNull(appContext.currentActivity)
        check(IncomingCallControl.foreground(activity))
        CallerAnnouncements.enable(activity, { payload -> sendEvent("callerAnnouncement", payload) })
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setBackgroundCallerAnnouncements") { rules: String ->
      val activity = requireNotNull(appContext.currentActivity)
      check(IncomingCallControl.foreground(activity))
      CallerAnnouncements.enable(activity, { payload -> sendEvent("callerAnnouncement", payload) }, rules)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("revokeCallerAnnouncement") { token: String ->
      CallerAnnouncements.disable(token)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("missedCallStatus") {
      val activity = appContext.currentActivity
      val supported = Build.VERSION.SDK_INT >= 29
      MissedCallPolicy.status(DIALER_UI_READY, supported, IncomingCallControl.foreground(activity), historyRole(activity, false),
        historyRole(activity, true),
        activity?.checkSelfPermission(Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("missedCallCapability") {
      val activity = appContext.currentActivity
      BuildConfig.BUDDY_DIALER_PREVIEW && historyRole(activity, true) && IncomingCallControl.foreground(activity)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("readMissedCalls") { from: Double, to: Double ->
      val activity = requireNotNull(appContext.currentActivity)
      fun authorized() = MissedCallPolicy.allowed(BuildConfig.BUDDY_DIALER_PREVIEW, historyRole(activity, true),
        IncomingCallControl.foreground(activity),
        activity.checkSelfPermission(Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED)
      require(from.isFinite() && to.isFinite() && from > 0 && to > from && to - from <= 7 * 86400000.0)
      check(authorized()) { "Call history is unavailable." }
      val result = mutableListOf<Map<String, Any?>>()
      var truncated = false
      val cursor = activity.contentResolver.query(CallLog.Calls.CONTENT_URI,
        arrayOf(CallLog.Calls._ID, CallLog.Calls.CACHED_NAME, CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.NUMBER_PRESENTATION),
        "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} >= ? AND ${CallLog.Calls.DATE} < ?",
        arrayOf(CallLog.Calls.MISSED_TYPE.toString(), from.toLong().toString(), to.toLong().toString()),
        "${CallLog.Calls.DATE} ASC, ${CallLog.Calls._ID} ASC") ?: error("Call history unavailable")
      cursor.use {
        while (it.moveToNext()) {
          if (result.size >= 100) { truncated = true; break }
          val permitted = it.getInt(4) == CallLog.Calls.PRESENTATION_ALLOWED
          val number = MissedCallPolicy.number(it.getString(2), permitted)
          val name = MissedCallPolicy.name(it.getString(1), permitted)
          result.add(mapOf("id" to it.getLong(0).toString(), "name" to name, "number" to number, "at" to it.getLong(3)))
        }
      }
      check(authorized()) { "Call history authorization changed." }
      mapOf("items" to result, "truncated" to truncated)
    }

    AsyncFunction("revokeIncomingVoice") { IncomingCallControl.revokeAutomaticVoice() }.runOnQueue(Queues.MAIN)

    AsyncFunction("findContacts") { name: String ->
      require(name.isNotBlank() && name.length <= 80)
      val context = requireNotNull(appContext.reactContext)
      check(context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED)

      val uri = Uri.withAppendedPath(Phone.CONTENT_FILTER_URI, Uri.encode(ContactMatchPolicy.providerQuery(name)))
      val results = linkedSetOf<Map<String, String>>()
      val cursor = context.contentResolver.query(
        uri, arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER), null, null, null
      ) ?: error("Contacts unavailable")
      cursor.use {
        var scanned = 0
        while (it.moveToNext()) {
          check(++scanned <= 500) { "Too many matching contacts" }
          val displayName = it.getString(0)?.trim() ?: continue
          // The provider proposes candidates; apply our own bounded name policy.
          if (ContactMatchPolicy.rank(name, displayName) == 0) continue
          val number = it.getString(1)?.trim() ?: continue
          if (!Regex("^[+0-9 ().-]{3,40}$").matches(number)) continue
          val normalized = number.filter { ch -> ch == '+' || ch in '0'..'9' }
          if (!Regex("^\\+?[0-9]{3,15}$").matches(normalized)) continue
          results.add(mapOf("name" to displayName, "number" to normalized))
          check(results.size <= 50) { "Too many matching numbers" }
        }
      }
      check(context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED)
      val best = results.maxOfOrNull { ContactMatchPolicy.rank(name, it.getValue("name")) } ?: 0
      results.filter { ContactMatchPolicy.rank(name, it.getValue("name")) == best }
        .sortedWith(compareBy<Map<String,String>> { it.getValue("name") }.thenBy { it.getValue("number") })
    }

    AsyncFunction("openDialer") { number: String ->
      require(Regex("^\\+?[0-9]{3,15}$").matches(number))
      val activity = requireNotNull(appContext.currentActivity)
      check(!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus())
      // ACTION_DIAL is prefill only. The foreground Phone UI owns confirmation.
      activity.startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)))
    }.runOnQueue(Queues.MAIN)
  }
}
