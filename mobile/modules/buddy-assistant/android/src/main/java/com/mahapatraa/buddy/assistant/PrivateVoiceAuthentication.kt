package com.mahapatraa.buddy.assistant

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyFactory
import java.security.spec.X509EncodedKeySpec
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.UUID

private const val AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
private fun encoded(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

/** Auth-per-use, non-exportable signing key. A public bearer is not proof of authentication. */
internal class PrivateVoiceKey(val owner: String, val id: String, val scopes: Set<String>, val publicKey: String) {
  fun signature(): Signature = Signature.getInstance("SHA256withECDSA").apply {
    initSign(store().getKey(id, null) as PrivateKey)
  }
  fun verify(message: ByteArray, proof: String): Boolean = runCatching {
    check(Regex("^[A-Za-z0-9_-]{8,144}$").matches(proof))
    val publicKeyObject = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(java.util.Base64.getUrlDecoder().decode(publicKey)))
    Signature.getInstance("SHA256withECDSA").run {
      initVerify(publicKeyObject); update(message); verify(java.util.Base64.getUrlDecoder().decode(proof))
    }
  }.getOrDefault(false)
  fun destroy() { runCatching { store().deleteEntry(id) } }
}
internal object PrivateVoiceKeys {
  private var prepared: PrivateVoiceKey? = null
  private val handler = Handler(Looper.getMainLooper())
  fun supported(c: Context): Boolean = Build.VERSION.SDK_INT >= 31 &&
    c.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true &&
    c.getSystemService(BiometricManager::class.java)?.canAuthenticate(AUTHENTICATORS) == BiometricManager.BIOMETRIC_SUCCESS
  fun prepare(activity: Activity, owner: String, scopes: List<String>): Map<String, String>? {
    clear()
    if (HandsFreeWake.session != null || !unlocked(activity) || !activity.hasWindowFocus() || !supported(activity) ||
      owner.isBlank() || !PrivateVoicePolicy.validScopes(scopes)) return null
    // Prior process deaths may leave unused, non-exportable aliases; the
    // ordinary foreground arming flow has already stopped any previous session.
    runCatching { val keys = store(); keys.aliases().toList().filter { it.startsWith("buddy-private-voice-") }.forEach { keys.deleteEntry(it) } }
    val id = "buddy-private-voice-" + UUID.randomUUID()
    return try {
      val pair = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
        initialize(KeyGenParameterSpec.Builder(id, KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
          .setUserAuthenticationRequired(true)
          .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
          .build())
      }.generateKeyPair()
      val key = PrivateVoiceKey(owner, id, scopes.toSet(), encoded(pair.public.encoded))
      prepared = key
      handler.postDelayed({ if (prepared === key) clear() }, 60_000L)
      mapOf("id" to id, "publicKey" to key.publicKey)
    } catch (_: Exception) { runCatching { store().deleteEntry(id) }; null }
  }
  fun take(owner: String, id: String): PrivateVoiceKey? {
    val key = prepared?.takeIf { it.owner == owner && it.id == id } ?: return null
    prepared = null
    return key
  }
  fun discard(owner: String, id: String) { if (prepared?.let { it.owner == owner && it.id == id } == true) clear() }
  fun clear() { prepared?.destroy(); prepared = null }
}

/** Only an opaque invitation is published. Authenticator UI is entirely Android-owned.
 * All callbacks and invitations are main-thread, single-use and expire independently. */
