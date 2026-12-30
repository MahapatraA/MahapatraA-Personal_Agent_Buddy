package com.mahapatraa.buddy.assistant

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService

internal fun voiceInteractionSelected(context: Context): Boolean =
  runCatching {
    VoiceInteractionService.isActiveService(context, ComponentName(context, BuddyVoiceInteractionService::class.java))
  }.getOrDefault(false)

/** The system owns binding and invocation. Selection does not grant microphone
 * consent, start recognition, renew a grant, or restore a killed process. */
class BuddyVoiceInteractionService : VoiceInteractionService() {
  override fun onReady() {
    super.onReady()
    setDisabledShowContext(VoiceInteractionSession.SHOW_WITH_ASSIST or VoiceInteractionSession.SHOW_WITH_SCREENSHOT)
  }

  override fun onLaunchVoiceAssistFromKeyguard() {
    if (voiceInteractionSelected(this)) showSession(Bundle(), 0)
  }

  override fun onShutdown() {
    HandsFreeWake.roleEnded(this)
    super.onShutdown()
  }
}

class BuddyVoiceInteractionSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = BuddySystemVoiceSession(this)
}

private class BuddySystemVoiceSession(private val app: Context) : VoiceInteractionSession(app) {
  override fun onPrepareShow(args: Bundle?, showFlags: Int) {
    if (Build.VERSION.SDK_INT >= 26) setUiEnabled(false)
  }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    // Never interpret system/external extras, screenshot or assist context as
    // a command. Use an existing explicitly armed lease, or the unlock-first UI.
    try {
      if (voiceInteractionSelected(app)) {
        if (HandsFreeWake.invokeSystemAssistant(app)) { hide(); return }
        if (Build.VERSION.SDK_INT >= 26) {
          // Keep the session alive while its assistant activity is visible.
          startAssistantActivity(Intent(app, BuddyAssistActivity::class.java).setAction(Intent.ACTION_ASSIST))
          return
        }
      }
    } catch (_: Exception) { /* OEM may refuse launch; launcher/tile remain available. */ }
    hide()
  }
}
