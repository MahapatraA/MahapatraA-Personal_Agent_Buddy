package com.mahapatraa.buddy.telephony

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.role.RoleManager
import android.content.Context
import android.content.ComponentName
import android.content.Intent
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
import android.telephony.TelephonyManager
import java.util.Calendar
import org.json.JSONObject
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
  private var backgroundRules: CallerAlertPolicy.Rules? = null
  private var backgroundSpeech: BackgroundCallerSpeech? = null

  fun componentReady(context: Context): Boolean = runCatching {
    @Suppress("DEPRECATION")
    val service = context.packageManager.getServiceInfo(ComponentName(context, BuddyCallScreeningService::class.java), 0)
    service.enabled && service.exported && service.permission == Manifest.permission.BIND_SCREENING_SERVICE &&
      context.packageManager.queryIntentServices(Intent("android.telecom.CallScreeningService").setPackage(context.packageName), 0)
        .any { it.serviceInfo.name == BuddyCallScreeningService::class.java.name }
  }.getOrDefault(false)

  fun phoneStateGranted(context: Context) =
    context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED

  @Suppress("DEPRECATION")
  private fun callState(context: Context): Int? =
    if (!phoneStateGranted(context)) null
    else runCatching { context.getSystemService(TelephonyManager::class.java)?.callState }.getOrNull()

  @Synchronized
  fun backgroundEnabled() = token != null && backgroundRules != null

  private fun decodeRules(raw: String): CallerAlertPolicy.Rules {
    require(raw.length in 1..12000)
    val json = JSONObject(raw)
    fun string(obj: JSONObject, key: String) = obj.get(key) as? String ?: error("Invalid caller rule")
    val quiet = if (json.has("quiet") && json.isNull("quiet")) null else json.getJSONObject("quiet").let {
      CallerAlertPolicy.Quiet(requireNotNull(CallerAlertPolicy.minute(string(it, "start"))),
        requireNotNull(CallerAlertPolicy.minute(string(it, "end"))))
    }
    val entries = json.getJSONArray("overrides")
    require(entries.length() <= 20)
    val rules = CallerAlertPolicy.Rules(string(json, "identified"), string(json, "unidentified"), quiet,
      (0 until entries.length()).map {
        val item = entries.getJSONObject(it)
        CallerAlertPolicy.Rule(string(item, "label"), string(item, "mode"), item.get("priority") as? Boolean ?: error("Invalid caller rule"))
      })
    require(CallerAlertPolicy.valid(rules))
    return rules
  }

  fun roleAvailable(context: Context): Boolean = Build.VERSION.SDK_INT >= 29 &&
    runCatching { context.getSystemService(RoleManager::class.java)?.isRoleAvailable(RoleManager.ROLE_CALL_SCREENING) == true }.getOrDefault(false)

  fun roleHeld(context: Context): Boolean = roleAvailable(context) &&
    runCatching { context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_CALL_SCREENING) == true }.getOrDefault(false)

  // A selected Buddy default Phone app has its own Telecom callback, so it
  // need not displace the user's screening/spam app just for announcements.
  fun dialerHeld(context: Context): Boolean = IncomingCallControl.roleHeld(context)

  fun sourceAuthorized(context: Context): Boolean = dialerHeld(context) || (roleHeld(context) && componentReady(context))

  fun contactsGranted(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

  @Synchronized
  fun foreground(value: Boolean) {
    if (foreground == value) return
    foreground = value
    if (backgroundRules == null) {
      epoch++
      if (!value) activeSignal?.cancel()
    } else if (value) backgroundSpeech?.stop()
  }

  @Synchronized
  fun enabled(): Boolean = token != null

  @Synchronized
  fun enable(context: Context, callback: (Map<String, Any?>) -> Unit, rawRules: String? = null): String {
    check(sourceAuthorized(context) && contactsGranted(context))
    val rules = rawRules?.let {
      check(phoneStateGranted(context))
      decodeRules(it)
    }
    disable()
    foreground = true
    deliver = callback
    backgroundRules = rules
    if (rules != null) backgroundSpeech = BackgroundCallerSpeech(context)
    lastAt = -5000L
    return UUID.randomUUID().toString().also { token = it }
  }

  @Synchronized
  fun disable(expected: String? = null) {
    if (expected != null && token != expected) return
    epoch++; token = null; deliver = null; foreground = false
    activeSignal?.cancel()
    backgroundRules = null; backgroundSpeech?.close(); backgroundSpeech = null
  }

  // Do not override the user's sound, lock-screen, DND or ongoing-call settings.
  private fun foregroundVisible(context: Context): Boolean = foreground &&
    context.getSystemService(PowerManager::class.java)?.isInteractive == true &&
    context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false

  private fun permitted(context: Context): Boolean = runCatching {
    val audio = context.getSystemService(AudioManager::class.java) ?: return@runCatching false
    val notification = context.getSystemService(NotificationManager::class.java) ?: return@runCatching false
    token != null && sourceAuthorized(context) && contactsGranted(context) &&
      (if (backgroundRules != null) phoneStateGranted(context) else foregroundVisible(context)) &&
      audio.ringerMode == AudioManager.RINGER_MODE_NORMAL &&
      audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION) > 0 &&
      (audio.mode == AudioManager.MODE_NORMAL || audio.mode == AudioManager.MODE_RINGTONE) &&
      notification.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
  }.getOrDefault(false)

  private fun safeName(value: String?): String? {
    val name = value?.trim()?.replace(Regex("\\s+"), " ") ?: return null
    return name.takeIf(CallerAlertPolicy::validName)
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
    // A newer incoming call must invalidate an older pending announcement,
    // even if it falls within the anti-repeat window.
    if (backgroundRules != null) {
      epoch++
      activeSignal?.cancel()
      backgroundSpeech?.stop()
    }
    if (!permitted(context)) return
    val now = SystemClock.elapsedRealtime()
    if (now - lastAt < 5000L) return
    val stamp = epoch
    val authorization = token ?: return
    // Keep the number only in the lookup closure; never emit, store or log it.
    if (activeSignal != null) return
    lastAt = now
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
              if (foregroundVisible(context)) {
                runCatching { deliver?.invoke(mapOf("session" to authorization, "name" to name, "createdAt" to System.currentTimeMillis())) }
              } else {
                val rules = backgroundRules
                val speech = backgroundSpeech
                val local = Calendar.getInstance()
                val minute = local.get(Calendar.HOUR_OF_DAY) * 60 + local.get(Calendar.MINUTE)
                val text = rules?.let { CallerAlertPolicy.text(it, name, minute) }
                if (text != null && speech != null) speech.announce(text, now, permitted = {
                  epoch == stamp && token == authorization && backgroundRules === rules &&
                    !foregroundVisible(context) && permitted(context)
                }, callState = { callState(context) })
              }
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
    // When Buddy owns the phone role, InCallService owns announcement delivery
    // for that call; using both callbacks would duplicate speech.
    if (!CallerAnnouncements.dialerHeld(applicationContext)) CallerAnnouncements.incoming(applicationContext, number)
  }
}
