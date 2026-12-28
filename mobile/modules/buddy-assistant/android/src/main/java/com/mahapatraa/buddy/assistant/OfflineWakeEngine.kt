package com.mahapatraa.buddy.assistant

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.AssetManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/** Offline recognition. Basic wake mode emits only a boolean. Explicit public
 * voice mode permits a bounded final command after a confident wake prefix. */
internal class OfflineWakeEngine(
  private val context: Context,
  private val ready: () -> Unit,
  private val finished: (Boolean) -> Unit,
  // Only supplied for explicitly opted-in public voice.
  private val command: ((String?, Boolean) -> Unit)? = null,
  private val unifiedWake: ((String) -> Unit)? = null
) {
  companion object {
    private const val ASSET = "buddy-wake-model-v1"
    private const val RATE = 16000
    private val workerLease = OfflineWorkerLease()
    val busy: Boolean get() = workerLease.busy
    fun available(context: Context): Boolean = runCatching {
      context.assets.open("$ASSET/am/final.mdl").use { true }
    }.getOrDefault(false)

    // Treat the unknown token and all non-exact utterances as non-matches.
    // Both recognized words must meet the threshold; partial results never activate.
    fun matches(result: String): Boolean = runCatching {
      val json = JSONObject(result)
      if (!HandsFreeWakePolicy.matches(json.optString("text"))) return@runCatching false
      val words = json.getJSONArray("result")
      words.length() == 2 && (0 until words.length()).all {
        val word = words.getJSONObject(it)
        HandsFreeWakePolicy.confidentWord(it, word.optString("word"), word.optDouble("conf", 0.0))
      }
    }.getOrDefault(false)

    fun unifiedCommand(result: String): String? = runCatching {
      val json = JSONObject(result)
      val command = HandsFreeWakePolicy.wakeCommand(json.optString("text"), true) ?: return@runCatching null
      val words = json.getJSONArray("result")
      if (words.length() < 2 || (command.isEmpty() && words.length() != 2)) return@runCatching null
      if (!(0..1).all { index ->
          val word = words.getJSONObject(index)
          HandsFreeWakePolicy.confidentWord(index, word.optString("word"), word.optDouble("conf", 0.0))
        }) return@runCatching null
      command
    }.getOrNull()

    // Model extraction is app-private, bounded by packaged assets, and atomic.
    @Synchronized private fun modelPath(context: Context, cancelled: AtomicBoolean): File {
      val root = File(context.noBackupFilesDir, ASSET)
      val stamp = File(root, ".complete")
      // APK updates invalidate an extracted model even if the asset name is unchanged.
      val version = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime.toString()
      if (stamp.isFile && stamp.readText() == version) return root
      val staging = File(context.noBackupFilesDir, "$ASSET.tmp")
      staging.deleteRecursively()
      try {
        fun copy(assets: AssetManager, path: String, target: File) {
          check(!cancelled.get())
          val names = assets.list(path).orEmpty()
          if (names.isEmpty()) {
            target.parentFile?.mkdirs()
            assets.open(path).use { input -> target.outputStream().use { input.copyTo(it) } }
          } else {
            target.mkdirs()
            names.forEach { copy(assets, "$path/$it", File(target, it)) }
          }
        }
        copy(context.assets, ASSET, staging)
        check(!cancelled.get())
        File(staging, ".complete").writeText(version)
        root.deleteRecursively()
        check(staging.renameTo(root))
        return root
      } finally { staging.deleteRecursively() }
    }
  }

  private val cancelled = AtomicBoolean(false)
  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()
  private var recorder: AudioRecord? = null
  @Volatile private var lastAudioAt = 0L
  fun stalled(now: Long): Boolean {
    val last = lastAudioAt
    return last != 0L && now - last >= 15_000L
  }
  fun start(): Boolean {
    val ticket = workerLease.acquire() ?: return false
    try { Thread({ listen(ticket) }, "BuddyOfflineWake").start() }
    catch (_: Exception) { workerLease.release(ticket); return false }
    return true
  }
  fun cancel() {
    if (!cancelled.compareAndSet(false, true)) return
    // AudioRecord.stop can block on the platform. Never block the service's
    // main thread; the worker alone releases the recorder and ownership.
    Thread({ synchronized(lock) { runCatching { recorder?.stop() } } }, "BuddyOfflineWakeStop").start()
  }

  @SuppressLint("MissingPermission")
  private fun listen(ticket: Any) {
    var detected = false
    var failed = false
    var audioReleased = true
    var transcript: String? = null
    try {
      val dir = modelPath(context, cancelled)
      if (cancelled.get()) return
      Model(dir.absolutePath).use { model ->
        (if (command == null && unifiedWake == null) Recognizer(model, RATE.toFloat(), "[\"hey buddy\", \"[unk]\"]") else Recognizer(model, RATE.toFloat())).use { recognizer ->
          recognizer.setWords(true)
          val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
          check(min > 0)
          val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, 6400))
          audioReleased = false
          try {
            synchronized(lock) {
              if (cancelled.get()) return
              check(audio.state == AudioRecord.STATE_INITIALIZED)
              recorder = audio
              audio.startRecording()
              check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            }
            lastAudioAt = SystemClock.elapsedRealtime()
            main.post { if (!cancelled.get()) ready() }
            val samples = ShortArray(1600)
            try {
              var recorded = 0
              while (!cancelled.get()) {
                val count = audio.read(samples, 0, samples.size)
                check(count > 0)
                lastAudioAt = SystemClock.elapsedRealtime()
                if (command != null) recorded += count
                if (recognizer.acceptWaveForm(samples, count)) {
                  val result = recognizer.result
                  if (unifiedWake != null) {
                    val wake = unifiedCommand(result)
                    if (wake != null) { transcript = wake; detected = true; break }
                  } else if (command == null && matches(result)) {
                    detected = true
                    break
                  } else if (command != null) {
                    val text = JSONObject(result).optString("text").trim()
                    if (text.isNotEmpty()) {
                      if (text.length <= 350) transcript = text
                      break
                    }
                  }
                }
                // No partial hypotheses are sent, even when time runs out.
                if (command != null && recorded >= RATE * 12) break
              }
            } finally { samples.fill(0) }
          } finally {
            synchronized(lock) {
              recorder = null
              runCatching { audio.stop() }
              audio.release()
              audioReleased = true
            }
          }
        }
      }
    } catch (_: Exception) {
      failed = true
      detected = false
      transcript = null
    } catch (_: LinkageError) {
      failed = true
      detected = false
      transcript = null
    } finally {
      // Do not hand the microphone to another engine if native release failed.
      if (audioReleased) workerLease.release(ticket)
      val finalTranscript = transcript
      val captureFailed = failed || !audioReleased
      main.post {
        if (!cancelled.get()) {
          if (command != null) command.invoke(if (captureFailed) null else finalTranscript, captureFailed)
          else if (!captureFailed && unifiedWake != null && detected && finalTranscript != null) unifiedWake.invoke(finalTranscript)
          else finished(!captureFailed && detected)
        }
      }
    }
  }
}
