package com.mahapatraa.buddy.telephony

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.telephony.TelephonyManager
import java.util.Locale
import java.util.UUID

/** Process-local, offline-only playback for the separately authorized native
 * announcement mode. No microphone, persistent listener, audio focus request,
 * volume change or background foreground-service start. */
internal class BackgroundCallerSpeech(context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private var engine: TextToSpeech? = null
  private var ready = false
  private var closed = false
  private var serial = 0L

  init {
    try {
      engine = TextToSpeech(context.applicationContext) { status ->
        main.post {
          val tts = engine
          if (!closed && status == TextToSpeech.SUCCESS && tts != null) {
            ready = runCatching {
              val voice = tts.voices.orEmpty().filter { !it.isNetworkConnectionRequired &&
                it.locale.language == "en" && !it.features.orEmpty().contains("notInstalled") }
                .sortedByDescending { it.locale == Locale.getDefault() }.firstOrNull()
              voice != null && tts.setVoice(voice) == TextToSpeech.SUCCESS &&
                tts.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                  .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()) == TextToSpeech.SUCCESS
            }.getOrDefault(false)
          }
        }
      }
    } catch (_: Exception) { /* The normal ringtone remains available. */ }
  }

  fun announce(text: String, observedAt: Long, permitted: () -> Boolean, callState: () -> Int?) {
    stop()
    val stamp = serial
    val id = UUID.randomUUID().toString()
    var speaking = false
    var started = 0L
    fun tick() {
      if (closed || stamp != serial) return
      val now = SystemClock.elapsedRealtime()
      if (!permitted()) { stop(); return }
      val state = callState()
      if (speaking) {
        if (state != TelephonyManager.CALL_STATE_RINGING || now - started >= 6000L) { stop(); return }
      } else {
        if (now - observedAt >= 4000L || state == null || state == TelephonyManager.CALL_STATE_OFFHOOK) { stop(); return }
        if (state == TelephonyManager.CALL_STATE_RINGING && ready && now - observedAt >= 750L) {
          val tts = engine ?: run { stop(); return }
          val success = runCatching {
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
              override fun onStart(utteranceId: String?) {}
              override fun onDone(utteranceId: String?) {
                if (utteranceId == id) main.post { if (stamp == serial) stop() }
              }
              @Deprecated("Deprecated in Java")
              override fun onError(utteranceId: String?) {
                if (utteranceId == id) main.post { if (stamp == serial) stop() }
              }
            })
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS
          }.getOrDefault(false)
          if (!success) { stop(); return }
          speaking = true; started = now
        }
      }
      main.postDelayed({ tick() }, 200L)
    }
    tick()
  }

  fun stop() {
    serial++
    runCatching { engine?.stop() }
  }
  fun close() {
    closed = true
    stop()
    main.removeCallbacksAndMessages(null)
    runCatching { engine?.shutdown() }; engine = null
  }
}
