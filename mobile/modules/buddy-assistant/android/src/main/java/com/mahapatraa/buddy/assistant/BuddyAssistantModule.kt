package com.mahapatraa.buddy.assistant

import android.app.StatusBarManager
import android.app.Notification
import android.app.PendingIntent
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.role.RoleManager
import android.content.Context
import android.content.ComponentName
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class BuddyAssistantModule : Module() {
  private val charging by lazy { ChargingMode { token, reason ->
    sendEvent("chargingEnded", mapOf("token" to token, "reason" to reason))
  } }
  override fun definition() = ModuleDefinition {
    Name("BuddyAssistant")
    Events("entryAvailable", "chargingEnded")
    OnNewIntent { intent ->
      appContext.reactContext?.let { runCatching { PushReceipts.captureOpen(it,intent) } }
      sendEvent("entryAvailable", emptyMap<String, Any>())
    }
    OnActivityEntersForeground {
      // The foreground conversation owns the microphone again; preserve a fresh wake invitation.
      appContext.reactContext?.let { HandsFreeWake.stop(it, "App returned to foreground.", clearWake = false) }
      sendEvent("entryAvailable", emptyMap<String, Any>())
    }
    OnActivityEntersBackground { charging.stop(null, "background") }
    OnActivityDestroys { charging.stop(null, "background") }
    OnDestroy {
      charging.stop(null, "background")
      appContext.reactContext?.let { HandsFreeWake.stop(it, "Assistant closed.") }
    }

    AsyncFunction("handsFreeWakeStatus") { owner: String ->
      HandsFreeWake.status(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armHandsFreeWake") { owner: String, chargingOnly: Boolean, language: String ->
      appContext.currentActivity?.let { HandsFreeWake.arm(it, owner, chargingOnly, language) } == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armExtendedHandsFreeWake") { owner: String, chargingOnly: Boolean, language: String, minutes: Int, autoVoice: Boolean ->
      appContext.currentActivity?.let { HandsFreeWake.arm(it, owner, chargingOnly, language, minutes, autoVoice) } == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armPublicVoiceWake") { owner: String, chargingOnly: Boolean, language: String, origin: String, token: String ->
      appContext.currentActivity?.let { HandsFreeWake.arm(it, owner, chargingOnly, language, PublicVoicePolicy.MINUTES, false, PublicVoiceGrant(origin, token)) } == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armPersistentPublicVoiceWake") { owner: String, chargingOnly: Boolean, language: String, origin: String, token: String, minutes: Int ->
      val grant = PublicVoiceGrant(origin, token)
      val armed = appContext.currentActivity?.let { HandsFreeWake.arm(it, owner, chargingOnly, language, minutes, false, grant, true) } == true
      if (!armed) grant.revokeAsync()
      armed
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armToolVoiceWake") { owner: String, chargingOnly: Boolean, language: String, origin: String, token: String, minutes: Int, autoRearm: Boolean, scopes: Int ->
      val grant = PublicVoiceGrant(origin, token, scopes)
      val armed = appContext.currentActivity?.let {
        PublicVoicePolicy.validScopes(scopes) && (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.CALL) || LockedCall.ready(it)) &&
          (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.CALL_RECOVERY) || autoRearm && LockedCall.monitorReady(it)) &&
          (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.CALENDAR) || EventAlarm.voiceReady(it, owner)) &&
          HandsFreeWake.arm(it, owner, chargingOnly, language, minutes, false, grant, autoRearm)
      } == true
      if (!armed) grant.revokeAsync()
      armed
    }.runOnQueue(Queues.MAIN)
    Function("supportsPrivateAlarmEdits") { true }
    AsyncFunction("preparePrivateVoice") { owner: String, scopes: List<String> ->
      appContext.currentActivity?.let { PrivateVoiceKeys.prepare(it, owner, scopes) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("discardPrivateVoice") { owner: String, id: String ->
      PrivateVoiceKeys.discard(owner, id)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("armPrivateVoiceWake") { owner: String, chargingOnly: Boolean, language: String, origin: String, token: String, minutes: Int, autoRearm: Boolean, config: Map<String, Any> ->
      val key = PrivateVoiceKeys.take(owner, config["id"] as? String ?: "")
      val scopes = (config["scopes"] as? Number)?.toInt() ?: -1
      val grant = PublicVoiceGrant(origin, token, scopes, key)
      val armed = key != null && appContext.currentActivity?.let {
        PublicVoicePolicy.validScopes(scopes) && (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.CALL) || LockedCall.ready(it)) &&
          (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.CALL_RECOVERY) || autoRearm && LockedCall.monitorReady(it)) &&
          (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.CALENDAR) || EventAlarm.voiceReady(it, owner)) &&
          (!PublicVoicePolicy.hasScope(scopes, PublicVoicePolicy.REMINDER) || EventAlarm.voiceReady(it, owner)) &&
          HandsFreeWake.arm(it, owner, chargingOnly, language, minutes, false, grant, autoRearm)
      } == true
      if (!armed) grant.revokeAsync()
      armed
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("resumeHandsFreeWake") { owner: String ->
      appContext.currentActivity?.let { HandsFreeWake.resume(it, owner) } == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("consumePrivateVoiceDraft") { owner: String ->
      appContext.currentActivity?.let { PrivateVoiceEntry.consume(it, owner) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("consumeEntryMode") { owner: String ->
      appContext.currentActivity?.let { AssistantEntry.consumeMode(it, owner) } ?: "none"
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("revokePrivateAlarmEdits") { owner: String ->
      if (HandsFreeWake.session?.let { HandsFreeWakePolicy.matchesWithdrawal(owner, it.owner, "actions", it.publicVoice?.privateKey?.scopes.orEmpty(), it.publicVoice?.scopes ?: 0) } == true)
        HandsFreeWake.stop(requireNotNull(appContext.reactContext), "Recurring alarm action consent revoked.")
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("revokePrivateMemory") { owner: String ->
      if (HandsFreeWake.session?.let { HandsFreeWakePolicy.matchesWithdrawal(owner, it.owner, "memory", it.publicVoice?.privateKey?.scopes.orEmpty(), it.publicVoice?.scopes ?: 0) } == true)
        HandsFreeWake.stop(requireNotNull(appContext.reactContext), "Saved memory consent revoked.")
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopHandsFreeWake") {
      HandsFreeWake.stop(requireNotNull(appContext.reactContext), "Stopped by you.")
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("reconcileHandsFreeWake") { owner: String? ->
      HandsFreeWake.reconcile(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("ensureNotificationChannels") {
      val context = requireNotNull(appContext.reactContext)
      val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
      ensureChannels(manager)
      manager.areNotificationsEnabled()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("configurePushReceipts") { installation: String, binding: String ->
      PushReceipts.configure(requireNotNull(appContext.reactContext), installation, binding)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearPushReceipts") {
      PushReceipts.clear(requireNotNull(appContext.reactContext))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("consumeTrackedPushOpen") { installation: String ->
      val context = requireNotNull(appContext.reactContext)
      PushReceipts.captureOpen(context,appContext.currentActivity?.intent)
      PushReceipts.consumeOpen(context,installation)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("pushReceiptHistory") { installation: String ->
      PushReceipts.history(requireNotNull(appContext.reactContext), installation)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("receiveTrackedPush") { binding: String, id: String, kind: String, expiresAt: String, testId: String? ->
      PushReceipts.receive(requireNotNull(appContext.reactContext), binding, id, kind, expiresAt, testId)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("notificationChannelsStatus") {
      val context = requireNotNull(appContext.reactContext)
      val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
      val updates = if (Build.VERSION.SDK_INT >= 26) manager.getNotificationChannel("buddy_updates") else null
      val briefings = if (Build.VERSION.SDK_INT >= 26) manager.getNotificationChannel("buddy_briefings") else null
      mapOf(
        "systemEnabled" to manager.areNotificationsEnabled(),
        "updates" to (updates?.let { if (it.importance == NotificationManager.IMPORTANCE_NONE) "blocked" else if (it.importance < NotificationManager.IMPORTANCE_DEFAULT || it.sound == null) "silent" else "enabled" } ?: "unknown"),
        "briefings" to (briefings?.let { if (it.importance == NotificationManager.IMPORTANCE_NONE) "blocked" else if (it.importance < NotificationManager.IMPORTANCE_DEFAULT || it.sound == null) "silent" else "enabled" } ?: "unknown")
      )
    }.runOnQueue(Queues.MAIN)

    // FCM v1 notification messages are not automatically displayed while the app is foregrounded.
    // Only fixed, non-sensitive templates are allowed; no remotely supplied text.
    AsyncFunction("postForegroundNotification") { briefing: Boolean ->
      val context = requireNotNull(appContext.reactContext)
      val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
      ensureChannels(manager)
      if (!manager.areNotificationsEnabled()) return@AsyncFunction false
      val channel = if (briefing) "buddy_briefings" else "buddy_updates"
      if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE)
        return@AsyncFunction false
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val pending = launch?.let { PendingIntent.getActivity(context, 3801, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
      @Suppress("DEPRECATION")
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel) else Notification.Builder(context)
      builder.setSmallIcon(android.R.drawable.ic_dialog_info)
        .setContentTitle(if (briefing) "Buddy briefing ready" else "Buddy")
        .setContentText(if (briefing) "Open Buddy to answer and listen." else "You have a new Buddy update.")
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setAutoCancel(true)
        .setOnlyAlertOnce(false)
      if (pending != null) builder.setContentIntent(pending)
      if (Build.VERSION.SDK_INT < 26) {
        @Suppress("DEPRECATION")
        builder.setDefaults(Notification.DEFAULT_SOUND or Notification.DEFAULT_VIBRATE)
      }
      manager.notify(if (briefing) 3802 else 3803, builder.build())
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("postScheduledNotification") { kind: String ->
      require(kind == "briefing" || kind == "reminder")
      val context = requireNotNull(appContext.reactContext)
      val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
      ensureChannels(manager)
      val channel = if (kind == "briefing") "buddy_briefings" else "buddy_updates"
      if (!manager.areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE))
        return@AsyncFunction false
      @Suppress("DEPRECATION")
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel) else Notification.Builder(context)
      builder.setSmallIcon(android.R.drawable.ic_dialog_info)
        .setContentTitle(if (kind == "briefing") "Buddy briefing ready" else "Buddy reminder")
        .setContentText(if (kind == "briefing") "Open Buddy to view your briefing." else "You have a scheduled reminder. Open Buddy to view it.")
        .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        builder.setContentIntent(PendingIntent.getActivity(context, 3801, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
      }
      if (Build.VERSION.SDK_INT < 26) {
        @Suppress("DEPRECATION")
        builder.setDefaults(Notification.DEFAULT_SOUND or Notification.DEFAULT_VIBRATE)
      }
      manager.notify(java.util.UUID.randomUUID().toString(), 3804, builder.build())
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("postLocalNotificationTest") { briefing: Boolean ->
      postDiagnostic(requireNotNull(appContext.reactContext), briefing, true)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("postPushTestNotification") {
      postDiagnostic(requireNotNull(appContext.reactContext), false, false)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("eventAlarmStatus") { owner: String ->
      EventAlarm.status(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("addEventAlarm") { owner: String, eventId: String, start: Double, at: Double ->
      check(start.isFinite() && at.isFinite())
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.add(requireNotNull(appContext.reactContext), owner, eventId, start.toLong(), at.toLong())
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("addStandaloneAlarm") { owner: String, id: String, label: String, at: Double ->
      check(at.isFinite())
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.addStandalone(requireNotNull(appContext.reactContext), owner, id, label, at.toLong())
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("addRecurringStandaloneAlarm") { owner: String, id: String, label: String, at: Double, zone: String, time: String, days: List<Int> ->
      check(at.isFinite())
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.addRecurring(requireNotNull(appContext.reactContext),owner,id,label,at.toLong(),RecurringAlarmRule(zone,time,days))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("addFollowingCalendarAlarm") { owner: String, eventId: String, start: Double, at: Double, connection: String ->
      check(start.isFinite() && at.isFinite())
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.addFollowing(requireNotNull(appContext.reactContext),owner,eventId,start.toLong(),at.toLong(),connection)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("reconcileCalendarAlarm") { owner: String, id: String, start: Double, at: Double, connection: String, state: String, nextStart: Double? ->
      check(start.isFinite() && at.isFinite() && (nextStart == null || nextStart.isFinite()))
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.reconcileCalendar(requireNotNull(appContext.reactContext),owner,id,start.toLong(),at.toLong(),connection,state,nextStart?.toLong())
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("previewRecurringAlarmEdit") { owner:String,id:String,start:Double,at:Double,time:String,days:List<Int> ->
      check(start.isFinite() && at.isFinite())
      EventAlarm.previewRecurringEdit(requireNotNull(appContext.reactContext),owner,id,start.toLong(),at.toLong(),time,days)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("editRecurringAlarm") { owner:String,id:String,start:Double,at:Double,time:String,days:List<Int>,first:Double ->
      check(start.isFinite() && at.isFinite() && first.isFinite())
      val activity=requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.editRecurring(requireNotNull(appContext.reactContext),owner,id,start.toLong(),at.toLong(),time,days,first.toLong())
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelRecurringAlarm") { owner:String,id:String,start:Double,at:Double ->
      check(start.isFinite() && at.isFinite())
      val activity=requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.cancelRecurring(requireNotNull(appContext.reactContext),owner,id,start.toLong(),at.toLong())
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setCalendarAlarmWatch") { owner:String, enabled:Boolean ->
      val activity=requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.configureWatch(requireNotNull(appContext.reactContext),owner,enabled)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("grantCalendarAlarmWatch") { owner:String,origin:String,connection:String,ids:List<String>,token:String,expiry:Double ->
      check(expiry.isFinite())
      val activity=requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      EventAlarm.grantWatch(requireNotNull(appContext.reactContext),owner,origin,connection,ids,token,expiry.toLong())
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearCalendarAlarms") { owner: String ->
      EventAlarm.clearCalendar(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelEventAlarm") { owner: String, id: String ->
      EventAlarm.cancel(requireNotNull(appContext.reactContext), owner, id)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearEventAlarms") { owner: String? ->
      EventAlarm.clear(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("reconcileEventAlarms") { owner: String? ->
      EventAlarm.reconcile(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("briefingAlarmStatus") { owner: String ->
      BriefingAlarm.status(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("configureBriefingAlarm") { owner: String, times: List<String>, zone: String, optIn: Boolean ->
      if (optIn) {
        val activity = requireNotNull(appContext.currentActivity)
        check(unlocked(activity) && !activity.isFinishing && !activity.isDestroyed)
      }
      BriefingAlarm.configure(requireNotNull(appContext.reactContext), owner, times, zone, optIn)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearBriefingAlarm") { owner: String? ->
      BriefingAlarm.clear(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("reconcileBriefingAlarm") { owner: String? ->
      BriefingAlarm.reconcile(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("briefingAlarmPermission") { kind: String ->
      BriefingAlarm.permission(requireNotNull(appContext.currentActivity), kind)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("consumeBriefingAlarm") { owner: String ->
      BriefingAlarm.consume(requireNotNull(appContext.reactContext), owner)
    }.runOnQueue(Queues.MAIN)

    // Modal/permission windows on Android may leave AppState active before the
    // main activity actually regains focus. Never start recognition on a locked device.
    AsyncFunction("voiceWindowReady") { requireMainFocus: Boolean ->
      val activity = appContext.currentActivity
      activity != null && !activity.isFinishing && !activity.isDestroyed &&
        (!requireMainFocus || activity.hasWindowFocus()) && unlocked(activity) && !HandsFreeWake.microphoneBusy
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("status") {
      val activity = requireNotNull(appContext.currentActivity)
      mapOf(
        "roleAvailable" to assistantRoleAvailable(activity),
        "roleHeld" to assistantRoleHeld(activity),
        "voiceInteractionSelected" to voiceInteractionSelected(activity),
        "tilePromptAvailable" to (Build.VERSION.SDK_INT >= 33),
        "plugged" to isPlugged(activity),
        "unlocked" to unlocked(activity)
      )
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("consumeEntry") {
      val activity = appContext.currentActivity
      activity != null && AssistantEntry.consume(activity)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("requestAssistantRole") {
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && activity.hasWindowFocus() && assistantRoleAvailable(activity))
      val roles = requireNotNull(activity.getSystemService(RoleManager::class.java))
      if (!roles.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
        activity.startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT), 3051)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("manageAssistantRole") {
      val activity = requireNotNull(appContext.currentActivity)
      check(unlocked(activity) && activity.hasWindowFocus())
      activity.startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("requestTile") {
      val activity = requireNotNull(appContext.currentActivity)
      check(Build.VERSION.SDK_INT >= 33 && unlocked(activity) && activity.hasWindowFocus())
      val bar = requireNotNull(activity.getSystemService(StatusBarManager::class.java))
      bar.requestAddTileService(ComponentName(activity, BuddyAssistantTile::class.java), "Open Buddy",
        Icon.createWithResource("android", android.R.drawable.ic_btn_speak_now), activity.mainExecutor) { _ -> }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startChargingMode") {
      appContext.currentActivity?.let { charging.start(it) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopChargingMode") { token: String ->
      charging.stop(token, "manual")
    }.runOnQueue(Queues.MAIN)
  }
}


internal fun ensureChannels(manager: NotificationManager) {
      if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(NotificationChannel("buddy_updates", "Buddy updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
          lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        })
        manager.createNotificationChannel(NotificationChannel("buddy_briefings", "Scheduled briefings", NotificationManager.IMPORTANCE_HIGH).apply {
          description = "Alerts for explicitly scheduled briefings"
          enableVibration(true)
          lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        })
      }
}

private fun postDiagnostic(context: Context, briefing: Boolean, local: Boolean): Boolean {
  val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
  ensureChannels(manager)
  if (!manager.areNotificationsEnabled()) return false
  val channel = if (briefing) "buddy_briefings" else "buddy_updates"
  if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) return false
  @Suppress("DEPRECATION")
  val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel) else Notification.Builder(context)
  builder.setSmallIcon(android.R.drawable.ic_dialog_info)
    .setContentTitle(if (local) "Buddy local test" else "Buddy push test")
    .setContentText(if (briefing) "Briefing notification channel test." else "Update notification channel test.")
    .setVisibility(Notification.VISIBILITY_PRIVATE)
    .setAutoCancel(true)
  val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
  launch?.let { builder.setContentIntent(PendingIntent.getActivity(context, 3813, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)) }
  if (Build.VERSION.SDK_INT < 26) {
    @Suppress("DEPRECATION")
    builder.setDefaults(Notification.DEFAULT_SOUND or Notification.DEFAULT_VIBRATE)
  }
  manager.notify(if (local) { if (briefing) 3831 else 3830 } else 3832, builder.build())
  return true
}