internal object PrivateVoiceAuthentication {
  private const val ID = 4194
  private val main = Handler(Looper.getMainLooper())
  private data class Request(val token: String, val signature: Signature, val message: ByteArray,
    val until: Long, val result: (String?) -> Unit, val action: Boolean, var signal: CancellationSignal? = null)
  private var pending: Request? = null
  fun valid(token: String?) = pending?.let { it.token == token && SystemClock.elapsedRealtime() < it.until } == true
  fun offer(c: Context, key: PrivateVoiceKey, parent: String, nonce: String, until: Long, result: (String?) -> Unit): String? =
    offerRequest(c,key,"buddy-private-voice-v1|$parent|$nonce".toByteArray(Charsets.UTF_8),until,false,result)
  fun offerAlarm(c: Context, key: PrivateVoiceKey, approval: PrivateAlarmApproval, result: (String?) -> Unit): String? {
    if (PrivateAlarmEditPolicy.SCOPE !in key.scopes || key.owner != approval.owner) return null
    return offerRequest(c,key,approval.message(),approval.proposal.until,true,result)
  }
  private fun offerRequest(c: Context, key: PrivateVoiceKey, message: ByteArray, until: Long, action: Boolean, result: (String?) -> Unit): String? {
    if (pending != null || !PrivateVoiceKeys.supported(c) || !HandsFreeWake.notifications(c) || until <= SystemClock.elapsedRealtime()) return null
    val token = UUID.randomUUID().toString()
    return try {
      val req = Request(token, key.signature(), message, until, result, action)
      pending = req
      val intent = Intent(c, BuddyPrivateVoiceEntryActivity::class.java).putExtra(PrivateVoiceEntry.TOKEN, token)
      val open = PendingIntent.getActivity(c, ID, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)
      HandsFreeWake.channels(c).notify(ID, Notification.Builder(c, HandsFreeWake.DETECTED_CHANNEL)
        .setSmallIcon(android.R.drawable.ic_lock_lock).setContentTitle("Buddy")
        .setContentText(if (action) "Authenticate to confirm the requested alarm change." else "Authenticate to continue a private conversation.")
        .setVisibility(Notification.VISIBILITY_PUBLIC).setContentIntent(open).setAutoCancel(true)
        .setTimeoutAfter(until - SystemClock.elapsedRealtime()).build())
      main.postDelayed({ complete(c, token, null) }, maxOf(0L, until - SystemClock.elapsedRealtime()))
      token
    } catch (_: Exception) { pending = null; null }
  }
  fun launch(activity: Activity, token: String?) {
    val req = pending?.takeIf { valid(token) && it.signal == null } ?: run { activity.finish(); return }
    val signal = CancellationSignal()
    req.signal = signal
    try {
      BiometricPrompt.Builder(activity)
        .setTitle(if (req.action) "Confirm Buddy recurring alarm action" else "Authenticate for private Buddy voice")
        .setSubtitle(if (req.action) "Approve only the exact change or cancellation you just heard." else "Answers may be spoken aloud for up to two minutes.")
        .setAllowedAuthenticators(AUTHENTICATORS).build()
        .authenticate(BiometricPrompt.CryptoObject(req.signature), signal, activity.mainExecutor,
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              val proof = if (valid(token) && result.cryptoObject?.signature === req.signature) runCatching {
                req.signature.update(req.message); encoded(req.signature.sign())
              }.getOrNull() else null
              complete(activity, token, proof)
              activity.finish()
            }
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
              complete(activity, token, null); activity.finish()
            }
          })
    } catch (_: Exception) { complete(activity, token, null); activity.finish() }
  }
  fun complete(c: Context, token: String?, proof: String?) {
    val req = pending?.takeIf { it.token == token } ?: return
    pending = null
    req.signal?.cancel()
    c.getSystemService(NotificationManager::class.java)?.cancel(ID)
    req.result(if (SystemClock.elapsedRealtime() < req.until) proof else null)
  }
  fun cancel(c: Context, token: String?) = complete(c, token, null)
}


/** In-memory single-use authority for the exact confirmed local proposal. It has
 * no React bridge, persistence, API action or public-voice construction path. */
internal class PrivateAlarmApproval(val owner: String, private val wake: String, private val session: String,
  val proposal: PrivateAlarmProposal, private val nonce: String = UUID.randomUUID().toString()) {
  private var consumed = false
  fun message() = proposal.message(owner,wake,session,nonce)
  fun consume(key: PrivateVoiceKey, currentOwner: String, currentWake: String, currentSession: String, now: Long, proof: String): Boolean {
    if (consumed) return false
    consumed=true
    return PrivateAlarmEditPolicy.eligible(now,proposal.until,key.owner==owner && currentOwner==owner,
      currentWake==wake,PrivateAlarmEditPolicy.SCOPE in key.scopes,currentSession==session) &&
      key.verify(message(),proof)
  }
}
