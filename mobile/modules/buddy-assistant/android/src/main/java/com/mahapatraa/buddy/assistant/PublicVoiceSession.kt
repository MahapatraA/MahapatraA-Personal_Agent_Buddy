package com.mahapatraa.buddy.assistant

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONObject
import java.net.URL
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

internal class PublicVoiceGrant(val origin: String, val token: String) {
  private val revoked = AtomicBoolean(false)
  fun revokeAsync() {
    if (!PublicVoicePolicy.validGrant(origin, token) || !revoked.compareAndSet(false, true)) return
    Thread({
      runCatching {
        val conn = URL(origin + "/api/locked-voice/lease").openConnection() as HttpsURLConnection
        try {
          conn.requestMethod = "DELETE"
          conn.instanceFollowRedirects = false
          conn.connectTimeout = 4_000; conn.readTimeout = 4_000
          conn.setRequestProperty("Authorization", "Bearer " + token)
          conn.responseCode
        } finally { conn.disconnect() }
      }
    }, "BuddyPublicVoiceRevoke").start()
  }
}

/** Runs inside the already-authorized microphone foreground service. No Activity,
 * keyguard dismissal, general access token, persistent transcripts or tool access. */
internal class PublicVoiceSession(
  private val context: Context,
  private val grant: PublicVoiceGrant,
  private val language: String,
  private val autoRearm: Boolean,
  private val allowed: () -> Boolean,
  private val phase: (String) -> Unit,
  private val ended: (String, Boolean) -> Unit
) {
  private val main = Handler(Looper.getMainLooper())
  private var closed = false
  private var generation = 0
  private var turns = 0
  private var misses = 0
  private var tts: TextToSpeech? = null
  private var recognizer: SpeechRecognizer? = null
  private var model: OfflineWakeEngine? = null
  private var useModel = OfflineWakeEngine.available(context)
  private val transportLock = Any()
  @Volatile private var cancelled = false
  private var connection: HttpsURLConnection? = null

  private fun live(g: Int) = !closed && g == generation && allowed()
  fun start() {
    if (closed || !allowed()) { finish("Public voice unavailable."); return }
    phase("voice-starting")
    watch()
    val g = ++generation
    try {
      tts = TextToSpeech(context) { status ->
        main.post {
          if (!live(g)) return@post
          val engine = tts
          val locale = Locale.forLanguageTag(language)
          val voice = runCatching {
            engine?.voices.orEmpty().filter { !it.isNetworkConnectionRequired &&
              !it.features.orEmpty().contains("notInstalled") && it.locale.language == locale.language }
              .sortedByDescending { it.locale == locale }.firstOrNull()
          }.getOrNull()
          if (status != TextToSpeech.SUCCESS || engine == null || voice == null ||
              runCatching { engine.setVoice(voice) }.getOrDefault(TextToSpeech.ERROR) != TextToSpeech.SUCCESS) {
            finish("Install an offline English text-to-speech voice, or use manual chat.")
          } else speak("Yes, how can I help?", ::listen)
        }
      }
      main.postDelayed({ if (live(g)) finish("Speech playback could not start.") }, 10_000L)
    } catch (_: Exception) { finish("Speech playback unavailable.") }
  }
  private fun watch() {
    if (closed) return
    if (!allowed()) { finish("Public voice permission or session ended."); return }
    main.postDelayed({ watch() }, 1000L)
  }
  private fun releaseMic() {
    model?.cancel(); model = null
    val old = recognizer; recognizer = null
    runCatching { old?.cancel() }; runCatching { old?.destroy() }
  }
  private fun speak(text: String, next: () -> Unit) {
    if (!allowed() || closed) { finish("Voice session ended."); return }
    releaseMic()
    val engine = tts ?: run { finish("Speech playback unavailable."); return }
    val g = ++generation
    val id = "buddy-public-$g"
    phase("voice-speaking")
    try {
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) {
          if (utteranceId == id) main.postDelayed({ if (live(g)) next() }, 350L)
        }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
          if (utteranceId == id) main.post { if (live(g)) finish("Speech playback failed.") }
        }
      })
      if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) {
        finish("Speech playback failed."); return
      }
      main.postDelayed({ if (live(g)) finish("Speech playback timed out.") }, 45_000L)
    } catch (_: Exception) { finish("Speech playback unavailable.") }
  }
  private fun listen() {
    if (!allowed() || closed) { finish("Public voice session ended."); return }
    if (turns >= PublicVoicePolicy.MAX_TURNS) {
      endConversation("Conversation question limit reached."); return
    }
    releaseMic()
    val g = ++generation
    phase("voice-starting")
    if (useModel) {
      val capture = OfflineWakeEngine(context, ready = { if (live(g)) phase("voice-listening") }, finished = {}, command = { transcript ->
        if (live(g)) {
          if (transcript.isNullOrBlank() && HandsFreeWake.platformSupported(context)) {
            useModel = false
            listen()
          } else heard(g, transcript)
        }
      })
      model = capture
      capture.start()
      main.postDelayed({ if (live(g)) finish("Offline command recognition timed out.") }, 35_000L)
      return
    }
    if (!HandsFreeWake.platformSupported(context)) { finish("Offline command recognition unavailable."); return }
    try {
      val engine = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      recognizer = engine
      engine.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { if (live(g)) phase("voice-listening") }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onError(error: Int) {
          if (!live(g)) return
          if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) heard(g, null)
          else finish("Offline command recognition error ($error).")
        }
        override fun onResults(results: Bundle?) {
          if (live(g)) heard(g, results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull())
        }
      })
      engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1))
      main.postDelayed({ if (live(g)) heard(g, null) }, 15_000L)
    } catch (_: Exception) { finish("Offline command recognition unavailable.") }
  }
  private fun heard(g: Int, transcript: String?) {
    if (!live(g)) return
    releaseMic()
    generation++
    val question = transcript?.trim().orEmpty()
    if (question.isEmpty() || question.length > 350) {
      if (++misses >= 2) endConversation("No speech detected. Public voice ended.")
      else speak("I didn't catch that. Try again.", ::listen)
      return
    }
    misses = 0
    when (PublicVoicePolicy.spokenEnd(question)) {
      PublicVoicePolicy.SpokenEnd.DISARM -> { speak("Goodbye.", { finish("Stopped by voice.") }); return }
      PublicVoicePolicy.SpokenEnd.CONVERSATION -> { endConversation("Conversation ended by voice."); return }
      PublicVoicePolicy.SpokenEnd.NONE -> {}
    }
    turns++
    if (PublicVoicePolicy.requiresUnlock(question)) {
      speak("Please unlock Buddy to use personal information or perform an action.", ::listen)
      return
    }
    phase("voice-thinking")
    val request = ++generation
    Thread({
      val reply = runCatching { ask(question) }.getOrNull()
      main.post {
        if (!live(request)) return@post
        if (reply == null) speak("I couldn't reach Buddy. Please try again after opening the app.", { finish("Voice service unavailable.") })
        else speak(reply, ::listen)
      }
    }, "BuddyPublicVoiceRequest").start()
    main.postDelayed({ if (live(request)) finish("Voice request timed out.") }, 25_000L)
  }
  private fun ask(question: String): String {
    val conn = URL(grant.origin + "/api/locked-voice/answer").openConnection() as HttpsURLConnection
    try {
      synchronized(transportLock) {
        check(!cancelled)
        connection = conn
      }
      conn.requestMethod = "POST"
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 8_000
      conn.readTimeout = 18_000
      conn.setRequestProperty("Authorization", "Bearer " + grant.token)
      conn.setRequestProperty("Content-Type", "application/json")
      conn.setRequestProperty("Accept", "application/json")
      conn.doOutput = true
      conn.outputStream.use { it.write(JSONObject().put("question", question).toString().toByteArray(Charsets.UTF_8)) }
      check(conn.responseCode == 200)
      val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
        val buffer = CharArray(4096)
        val text = StringBuilder()
        while (true) {
          val n = reader.read(buffer)
          if (n < 0) break
          check(text.length + n <= 8192)
          text.append(buffer, 0, n)
        }
        text.toString()
      }
      return JSONObject(body).getString("reply").also { check(it.isNotBlank() && it.length <= 700) }
    } finally {
      synchronized(transportLock) { if (connection === conn) connection = null }
      conn.disconnect()
    }
  }
  private fun endConversation(reason: String) {
    if (!autoRearm) { speak("Goodbye.", { finish(reason) }); return }
    if (closed || !allowed()) { finish(reason); return }
    releaseMic()
    val request = ++generation
    phase("voice-resetting")
    // Clear server context before another person can wake the service. Keep
    // the original lease and quota, never mint or renew a token while locked.
    Thread({
      val reset = runCatching { resetConversation() }.getOrDefault(false)
      main.post {
        if (!live(request)) return@post
        if (!reset) { finish("Could not rearm: voice lease expired, limit reached, or network unavailable."); return@post }
        speak("Say Hey Buddy when you need me again.", {
          if (allowed()) {
            close(revoke = false)
            ended(reason, true)
          } else finish(reason)
        })
      }
    }, "BuddyPublicVoiceReset").start()
    main.postDelayed({ if (live(request)) finish("Could not rearm: voice reset timed out.") }, 15_000L)
  }
  private fun resetConversation(): Boolean {
    val conn = URL(grant.origin + "/api/locked-voice/conversation/end").openConnection() as HttpsURLConnection
    try {
      synchronized(transportLock) { check(!cancelled); connection = conn }
      conn.requestMethod = "POST"
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 5_000; conn.readTimeout = 8_000
      conn.setRequestProperty("Authorization", "Bearer " + grant.token)
      return conn.responseCode == 204
    } finally {
      synchronized(transportLock) { if (connection === conn) connection = null }
      conn.disconnect()
    }
  }
  private fun finish(reason: String) {
    if (closed) return
    close()
    ended(reason, false)
  }
  fun close(revoke: Boolean = true) {
    if (closed) return
    closed = true; generation++
    cancelled = true
    main.removeCallbacksAndMessages(null)
    releaseMic()
    runCatching { tts?.stop() }; runCatching { tts?.shutdown() }; tts = null
    // No blocking network cancellation on the main thread. Server checks the
    // parent account session and automatically expires the scoped capability.
    val active = synchronized(transportLock) { connection }
    Thread({ runCatching { active?.disconnect() } }, "BuddyPublicVoiceStop").start()
    if (revoke) grant.revokeAsync()
  }
}
