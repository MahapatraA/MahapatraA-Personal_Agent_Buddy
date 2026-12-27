package com.mahapatraa.buddy.assistant

import android.app.StatusBarManager
import android.app.role.RoleManager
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
    OnNewIntent { sendEvent("entryAvailable", emptyMap<String, Any>()) }
    OnActivityEntersForeground { sendEvent("entryAvailable", emptyMap<String, Any>()) }
    OnActivityEntersBackground { charging.stop(null, "background") }
    OnActivityDestroys { charging.stop(null, "background") }
    OnDestroy { charging.stop(null, "background") }

    AsyncFunction("status") {
      val activity = requireNotNull(appContext.currentActivity)
      mapOf(
        "roleAvailable" to assistantRoleAvailable(activity),
        "roleHeld" to assistantRoleHeld(activity),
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
