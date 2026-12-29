package com.mahapatraa.buddy.telephony

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.DialogInterface
import android.app.role.RoleManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.telecom.TelecomManager
import android.text.InputType
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/** No backend, React session, call logs or automatic placement. */
class BuddyDialerActivity : Activity() {
  private lateinit var body: LinearLayout
  private lateinit var number: EditText
  private lateinit var readiness: TextView
  private var placing = false
  private var confirmation: AlertDialog? = null
  private var consentGeneration = 0
  private var pendingConsent: (() -> Unit)? = null
  private var consentUntil = 0L

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    if (!DIALER_UI_READY || Build.VERSION.SDK_INT < 29) { finish(); return }
    body = phoneBody()
    label("Buddy phone · developer preview")
    label("Use only on a spare device or emulator. Restore your original Phone app after testing.")
    readiness = TextView(this).apply { textSize = 16f; setPadding(0, 8, 0, 12) }
    body.addView(readiness)
    number = EditText(this).apply {
      inputType = InputType.TYPE_CLASS_PHONE
      hint = "Phone number"
      isSaveEnabled = false
      setSingleLine(true)
    }
    body.addView(number)
    setNumberFromIntent(intent)
    button("Place call (confirm)") { confirmCall() }
    button("Notification access") {
      if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2851)
      else runCatching { startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)) }.onFailure { message("Open notification settings manually.") }
    }
    if (Build.VERSION.SDK_INT >= 34) button("Incoming full-screen notification access") {
      runCatching { startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName"))) }.onFailure { message("Open full-screen notification settings manually.") }
    }
    button("Allow contact names (optional)") {
      if (IncomingCallControl.foreground(this) && !CallerAnnouncements.contactsGranted(this))
        requestPermissions(arrayOf(Manifest.permission.READ_CONTACTS), 2863)
    }
    button("Choose Buddy as default Phone app") { requestRole() }
    button("Enable incoming voice commands · 15 min") { authorizeIncomingVoice(15) }
    button("Enable incoming voice commands · 1 hour") { authorizeIncomingVoice(60) }
    button("Enable incoming voice commands · 8 hours") { authorizeIncomingVoice(480) }
    button("Disable hands-free incoming commands") {
      clearPendingConsent()
      IncomingCallControl.setAutomaticVoice(this, false)
      message("Automatic incoming voice commands are off."); updateReadiness()
    }
    button("Open ongoing phone calls") {
      if (IncomingCallControl.roleHeld(this) && IncomingCallControl.service?.items()?.isNotEmpty() == true)
        startActivity(Intent(this, BuddyCallActivity::class.java))
      else message("No Buddy-managed call.")
    }
    button("Restore previous Phone app / default apps") { startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) }
    BuddyCallNotifications.channels(this)
  }

  override fun onNewIntent(intent: Intent) {
    clearPendingConsent()
    confirmation?.dismiss(); confirmation = null
    super.onNewIntent(intent); setIntent(intent)
    if (::number.isInitialized) setNumberFromIntent(intent)
  }

  override fun onResume() {
    super.onResume(); placing = false
    updateReadiness()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) { runPendingConsent(); updateReadiness() }
  }

  private fun updateReadiness() {
    if (!::readiness.isInitialized || isFinishing) return
    val role = if (IncomingCallControl.roleHeld(this)) "Buddy selected" else "Original Phone app selected"
    val alerts = if (BuddyCallNotifications.ready(this)) "Call alerts ready" else "Call alert permissions incomplete"
    val contacts = if (CallerAnnouncements.contactsGranted(this)) "Contact names allowed" else "Contact names off"
    val minutes = IncomingCallControl.remainingAutomaticMinutes(this)
    val voice = if (minutes > 0) "Incoming voice on · about $minutes min remaining" else "Incoming voice off"
    readiness.text = "$role · $alerts · $contacts\n$voice"
  }

  override fun onStop() {
    clearPendingConsent()
    confirmation?.dismiss(); confirmation = null
    super.onStop()
  }

  private fun clearPendingConsent() { consentGeneration++; pendingConsent = null; consentUntil = 0L }

  private fun afterDialogConsent(action: () -> Unit) {
    val stamp = ++consentGeneration
    consentUntil = SystemClock.elapsedRealtime() + 3000L
    pendingConsent = { if (stamp == consentGeneration) action() }
    // A dialog owns focus until it closes. Use actual focus rather than a
    // guessed delay; onStop or a new Android intent revokes the pending consent.
    window.decorView.post { runPendingConsent() }
    window.decorView.postDelayed({ if (stamp == consentGeneration) clearPendingConsent() }, 3000L)
  }
  private fun runPendingConsent() {
    val action = pendingConsent ?: return
    if (SystemClock.elapsedRealtime() >= consentUntil) { clearPendingConsent(); return }
    if (!IncomingCallControl.foreground(this)) return
    pendingConsent = null; consentUntil = 0L
    action()
  }

  private fun setNumberFromIntent(intent: Intent) {
    // ACTION_DIAL is prefill only. No other intent extras are consumed.
    val data = intent.data
    val value = if (intent.action == Intent.ACTION_DIAL && data?.scheme == "tel") data.schemeSpecificPart else null
    number.setText(value?.let(DialerPolicy::number) ?: "")
  }

  private fun confirmationVisible(dialog: DialogInterface): Boolean =
    !isFinishing && !isDestroyed && (dialog as? AlertDialog)?.window?.decorView?.hasWindowFocus() == true &&
      getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false

  private fun noCallInProgress(): Boolean =
    runCatching { getSystemService(TelecomManager::class.java)?.isInCall == false }.getOrDefault(false)

  private fun requestRole() {
    if (!DIALER_UI_READY || !IncomingCallControl.foreground(this) || Build.VERSION.SDK_INT < 29) return
    if (IncomingCallControl.roleHeld(this)) { message("Buddy is already selected."); return }
    if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.READ_PHONE_STATE), 2854)
      message("Allow phone state to check that no call is in progress; then tap again."); return
    }
    if (!noCallInProgress()) { message("End current calls using your original Phone app first."); return }
    if (!BuddyCallNotifications.ready(this)) { message("Allow notifications, high-priority incoming alerts and full-screen access before choosing Buddy."); return }
    val roles = getSystemService(RoleManager::class.java) ?: return
    if (!roles.isRoleAvailable(RoleManager.ROLE_DIALER)) { message("Phone role not available."); return }
    AlertDialog.Builder(this).setTitle("Replace default Phone app on this test device?")
      .setMessage("This is an unvalidated developer preview. It may not support all carriers, video, conferences or emergency behavior. Keep your daily phone on its original dialer. Restore the original app after testing.")
      .setNegativeButton("Cancel", null)
      .setPositiveButton("Continue to Android settings") { dialog, _ ->
        if (confirmationVisible(dialog)) afterDialogConsent {
          if (BuddyCallNotifications.ready(this) && noCallInProgress() && roles.isRoleAvailable(RoleManager.ROLE_DIALER))
            runCatching { startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_DIALER), 2852) }
              .onFailure { message("Could not open phone role settings.") }
          else message("Phone settings or call state changed. Try again.")
        }
      }.show()
  }

  private fun authorizeIncomingVoice(minutes: Int) {
    if (!IncomingCallControl.foreground(this) || !IncomingCallControl.roleHeld(this) ||
      Build.VERSION.SDK_INT < 31 || !BuddyCallNotifications.ready(this)) {
      message("Select Buddy on a test device and enable phone alerts first."); return
    }
    val needed = listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.READ_PHONE_STATE)
      .filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
    if (needed.isNotEmpty()) {
      requestPermissions(needed.toTypedArray(), 2860)
      message("Grant microphone and phone-state access, then tap again."); return
    }
    AlertDialog.Builder(this).setTitle("Enable incoming voice commands for $minutes minutes?")
      .setMessage("While Buddy's incoming call screen is visible, it may listen once for up to 12 seconds, even when locked. Anyone nearby can say Hey Buddy, answer call or Hey Buddy, reject call. No speaker authentication, recording or online recognition. Use touch if it fails. Consent stays in this native process only, expires automatically, and can be disabled anytime. Test only on a spare device.")
      .setNegativeButton("Cancel", null)
      .setPositiveButton("Enable") { dialog, _ ->
        if (confirmationVisible(dialog)) {
          afterDialogConsent {
            if (IncomingCallControl.setAutomaticVoice(this, true, minutes)) message("Incoming voice enabled for $minutes minutes.")
            else message("Incoming voice unavailable. Try again while unlocked.")
            updateReadiness()
          }
        }
      }.show()
  }

  private fun confirmCall() {
    if (placing || confirmation?.isShowing == true || !IncomingCallControl.foreground(this)) return
    val destination = DialerPolicy.number(number.text.toString()) ?: run { message("Enter a valid number."); return }
    if (!IncomingCallControl.roleHeld(this)) { message("Select a default Phone app before placing calls."); return }
    if (!BuddyCallNotifications.ready(this)) { message("Notifications are unavailable. Restore the original Phone app."); return }
    if (!noCallInProgress()) { message("A call is in progress or phone state is unavailable."); return }
    if (checkSelfPermission(Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.CALL_PHONE), 2853)
      message("Grant Phone permission, then tap again."); return
    }
    confirmation = AlertDialog.Builder(this).setTitle("Place this call?")
      .setMessage(destination).setNegativeButton("Cancel", null)
      .setPositiveButton("Call") { dialog, _ ->
        if (placing || confirmation !== dialog || !confirmationVisible(dialog)) return@setPositiveButton
        confirmation = null
        afterDialogConsent {
          if (!placing && DialerPolicy.number(number.text.toString()) == destination && IncomingCallControl.roleHeld(this) &&
            BuddyCallNotifications.ready(this) && noCallInProgress() && checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED) {
            placing = true
            // Android Telecom routes emergency calls to the preinstalled phone app.
            runCatching { requireNotNull(getSystemService(TelecomManager::class.java)).placeCall(Uri.fromParts("tel", destination, null), Bundle()) }
              .onFailure { message("Call request failed or outcome unknown. Check phone status; do not retry automatically.") }
          } else message("Call authorization or number changed. No call requested.")
        }
      }.show()
  }

  private fun phoneBody(): LinearLayout {
    val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 24, 24, 24) }
    setContentView(ScrollView(this).apply { addView(column, ViewGroup.LayoutParams(-1, -2)) })
    return column
  }
  private fun label(text: String) { body.addView(TextView(this).apply { this.text = text; textSize = 18f; setPadding(0, 14, 0, 14) }) }
  private fun button(title: String, action: () -> Unit) { body.addView(Button(this).apply { text = title; setOnClickListener { action() } }) }
  private fun message(text: String) { Toast.makeText(this, text, Toast.LENGTH_LONG).show() }
}
