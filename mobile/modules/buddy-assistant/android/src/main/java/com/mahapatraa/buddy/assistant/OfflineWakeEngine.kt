package com.mahapatraa.buddy.assistant

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.AssetManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/** A separate offline recognition path. Only a positive wake event leaves this engine. */
internal class OfflineWakeEngine(
  private val context: Context,
  private val ready: () -> Unit,
  private val finished: (Boolean) -> Unit
) {
  companion object {
    private const val ASSET = "buddy-wake-model-v1"
    private const val RATE = 16000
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
  fun start() {
    Thread({ listen() }, "BuddyOfflineWake").start()
  }
  fun cancel() {
    cancelled.set(true)
    // Stop a blocking read promptly. The worker alone releases the recorder.
    synchronized(lock) { runCatching { recorder?.stop() } }
  }

  @SuppressLint("MissingPermission")
  private fun listen() {
    var detected = false
    try {
      val dir = modelPath(context, cancelled)
      if (cancelled.get()) return
      Model(dir.absolutePath).use { model ->
        Recognizer(model, RATE.toFloat(), "[\"hey buddy\", \"[unk]\"]").use { recognizer ->
          recognizer.setWords(true)
          val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
          check(min > 0)
          val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, 6400))
          try {
            synchronized(lock) {
              if (cancelled.get()) return
              check(audio.state == AudioRecord.STATE_INITIALIZED)
              recorder = audio
              audio.startRecording()
              check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            }
            main.post { if (!cancelled.get()) ready() }
            val samples = ShortArray(1600)
            while (!cancelled.get()) {
              val count = audio.read(samples, 0, samples.size)
              check(count > 0)
              if (recognizer.acceptWaveForm(samples, count) && matches(recognizer.result)) {
                detected = true
                break
              }
            }
            samples.fill(0)
          } finally {
            synchronized(lock) {
              recorder = null
              runCatching { audio.stop() }
              audio.release()
            }
          }
        }
      }
    } catch (_: Exception) {
      detected = false
    } catch (_: LinkageError) {
      detected = false
    } finally {
      // Only signal once all native resources are released. Never emit audio or text.
      main.post { if (!cancelled.get()) finished(detected) }
    }
  }
}
