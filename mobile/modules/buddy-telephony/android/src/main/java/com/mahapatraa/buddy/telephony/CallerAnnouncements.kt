package com.mahapatraa.buddy.telephony

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.role.RoleManager
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.ContactsContract.PhoneLookup
import android.telecom.Call
import android.telecom.CallScreeningService
import android.telecom.TelecomManager
import java.util.UUID
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** In-memory, UI-session-only authorization. Gate mutations and result delivery are synchronized. */
internal object CallerAnnouncements {
  private val main = Handler(Looper.getMainLooper())
  // No backlog, no polling, no retained call data. A busy lookup is skipped.
  private val worker = ThreadPoolExecutor(0, 1, 10, TimeUnit.SECONDS, SynchronousQueue<Runnable>())
  private var foreground = false
  private var epoch = 0L
  private var token: String? = null
  private var deliver: ((Map<String, Any?>) -> Unit)? = null
  private var lastAt = -5000L
  private var activeSignal: CancellationSignal? = null

  fun roleAvailable(context: Context): Boolean = Build.VERSION.SDK_INT >= 29 &&
    runCatching { context.getSystemService(RoleManager::class.java)?.isRoleAvailable(RoleManager.ROLE_CALL_SCREENING) == true }.getOrDefault(false)

  fun roleHeld(context: Context): Boolean = roleAvailable(context) &&
    runCatching { context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_CALL_SCREENING) == true }.getOrDefault(false)

  fun contactsGranted(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

  @Synchronized
  fun foreground(value: Boolean) { foreground = value; epoch++; if (!value) activeSignal?.cancel() }

  @Synchronized
  fun enabled(): Boolean = token != null

  @Synchronized
  fun enable(context: Context, callback: (Map<String, Any?>) -> Unit): String {
    check(roleHeld(context) && contactsGranted(context))
    epoch++
    foreground = true
    deliver = callback
    return UUID.randomUUID().toString().also { token = it }
  }

  @Synchronized
  fun disable() { epoch++; token = null; deliver = null; foreground = false; activeSignal?.cancel() }

  // Do not override the user's sound, lock-screen, DND or ongoing-call settings.
  private fun permitted(context: Context): Boolean = runCatching {
    val audio = context.getSystemService(AudioManager::class.java) ?: return@runCatching false
    val notification = context.getSystemService(NotificationManager::class.java) ?: return@runCatching false
    foreground && token != null && roleHeld(context) && contactsGranted(context) &&
      context.getSystemService(PowerManager::class.java)?.isInteractive == true &&
      context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false &&
      audio.ringerMode == AudioManager.RINGER_MODE_NORMAL &&
      (audio.mode == AudioManager.MODE_NORMAL || audio.mode == AudioManager.MODE_RINGTONE) &&
      notification.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
  }.getOrDefault(false)

  private fun safeName(value: String?): String? {
    val name = value?.trim()?.replace(Regex("\\s+"), " ") ?: return null
    return name.takeIf { it.length in 1..80 && Regex("^[\\p{L}\\p{M} .’'_-]+$").matches(it) && Regex("\\p{L}").containsMatchIn(it) }
  }

  private fun lookup(context: Context, number: String?, signal: CancellationSignal): String? {
    if (number == null || !Regex("^\\+?[0-9]{3,15}$").matches(number)) return null
    val uri = Uri.withAppendedPath(PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
    return runCatching {
      val names = linkedSetOf<String>()
      context.contentResolver.query(uri, arrayOf(PhoneLookup.DISPLAY_NAME), null, null, null, signal)?.use { cursor ->
        var rows = 0
        while (cursor.moveToNext()) {
          if (++rows > 20) return@runCatching null
          val name = safeName(cursor.getString(0)) ?: return@runCatching null
          names.add(name)
          if (names.size > 1) return@runCatching null
        }
      }
      names.singleOrNull()
    }.getOrNull()
  }

  /** Called only after the screening service has allowed the call. */
  @Synchronized
  fun incoming(context: Context, number: String?) {
    if (!permitted(context)) return
    val now = SystemClock.elapsedRealtime()
    if (now - lastAt < 5000L) return
    val stamp = epoch
    val authorization = token ?: return
    lastAt = now
    // Keep the number only in the lookup closure; never emit, store or log it.
    if (activeSignal != null) return
    val signal = CancellationSignal()
    activeSignal = signal
    val timeout = Runnable { signal.cancel() }
    main.postDelayed(timeout, 1500L)
    val queued = runCatching {
      worker.execute {
        val name = if (signal.isCanceled) null else lookup(context, number, signal)
        main.post {
          synchronized(CallerAnnouncements) {
            main.removeCallbacks(timeout)
            if (activeSignal === signal) activeSignal = null
            if (!signal.isCanceled && epoch == stamp && token == authorization &&
                SystemClock.elapsedRealtime() - now <= 2000L && permitted(context)) {
              runCatching { deliver?.invoke(mapOf("session" to authorization, "name" to name, "createdAt" to System.currentTimeMillis())) }
            }
          }
        }
      }
    }.isSuccess
    if (!queued) { main.removeCallbacks(timeout); activeSignal = null }
  }
}

/** Strict allow-only call screening. Android continues to own ringing and call UI. */
class BuddyCallScreeningService : CallScreeningService() {
  override fun onScreenCall(details: Call.Details) {
    if (Build.VERSION.SDK_INT >= 29 && details.callDirection == Call.Details.DIRECTION_OUTGOING) return
    // Respond before permissions, contact I/O or app/voice work; never block or silence calls.
    respondToCall(details, CallResponse.Builder().setDisallowCall(false).build())
    if (Build.VERSION.SDK_INT < 29 || details.callDirection != Call.Details.DIRECTION_INCOMING) return
    val handle = details.handle
    val number = if (details.handlePresentation == TelecomManager.PRESENTATION_ALLOWED && handle?.scheme == "tel") handle.schemeSpecificPart else null
    CallerAnnouncements.incoming(applicationContext, number)
  }
}
