package com.mahapatraa.buddy.assistant

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URL
import java.security.KeyStore
import java.time.Instant
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection

internal data class WatchedCalendarAlarm(val id:String,val eventId:String,val connection:String,val start:Long,val at:Long)
internal data class CalendarWatchGrant(val owner:String,val origin:String,val connection:String,val token:String,val expiry:Long,val ids:Set<String>)

internal object CalendarAlarmWatch {
  private const val JOB = 3829
  private const val KEY = "buddy_calendar_alarm_watch_v1"
  private const val PERIOD = 30L * 60_000
  private fun prefs(c:Context) = c.getSharedPreferences("buddy_calendar_alarm_watch",Context.MODE_PRIVATE)
  private fun scheduler(c:Context) = requireNotNull(c.getSystemService(JobScheduler::class.java))
  private fun store()=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
  private fun key():SecretKey {
    return (store().getKey(KEY,null) as? SecretKey) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(KEY,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
      generateKey()
    }
  }
  private fun encrypt(s:String):String {
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE,key())
    return Base64.encodeToString(cipher.iv+cipher.doFinal(s.toByteArray(Charsets.UTF_8)),Base64.NO_WRAP)
  }
  private fun decrypt(s:String):String {
    val data=Base64.decode(s,Base64.NO_WRAP)
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,data.copyOfRange(0,12)))
    return String(cipher.doFinal(data.copyOfRange(12,data.size)),Charsets.UTF_8)
  }
  fun consent(c:Context,owner:String)=prefs(c).getString("owner",null)==owner
  fun status(c:Context,owner:String):Map<String,Any> {
    val enabled=consent(c,owner)
    val grant=if(enabled) read(c) else null
    return mapOf("enabled" to enabled,"expiresAt" to (grant?.expiry?:0L),
      "lastCheckedAt" to (if(enabled) prefs(c).getLong("checked",0) else 0L),
      "scheduled" to (grant!=null && scheduler(c).getPendingJob(JOB)!=null),
      "connection" to (grant?.connection?:""),"ids" to (grant?.ids?.sorted()?:emptyList<String>()))
  }
  fun setConsent(c:Context,owner:String,enabled:Boolean) {
    clear(c)
    if(enabled) check(prefs(c).edit().putString("owner",owner).commit())
  }
  fun clear(c:Context) {
    check(prefs(c).edit().clear().commit())
    runCatching{scheduler(c).cancel(JOB)}
    runCatching{store().deleteEntry(KEY)}
  }
  fun clearGrant(c:Context) {
    check(prefs(c).edit().remove("grant").commit())
    runCatching{scheduler(c).cancel(JOB)}
  }
  fun configure(c:Context,owner:String,origin:String,connection:String,ids:List<String>,token:String,expiry:Long) {
    check(consent(c,owner) && ids.isNotEmpty() && ids.size<=32 && ids.distinct().size==ids.size)
    val uri=URI(origin)
    require(uri.scheme=="https" && !uri.host.isNullOrBlank() && uri.rawUserInfo==null && uri.rawPath.orEmpty().isEmpty() &&
      uri.rawQuery==null && uri.rawFragment==null && token.matches(Regex("[A-Za-z0-9_.-]{1,8192}")))
    require(expiry>System.currentTimeMillis() && expiry-System.currentTimeMillis()<=7L*86400000+60000)
    val active=EventAlarm.watchSnapshot(c,owner).filter{it.connection==connection}.map{it.eventId}.toSet()
    check(ids.toSet()==active)
    val encoded=encrypt(JSONObject().put("owner",owner).put("origin",origin).put("connection",connection)
      .put("ids",JSONArray(ids)).put("token",token).put("expiry",expiry).toString())
    check(prefs(c).edit().putString("grant",encoded).commit())
    val info=JobInfo.Builder(JOB,ComponentName(c,BuddyCalendarAlarmWatchJob::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(PERIOD).setPersisted(true).build()
    // Replacing an existing job interrupts in-flight work; stale results are fenced by ciphertext.
    check(scheduler(c).schedule(info)==JobScheduler.RESULT_SUCCESS)
  }
  fun read(c:Context):CalendarWatchGrant? = runCatching {
    val blob=prefs(c).getString("grant",null)?:return null
    val obj=JSONObject(decrypt(blob))
    val owner=obj.getString("owner"); val expiry=obj.getLong("expiry")
    if(!consent(c,owner) || expiry<=System.currentTimeMillis()) return null
    val ids=obj.getJSONArray("ids").let{a->(0 until a.length()).map{a.getString(it)}.toSet()}
    CalendarWatchGrant(owner,obj.getString("origin"),obj.getString("connection"),obj.getString("token"),expiry,ids)
  }.getOrNull()
  fun fingerprint(c:Context)=prefs(c).getString("grant",null)
  fun checked(c:Context){prefs(c).edit().putLong("checked",System.currentTimeMillis()).apply()}
}

/** No React session or general API credential is restored in the background.
 * Android calls this permission-protected, system-bound job after first unlock. */
class BuddyCalendarAlarmWatchJob:JobService() {
  private val main=Handler(Looper.getMainLooper())
  private var generation=0
  override fun onStartJob(params:JobParameters):Boolean {
    val grant=CalendarAlarmWatch.read(this) ?: run { CalendarAlarmWatch.clearGrant(this);return false }
    val fingerprint=CalendarAlarmWatch.fingerprint(this) ?: return false
    val revision=EventAlarm.watchRevision()
    val items=EventAlarm.watchSnapshot(this,grant.owner).filter{matchingWatchScope(grant.connection,it.connection,it.eventId,grant.ids)}
    if(items.isEmpty()){CalendarAlarmWatch.clearGrant(this);return false}
    val request=++generation
    Thread({
      var response:JSONObject?=null
      var revoked=false
      runCatching {
        val conn=URL(grant.origin+"/api/integrations/calendar/events/alarm-watch/check").openConnection() as HttpsURLConnection
        try {
          conn.instanceFollowRedirects=false;conn.connectTimeout=10000;conn.readTimeout=20000
          conn.requestMethod="POST";conn.doOutput=true;conn.setRequestProperty("Content-Type","application/json")
          conn.setRequestProperty("Authorization","Bearer "+grant.token)
          conn.outputStream.use{it.write(JSONObject().put("connectionId",grant.connection)
            .put("eventIds",JSONArray(items.map{it.eventId}.distinct())).toString().toByteArray(Charsets.UTF_8))}
          if(conn.responseCode==401 || conn.responseCode==403) revoked=true
          else if(conn.responseCode==200){
            val bytes=conn.inputStream.use{ input->
              val out=java.io.ByteArrayOutputStream();val buffer=ByteArray(4096)
              while(true){val n=input.read(buffer);if(n<0)break;check(out.size()+n<=131072);out.write(buffer,0,n)}
              out.toByteArray()
            }
            response=JSONObject(String(bytes,Charsets.UTF_8))
          }
        } finally {conn.disconnect()}
      }
      main.post {
        if(request!=generation) return@post
        if(CalendarAlarmWatch.fingerprint(this)==fingerprint && CalendarAlarmWatch.read(this)==grant){
          if(revoked) CalendarAlarmWatch.clearGrant(this)
          else response?.let{result->
            if(result.optString("connectionId")==grant.connection && EventAlarm.watchRevision()==revision){
              val status=result.optString("status")
              val array=result.optJSONArray("items")
              if(status=="connection_changed" || (status=="available" && array!=null && array.length()<=32)){
                runCatching {
                  for(item in items){
                    if(status=="connection_changed") EventAlarm.applyWatched(this,grant.owner,item,"connection_changed",null)
                    else {
                      val rows=requireNotNull(array)
                      val matches=(0 until rows.length()).mapNotNull{rows.optJSONObject(it)}.filter{it.optString("id")==item.eventId}
                      if(matches.size!=1)continue
                      val match=matches[0];val state=match.optString("state")
                      val start=if(state=="timed")runCatching{Instant.parse(match.getString("start")).toEpochMilli()}.getOrNull() else null
                      if(state=="timed" && start==null)continue
                      EventAlarm.applyWatched(this,grant.owner,item,state,start)
                    }
                  }
                  CalendarAlarmWatch.checked(this)
                }
                if(status=="connection_changed" || EventAlarm.watchSnapshot(this,grant.owner).none{matchingWatchScope(grant.connection,it.connection,it.eventId,grant.ids)})
                  CalendarAlarmWatch.clearGrant(this)
              }
            }
            Unit
          }
        }
        jobFinished(params,false)
      }
    },"BuddyCalendarAlarmWatch").start()
    return true
  }
  override fun onStopJob(params:JobParameters):Boolean {generation++;return true}
}
