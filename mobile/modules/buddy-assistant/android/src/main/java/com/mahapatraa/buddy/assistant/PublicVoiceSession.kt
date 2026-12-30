package com.mahapatraa.buddy.assistant

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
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

internal class PublicVoiceGrant(val origin: String, val token: String, val scopes: Int = 0, val privateKey: PrivateVoiceKey? = null) {
  private val revoked = AtomicBoolean(false)
  fun resetAfterCall(): Boolean {
    if (revoked.get() || !PublicVoicePolicy.validGrant(origin, token)) return false
    val conn = URL(origin + "/api/locked-voice/conversation/resume-after-call").openConnection() as HttpsURLConnection
    try {
      conn.requestMethod = "POST"
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 5_000; conn.readTimeout = 8_000
      conn.setRequestProperty("Authorization", "Bearer " + token)
      return conn.responseCode == 204 && !revoked.get()
    } finally { conn.disconnect() }
  }
  fun revokeAsync() {
    if (!revoked.compareAndSet(false, true)) return
    privateKey?.destroy()
    if (!PublicVoicePolicy.validGrant(origin, token)) return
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
  private val owner: String,
  private val wakeToken: String,
  private val autoRearm: Boolean,
  private val allowed: () -> Boolean,
  private val phase: (String) -> Unit,
  private val ended: (String, Boolean) -> Unit,
  private val callRequested: () -> Unit
) {
  private val main = Handler(Looper.getMainLooper())
  private var closed = false
  private var generation = 0
  private var turns = 0
  private var misses = 0
  private var captureFailures = 0
  private var confirmationPending = false
  private var reminderConfirmationPending = false
  private var discardDraftOnNextRequest = false
  private var pendingCall: LockedCallPolicy.Pending? = null
  private var pendingChoices: LockedCallPolicy.Choices? = null
  private var tts: TextToSpeech? = null
  private var recognizer: SpeechRecognizer? = null
  private var model: OfflineWakeEngine? = null
  private var useModel = OfflineWakeEngine.available(context)
  private val transportLock = Any()
  @Volatile private var cancelled = false
  private var connection: HttpsURLConnection? = null

  private var privateEngaged = false
  private var authInvitation: String? = null
  private var privateToken: String? = null
  private var privateUntil = 0L
  private var privateTurns = 0
  private val privateAlarm = PrivateAlarmDialogue()
  private var privateAlarmQuestion: String? = null
  private fun editScope() = grant.privateKey?.scopes?.contains(PrivateAlarmEditPolicy.SCOPE)==true
  private val privateLocal by lazy { PrivateVoiceLocalReads(context, owner, wakeToken, grant.privateKey?.scopes.orEmpty()) { privateValid() && allowed() } }
  private fun privateValid() = privateToken != null && PrivateVoicePolicy.canRead(SystemClock.elapsedRealtime(), privateUntil, HandsFreeWake.session?.let { it.owner == owner && it.token == wakeToken } == true, !closed)
  private fun live(g: Int) = !closed && g == generation && allowed()
  fun start(initialCommand: String = "") {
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
          } else if (initialCommand.isNotEmpty()) heard(g, initialCommand)
          else speak("Yes, how can I help?", ::listen)
        }
      }
      main.postDelayed({ if (live(g)) finish("Speech playback could not start.") }, 10_000L)
    } catch (_: Exception) { finish("Speech playback unavailable.") }
  }
  private fun watch() {
    if (closed) return
    if (!allowed()) { finish("Public voice permission or session ended."); return }
    if (privateToken != null && (!privateValid() || !PrivateVoiceKeys.supported(context))) { finish("Private conversation expired."); return }
    if (model?.stalled(SystemClock.elapsedRealtime()) == true) retryCapture(generation, fallback = true)
    main.postDelayed({ watch() }, 1000L)
  }
  private fun releaseMic() {
    generation++ // Invalidate callbacks before cancellation can deliver an error.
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
  private fun waitForMicRelease(g: Int, deadline: Long) {
    if (!live(g)) return
    if (!OfflineWakeEngine.busy) { listen(); return }
    if (SystemClock.elapsedRealtime() >= deadline) {
      finish("Microphone release not confirmed. Open Buddy to retry."); return
    }
    main.postDelayed({ waitForMicRelease(g, deadline) }, 200L)
  }

  private fun retryCapture(g: Int, fallback: Boolean = false) {
    if (!live(g)) return
    if (privateToken != null) { finish("Private conversation interrupted."); return }
    // A recognition failure is not confirmation; never carry a pending
    // call or event approval across an interrupted capture.
    pendingCall = null
    pendingChoices = null
    confirmationPending = false
    reminderConfirmationPending = false
    discardDraftOnNextRequest = true
    if (fallback && HandsFreeWake.platformSupported(context)) useModel = false
    releaseMic()
    if (++captureFailures >= 3) {
      endConversation("Offline command recognition repeatedly interrupted.", recovery = true); return
    }
    val retry = generation
    phase("voice-starting")
    main.postDelayed({ if (live(retry)) listen() }, HandsFreeWakePolicy.retryDelay(captureFailures))
  }

  private fun listen() {
    if (!allowed() || closed) { finish("Public voice session ended."); return }
    if (turns >= PublicVoicePolicy.MAX_TURNS) {
      endConversation("Conversation question limit reached."); return
    }
    releaseMic()
    val g = ++generation
    phase("voice-starting")
    if (OfflineWakeEngine.busy) {
      waitForMicRelease(g, SystemClock.elapsedRealtime() + HandsFreeWakePolicy.MIC_RELEASE_WAIT_MS)
      return
    }
    if (useModel) {
      val capture = OfflineWakeEngine(context, ready = { if (live(g)) phase("voice-listening") }, finished = {}, command = { transcript, failed ->
        if (live(g)) {
          if (failed) retryCapture(g, fallback = true)
          else heard(g, transcript)
        }
      })
      model = capture
      if (!capture.start()) { retryCapture(g); return }
      main.postDelayed({ if (live(g)) retryCapture(g, fallback = true) }, 35_000L)
      return
    }
    if (!HandsFreeWake.platformSupported(context)) { finish("Offline command recognition unavailable."); return }
    try {
      val engine = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      recognizer = engine
      var ready = false
      fun readyForSpeech() {
        if (live(g)) { ready = true; phase("voice-listening") }
      }
      engine.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { readyForSpeech() }
        override fun onBeginningOfSpeech() { readyForSpeech() }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onError(error: Int) {
          if (!live(g)) return
          when (error) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> heard(g, null)
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_AUDIO,
            SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> retryCapture(g)
            else -> finish("Offline command recognition error ($error).")
          }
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
      main.postDelayed({
        if (live(g)) {
          if (HandsFreeWakePolicy.windowTimedOut(ready)) retryCapture(g) else heard(g, null)
        }
      }, 15_000L)
    } catch (_: Exception) { retryCapture(g) }
  }
  private fun heard(g: Int, transcript: String?) {
    if (!live(g)) return
    releaseMic()
    captureFailures = 0
    val question = transcript?.trim().orEmpty()
    val confirmed = confirmationPending && PublicVoicePolicy.confirmsEvent(question)
    confirmationPending = false
    val hadReminderPreview = reminderConfirmationPending
    val confirmedReminder = reminderConfirmationPending && PublicVoicePolicy.confirmsReminder(question)
    reminderConfirmationPending = false
    // If this utterance is handled locally, the next request must invalidate
    // any backend event draft/preview. Forwarded turns consume the flag.
    val discardDraft = discardDraftOnNextRequest
    discardDraftOnNextRequest = true
    val priorCall = pendingCall
    val priorChoices = pendingChoices
    pendingCall = null
    pendingChoices = null
    if (question.isEmpty() || question.length > 350) {
      privateAlarm.clear(); privateAlarmQuestion=null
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
    if (privateToken != null) { askPrivate(question); return }
    if (PrivateAlarmEditPolicy.confirmationUtterance(question)) { speak("No active private alarm preview.", ::listen); return }
    if (PrivateAlarmEditPolicy.explicit(question) && !(hadReminderPreview && PrivateAlarmEditPolicy.clean(question) in setOf("cancel alarm","cancel reminder","cancel the alarm","cancel the reminder"))) {
      if (editScope()) { beginPrivate(question); return }
      if (!PrivateAlarmEditPolicy.listing(question)) { privateHandoff(question); return }
    }
    if (PublicVoicePolicy.privateReadRequest(question) && grant.privateKey != null) { beginPrivate(question); return }
    if ((priorCall != null || priorChoices != null) && LockedCallPolicy.cancels(question)) {
      speak("Call cancelled.", ::listen); return
    }
    if (LockedCallPolicy.handles(question) || priorChoices != null || priorCall != null) {
      handleCall(question, priorCall, priorChoices); return
    }
    val calendarAllowed = PublicVoicePolicy.hasScope(grant.scopes, PublicVoicePolicy.CALENDAR)
    if (PublicVoicePolicy.confirmsEvent(question) && (!calendarAllowed || !confirmed)) {
      speak("No active event confirmation. Ask me to schedule the event again.", ::listen)
      return
    }
    val reminderAllowed = PublicVoicePolicy.hasScope(grant.scopes, PublicVoicePolicy.REMINDER)
    if (PublicVoicePolicy.confirmsReminder(question) && (!reminderAllowed || !confirmedReminder)) {
      speak("No active alarm confirmation. Ask me to set the alarm again.", ::listen); return
    }
    if ((confirmed || confirmedReminder) && !EventAlarm.voiceReady(context, owner)) {
      speak("Buddy alarm permissions or storage are unavailable. Unlock Buddy to schedule the alarm or event.", ::listen)
      return
    }
    if (PublicVoicePolicy.privateReadRequest(question) || (PublicVoicePolicy.requiresUnlock(question) && !(calendarAllowed && PublicVoicePolicy.calendarUtterance(question)) && !(reminderAllowed && PublicVoicePolicy.reminderUtterance(question)))) {
      privateHandoff(question)
      return
    }
    discardDraftOnNextRequest = false
    phase("voice-thinking")
    val request = ++generation
    Thread({
      val reply = runCatching { ask(question, discardDraft) }.getOrNull()
      main.post {
        if (!live(request)) return@post
        if (reply == null) {
          // Never automatically repeat a confirmed action: the remote write may have succeeded.
          if (confirmed || confirmedReminder) speak(if (confirmed) "Calendar creation could not be confirmed. Check Google Calendar before trying again." else "No Buddy alarm was registered. Ask again when connected.", { finish("Voice action response unavailable.") })
          else endConversation("Voice service unavailable.", recovery = true)
        }
        else {
          if (reply.requiresUnlock) { if (grant.privateKey != null && PublicVoicePolicy.privateReadRequest(question)) beginPrivate(question) else privateHandoff(question); return@post }
          confirmationPending = calendarAllowed && reply.confirmationRequired
          reminderConfirmationPending = reminderAllowed && reply.reminderConfirmationRequired
          val spoken = if (reply.standaloneAlarm != null) {
            val alarm = reply.standaloneAlarm
            if (PublicVoicePolicy.mayScheduleStandalone(grant.scopes, confirmedReminder, live(request)) &&
              runCatching { EventAlarm.addStandaloneFromVoice(context, owner, wakeToken, alarm.id, alarm.title, alarm.at,alarm.recurrence) }.isSuccess)
              "Buddy alarm scheduled."
            else "Buddy alarm was not set. Unlock Buddy to check permissions and try again."
          } else if (reply.alarm != null) {
            val alarm = reply.alarm
            if (PublicVoicePolicy.mayScheduleAlarm(grant.scopes, confirmed, live(request)) &&
              runCatching { EventAlarm.addFromVoice(context, owner, wakeToken, alarm.eventId, alarm.start, alarm.at) }.isSuccess)
              reply.text + " Buddy alarm scheduled."
            else reply.text + " Buddy alarm was not set. Open Buddy to check it."
          } else reply.text
          speak(spoken, ::listen)
        }
      }
    }, "BuddyPublicVoiceRequest").start()
    main.postDelayed({ if (live(request)) finish("Voice request timed out. Check Calendar before retrying a confirmed event.") }, 45_000L)
  }
  private fun handleCall(question: String, prior: LockedCallPolicy.Pending?, choices: LockedCallPolicy.Choices?) {
    if (!PublicVoicePolicy.hasScope(grant.scopes, PublicVoicePolicy.CALL) || !LockedCall.ready(context)) {
      speak("Voice phone calls are not authorized or available. Unlock Buddy to use your phone.", ::listen); return
    }
    val confirming = LockedCallPolicy.confirms(question)
    val choosing = LockedCallPolicy.selectionIntent(question) || (choices != null && LockedCallPolicy.choice(question) != null)
    val referring = LockedCallPolicy.contextual(question)
    val lookup = LockedCallPolicy.lookupOnly(question)
    val name = when {
      confirming -> prior?.query
      choosing -> choices?.query
      referring -> prior?.query ?: choices?.query
      else -> LockedCallPolicy.contact(question)
    }
    val now = SystemClock.elapsedRealtime()
    if (confirming && (prior == null || now >= prior.expires) || choosing && (choices == null || now >= choices.expires) || referring && (prior?.expires ?: choices?.expires ?: 0L) <= now) {
      speak("No active call selection or confirmation. Ask me to call the contact again.", ::listen); return
    }
    if (name == null) {
      speak("No call requested. Use call followed by a saved contact name. Incoming calls use your phone app.", ::listen); return
    }
    // Contact names, choices and confirmations are exclusively local; invalidate
    // any unrelated server-side draft before the next remote turn.
    phase("voice-thinking")
    val request = ++generation
    Thread({
      val options = runCatching { LockedCall.resolveCandidates(context, name) }.getOrNull()
      main.post {
        if (!live(request)) return@post
        val time = SystemClock.elapsedRealtime()
        if (options == null || !LockedCall.ready(context)) {
          speak("No safely callable saved contact matched. Unlock to choose a number.", ::listen)
        } else if (confirming) {
          if (!LockedCallPolicy.mayConfirmOptions(prior, question, time, LockedCall.ready(context), options)) {
            speak("Call confirmation expired or contact changed. Ask again.", ::listen)
          } else {
            releaseMic()
            val accepted = LockedCall.place(context, requireNotNull(prior).contact)
            if (accepted && autoRearm) {
              close(revoke = false)
              callRequested()
            } else finish(if (accepted) "Call requested through Android. Wake listening stopped." else "Android could not request the call. Wake listening stopped.")
          }
        } else if (choosing) {
          val selected = LockedCallPolicy.select(choices, question, time, options)
          if (selected == null) speak("Selection expired, invalid or contact changed. Ask again.", ::listen)
          else confirmContact(selected)
        } else if (referring) {
          val expected = prior?.options ?: choices?.options
          val selected = prior?.contact ?: choices?.options?.singleOrNull()
          if (expected != options || selected == null) {
            if (expected == options && choices != null) pendingChoices = choices
            speak("Choose a numbered contact first, or repeat the contact name.", ::listen)
          } else confirmContact(LockedCallPolicy.Pending(selected, prior?.expires ?: requireNotNull(choices).expires, options, name))
        } else if (options.size == 1 && !lookup) {
          confirmContact(LockedCallPolicy.Pending(options.single(), time + LockedCallPolicy.CONFIRM_MS, options, name))
        } else {
          pendingChoices = LockedCallPolicy.Choices(options, time + LockedCallPolicy.CONFIRM_MS, name)
          val numbered = options.mapIndexed { index, contact -> "Option ${index + 1}, ${contact.name}, number ending in ${digits(contact)}" }.joinToString(". ")
          speak("I found ${options.size} matching contact numbers. $numbered. Say choose number one, two or three, or cancel call.", ::listen)
        }
      }
    }, "BuddyLockedContactLookup").start()
    main.postDelayed({ if (live(request)) finish("Contact lookup timed out. No call requested.") }, 8_000L)
  }

  private fun digits(contact: LockedCallPolicy.Contact) = contact.number.takeLast(4).toList().joinToString(" ")
  private fun confirmContact(pending: LockedCallPolicy.Pending) {
    pendingCall = pending
    speak("Call ${pending.contact.name}, number ending in ${digits(pending.contact)}? Say confirm call or cancel call.", ::listen)
  }
  private data class AlarmResult(val eventId: String, val start: Long, val at: Long)
  private data class StandaloneResult(val id: String, val title: String, val at: Long,val recurrence:RecurringAlarmRule?)
  private fun beginPrivate(question: String) {
    val key = grant.privateKey?.takeIf { it.owner == owner } ?: run { privateHandoff(question); return }
    privateEngaged = true
    releaseMic()
    speak("Authenticate using the Buddy notification to continue privately. Answers may be spoken aloud.", {
      phase("voice-authenticating")
      val request = ++generation
      Thread({
        val challenge = runCatching { privatePost("challenge", JSONObject()) }.getOrNull()
        main.post {
          if (!live(request)) return@post
          val nonce = challenge?.optString("nonce").orEmpty()
          val ttl = challenge?.optInt("expiresInSeconds", 0) ?: 0
          if (!PrivateVoicePolicy.token(nonce) || ttl !in 1..60) { privateHandoff(question); return@post }
          val deadline = SystemClock.elapsedRealtime() + ttl * 1000L
          authInvitation = PrivateVoiceAuthentication.offer(context, key, grant.token, nonce, deadline) { proof ->
            authInvitation = null
            if (live(request)) {
              if (proof == null) privateHandoff(question)
              else authorizePrivate(question, nonce, proof)
            }
          }
          if (authInvitation == null) privateHandoff(question)
        }
      }, "BuddyPrivateChallenge").start()
      main.postDelayed({ if (live(request) && authInvitation == null) privateHandoff(question) }, 15_000L)
    })
  }
  private fun authorizePrivate(question: String, nonce: String, proof: String) {
    val request = ++generation
    phase("voice-authenticating")
    val started = SystemClock.elapsedRealtime()
    Thread({
      val result = runCatching { privatePost("authorize", JSONObject().put("nonce", nonce).put("proof", proof)) }.getOrNull()
      main.post {
        if (!live(request)) return@post
        val token = result?.optString("token").orEmpty()
        val ttl = result?.optInt("expiresInSeconds", 0) ?: 0
        val deadline = PrivateVoicePolicy.deadline(started, SystemClock.elapsedRealtime(), ttl, 120)
        if (!PrivateVoicePolicy.token(token) || deadline == null) {
          privateHandoff(question); return@post
        }
        privateToken = token; privateUntil = deadline; privateTurns = 0
        main.postDelayed({ if (!closed && privateToken == token) finish("Private conversation expired.") }, maxOf(0L, deadline-SystemClock.elapsedRealtime()))
        askPrivate(question)
      }
    }, "BuddyPrivateAuthorize").start()
    main.postDelayed({ if (live(request)) privateHandoff(question) }, 15_000L)
  }
  private fun askPrivate(question: String) {
    val token = privateToken
    if (token == null || !privateValid() || !PrivateVoicePolicy.canStartTurn(privateTurns)) { finish("Private conversation ended."); return }
    privateTurns++
    releaseMic()
    if (privateAlarm.engaged && PublicVoicePolicy.privateReadRequest(question) && !PrivateAlarmEditPolicy.explicit(question)) {
      privateAlarm.clear(); privateAlarmQuestion=null
    }
    if ((PrivateAlarmEditPolicy.explicit(question) && (!PrivateAlarmEditPolicy.listing(question) || editScope())) || privateAlarm.engaged || PrivateAlarmEditPolicy.confirmationUtterance(question)) {
      if (!editScope()) { privateHandoff(question); return }
      if (PrivateAlarmEditPolicy.explicit(question) && !PrivateAlarmEditPolicy.listing(question)) privateAlarmQuestion=question
      privateLocal.clear()
      askPrivateAlarm(question,token)
      return
    }
    phase("voice-thinking")
    val request = ++generation
    Thread({
      val answer = runCatching { privatePost("answer", JSONObject().put("privateToken", token).put("question", question)) }.getOrNull()
      main.post {
        if (!live(request)) return@post
        if (!privateValid() || answer == null) { finish("Private authorization expired or service unavailable."); return@post }
        val local = answer.optJSONObject("local")
        val text = if (local != null) privateLocal.answer(local.optString("kind"), local.optString("selector"), local.optInt("index", -1), local.optString("reference"), local.optLong("from"), local.optLong("to"), local.optString("scope"))
          else answer.optString("reply")
        if (!privateValid() || !allowed() || text.isBlank()) { finish("Private information unavailable."); return@post }
        speak(text.take(700), ::listen)
      }
    }, "BuddyPrivateRead").start()
    main.postDelayed({ if (live(request)) finish("Private request timed out.") }, 40_000L)
  }
  private fun alarmTurnAuthorized(token:String):Boolean =
    privatePost("alarm-edit/turn",JSONObject().put("privateToken",token)).optBoolean("authorized",false)
  private fun privateEditLive(token:String) = privateToken==token && privateValid() && allowed() && editScope() && PrivateVoiceKeys.supported(context)
  private fun askPrivateAlarm(question:String,token:String) {
    val key=grant.privateKey?.takeIf { it.owner==owner && editScope() } ?: run { privateHandoff(question);return }
    phase("voice-thinking")
    val request=++generation
    Thread({
      val ok=runCatching { alarmTurnAuthorized(token) }.getOrDefault(false)
      main.post {
        if(!live(request)) return@post
        if(!ok || !privateEditLive(token)) { privateAlarm.clear(); privateHandoff(privateAlarmQuestion?:question);return@post }
        val turn=runCatching {
          val rows=EventAlarm.privateRecurringInventory(context,owner,wakeToken,key) { privateEditLive(token) }
          privateAlarm.turn(question,rows,System.currentTimeMillis(),SystemClock.elapsedRealtime(),privateUntil)
        }.getOrNull()
        if(turn==null) { privateHandoff(privateAlarmQuestion?:question);return@post }
        when(turn) {
          is PrivateAlarmDialogue.Turn.Reply -> {
            if(!privateAlarm.engaged) privateAlarmQuestion=null
            if(privateEditLive(token)) speak(turn.text,::listen) else finish("Private alarm authorization ended.")
          }
          is PrivateAlarmDialogue.Turn.Authenticate -> authenticateAlarmEdit(key,token,turn.proposal,privateAlarmQuestion?:if(turn.proposal.cancel) "Cancel my "+turn.proposal.old.label+" alarm" else "Change my "+turn.proposal.old.label+" alarm")
        }
      }
    },"BuddyPrivateAlarmTurn").start()
    main.postDelayed({ if(live(request)) finish("Private alarm request timed out.") },15_000L)
  }
  private fun authenticateAlarmEdit(key:PrivateVoiceKey,token:String,proposal:PrivateAlarmProposal,fallback:String) {
    if(!privateEditLive(token) || SystemClock.elapsedRealtime()>=proposal.until) { finish("Alarm confirmation expired.");return }
    val approval=PrivateAlarmApproval(owner,wakeToken,token,proposal)
    // The recognizer was released before the request. Fresh OS authentication
    // of the local exact proposal is required; a spoken yes is never proof.
    speak("Authenticate using the Buddy notification to approve this exact alarm action.", {
      if(!privateEditLive(token) || SystemClock.elapsedRealtime()>=proposal.until) { finish("Alarm confirmation expired.");return@speak }
      phase("voice-authenticating")
      val request=++generation
      authInvitation=PrivateVoiceAuthentication.offerAlarm(context,key,approval) { proof ->
        authInvitation=null
        if(live(request)) {
          if(proof==null || !privateEditLive(token)) { privateAlarm.clear();privateHandoff(fallback) }
          else commitPrivateAlarm(key,token,approval,proof)
        }
      }
      if(authInvitation==null) { privateAlarm.clear(); privateHandoff(fallback) }
    })
  }
  private fun commitPrivateAlarm(key:PrivateVoiceKey,token:String,approval:PrivateAlarmApproval,proof:String) {
    if(!privateEditLive(token) || !PrivateVoicePolicy.canStartTurn(privateTurns)) { finish("Private alarm authorization ended. Nothing changed.");return }
    privateTurns++ // Final server revocation check is also charged to the private lease.
    phase("voice-thinking")
    val request=++generation
    Thread({
      val ok=runCatching { alarmTurnAuthorized(token) }.getOrDefault(false)
      main.post {
        if(!live(request))return@post
        if(!ok || !privateEditLive(token)) { finish("Private alarm authorization ended. Nothing changed.");return@post }
        val result=runCatching { EventAlarm.applyPrivateRecurring(context,owner,wakeToken,key,token,approval,proof) { privateEditLive(token) } }
        if(result.isFailure) {
          privateAlarm.clear(); privateAlarmQuestion=null
          speak("Alarm changed or authorization or registration was unavailable. No further action was attempted. Unlock Buddy to review.", ::listen)
        } else {
          privateAlarm.applied(result.getOrNull());privateAlarmQuestion=null
          speak(if(approval.proposal.cancel) "Repeating alarm series cancelled." else "Repeating alarm updated on this device.", ::listen)
        }
      }
    },"BuddyPrivateAlarmCommit").start()
    main.postDelayed({ if(live(request)) finish("Alarm authorization timed out. Nothing changed.") },15_000L)
  }
  private fun privatePost(path: String, payload: JSONObject): JSONObject {
    check(path in setOf("challenge", "authorize", "answer","alarm-edit/turn"))
    val conn = URL(grant.origin + "/api/locked-voice/private/" + path).openConnection() as HttpsURLConnection
    try {
      synchronized(transportLock) { check(!cancelled); connection = conn }
      conn.requestMethod = "POST"; conn.instanceFollowRedirects = false
      conn.connectTimeout = 5_000; conn.readTimeout = if (path == "answer") 30_000 else 8_000
      conn.setRequestProperty("Authorization", "Bearer " + grant.token)
      conn.setRequestProperty("Content-Type", "application/json")
      conn.doOutput = true
      conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
      check(conn.responseCode == 200)
      return JSONObject(conn.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
        val buffer = CharArray(4096); val text = StringBuilder()
        while (true) { val n = reader.read(buffer); if (n < 0) break; check(text.length + n <= 8192); text.append(buffer, 0, n) }
        text.toString()
      })
    } finally { synchronized(transportLock) { if (connection === conn) connection = null }; conn.disconnect() }
  }
  private fun privateHandoff(question: String) {
    val active = HandsFreeWake.session?.takeIf { it.owner == owner && it.token == wakeToken }
    val offered = active != null && allowed() && PrivateVoiceEntry.offer(context, owner, question, active.until)
    // End/revoke the locked grant before entering ordinary authenticated chat.
    speak(if (offered) "Unlock and open the Buddy notification to continue." else "Unlock Buddy and repeat your request.", { finish("Private request requires unlock.") })
  }
  private data class VoiceReply(val text: String, val confirmationRequired: Boolean, val alarm: AlarmResult?, val reminderConfirmationRequired: Boolean, val standaloneAlarm: StandaloneResult?, val requiresUnlock: Boolean)
  private fun ask(question: String, discardDraft: Boolean): VoiceReply {
    val conn = URL(grant.origin + "/api/locked-voice/answer").openConnection() as HttpsURLConnection
    try {
      synchronized(transportLock) {
        check(!cancelled)
        connection = conn
      }
      conn.requestMethod = "POST"
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 8_000
      conn.readTimeout = 35_000
      conn.setRequestProperty("Authorization", "Bearer " + grant.token)
      conn.setRequestProperty("Content-Type", "application/json")
      conn.setRequestProperty("Accept", "application/json")
      conn.doOutput = true
      val payload = JSONObject().put("question", question)
      if (discardDraft) payload.put("discardDraft", true)
      conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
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
      val result = JSONObject(body)
      val text = result.getString("reply").also { check(it.isNotBlank() && it.length <= 700) }
      val alarm = result.optJSONObject("alarm")?.let {
        val id = it.getString("eventId")
        val start = it.getLong("start")
        val at = it.getLong("at")
        check(id.matches(Regex("[a-zA-Z0-9_-]{1,1024}")))
        AlarmResult(id, start, at)
      }
      val standalone = result.optJSONObject("standaloneAlarm")?.let {
        val id = it.getString("id")
        val title = it.getString("title")
        check(id.matches(Regex("[0-9a-f-]{36}")) && title.isNotBlank() && title.length <= 100)
        val recurrence=it.optJSONObject("recurrence")?.let{r->
          val days=r.getJSONArray("days")
          RecurringAlarmRule(r.getString("zone"),r.getString("time"),(0 until days.length()).map{days.getInt(it)})
        }
        check(!it.has("recurrence") || recurrence!=null)
        StandaloneResult(id, title, it.getLong("at"),recurrence)
      }
      check(alarm == null || standalone == null)
      val unlock = result.optBoolean("requiresUnlock", false)
      check(!unlock || (alarm == null && standalone == null && !result.optBoolean("confirmationRequired") && !result.optBoolean("reminderConfirmationRequired")))
      return VoiceReply(text, result.optBoolean("confirmationRequired", false), alarm, result.optBoolean("reminderConfirmationRequired", false), standalone, unlock)
    } finally {
      synchronized(transportLock) { if (connection === conn) connection = null }
      conn.disconnect()
    }
  }
  private fun endConversation(reason: String, recovery: Boolean = false) {
    if (privateEngaged) {
      // Never rearm an authenticated conversation across an interruption.
      finish(reason); return
    }
    if (!autoRearm) { if (recovery) finish(reason) else speak("Goodbye.", { finish(reason) }); return }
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
        val rearm = {
          if (allowed()) {
            close(revoke = false)
            ended(if (recovery) "Recovery: " + reason else reason, true)
          } else finish(reason)
        }
        if (recovery) rearm() else speak("Say Hey Buddy when you need me again.", rearm)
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
    val revokeParent = PrivateVoicePolicy.mustRevoke(revoke, privateEngaged)
    closed = true; generation++
    PrivateVoiceAuthentication.cancel(context, authInvitation); authInvitation = null
    if (privateToken != null) privateLocal.clear()
    privateAlarm.clear(); privateAlarmQuestion=null
    privateToken = null; privateUntil = 0
    pendingCall = null
    pendingChoices = null
    cancelled = true
    main.removeCallbacksAndMessages(null)
    releaseMic()
    runCatching { tts?.stop() }; runCatching { tts?.shutdown() }; tts = null
    // No blocking network cancellation on the main thread. Server checks the
    // parent account session and automatically expires the scoped capability.
    val active = synchronized(transportLock) { connection }
    Thread({ runCatching { active?.disconnect() } }, "BuddyPublicVoiceStop").start()
    if (revokeParent) grant.revokeAsync()
  }
}
