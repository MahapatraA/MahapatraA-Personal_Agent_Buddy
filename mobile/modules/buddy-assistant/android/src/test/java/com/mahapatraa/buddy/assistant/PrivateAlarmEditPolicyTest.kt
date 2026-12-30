package com.mahapatraa.buddy.assistant

import java.time.Instant
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import org.junit.Assert.*
import org.junit.Test

class PrivateAlarmEditPolicyTest {
  private val wall=Instant.parse("2026-12-30T00:00:00Z").toEpochMilli()
  private val daily=RecurringAlarmRule("Asia/Kolkata","08:00",(1..7).toList())
  private val monday=RecurringAlarmRule("Asia/Kolkata","09:00",listOf(1))
  private fun row(id:String, rule:RecurringAlarmRule)=RecurringAlarmSnapshot(id,"series-"+id,id,wall,wall+3600000,null,false,rule)
  private val a=row("Wake",daily)
  private val b=row("Training",monday)
  private fun turn(d:PrivateAlarmDialogue, q:String, rows:List<RecurringAlarmSnapshot> = listOf(a,b), now:Long=1000)=d.turn(q,rows,wall,now,120000)
  private fun text(t:PrivateAlarmDialogue.Turn)=(t as PrivateAlarmDialogue.Turn.Reply).text
  private fun proposal(t:PrivateAlarmDialogue.Turn)=(t as PrivateAlarmDialogue.Turn.Authenticate).proposal

  @Test fun clarificationAndExactSingleUsePreview() {
    val d=PrivateAlarmDialogue()
    assertTrue(text(turn(d,"Change my morning alarm to seven")).contains("2. Training"))
    assertTrue(text(turn(d,"second")).contains("AM or PM"))
    val preview=text(turn(d,"AM"))
    assertTrue(preview.contains("Training"));assertTrue(preview.contains("07:00"));assertTrue(preview.contains("Asia/Kolkata"))
    assertTrue(text(turn(d,"yes")).contains("discarded",true))
    assertTrue(turn(d,"confirm alarm change") is PrivateAlarmDialogue.Turn.Reply)
    assertTrue(text(turn(d,"Change my daily alarm to 7 AM")).contains("confirm alarm change"))
    val p=proposal(turn(d,"confirm alarm change"))
    assertEquals(a,p.old);assertEquals("07:00",p.rule?.time);assertEquals(daily.days,p.rule?.days)
    assertTrue(turn(d,"confirm alarm change") is PrivateAlarmDialogue.Turn.Reply)
  }

  @Test fun cancellationAndContextRejectStaleSelectionsAndBulkActions() {
    val d=PrivateAlarmDialogue()
    assertTrue(text(turn(d,"List my recurring alarms")).contains("2. Training"))
    assertTrue(text(turn(d,"Choose second")).contains("Training"))
    assertTrue(text(turn(d,"Cancel it")).contains("entire series"))
    assertTrue(turn(d,"confirm alarm cancellation",listOf(a,b.copy(ringing=true))) is PrivateAlarmDialogue.Turn.Reply)
    turn(d,"Cancel my Wake alarm")
    assertEquals(a,proposal(turn(d,"confirm alarm cancellation")).old)
    turn(d,"Cancel all alarms")
    assertTrue(turn(d,"confirm alarm cancellation") is PrivateAlarmDialogue.Turn.Reply)
    turn(d,"Cancel my Wake alarm")
    assertTrue(turn(d,"confirm alarm cancellation",now=62000) is PrivateAlarmDialogue.Turn.Reply)
  }

  @Test fun recurrenceEditRetainsZoneAndRejectsDuplicateOrInvalidRules() {
    val d=PrivateAlarmDialogue()
    assertTrue(text(turn(d,"Change my Wake alarm to every Monday and Wednesday at 6 PM")).contains("18:00"))
    val p=proposal(turn(d,"confirm alarm change"))
    assertEquals(listOf(1,3),p.rule?.days);assertEquals("Asia/Kolkata",p.rule?.zone)
    assertEquals(nextRecurringAlarm(requireNotNull(p.rule),wall+5000),p.first)
    assertTrue(text(turn(d,"Change my Wake alarm to 8 AM")).contains("already"))
    assertTrue(turn(d,"Change my Wake alarm to 25:00") is PrivateAlarmDialogue.Turn.Reply)
    assertTrue(turn(d,"confirm alarm change") is PrivateAlarmDialogue.Turn.Reply)
    assertTrue(PrivateAlarmEditPolicy.explicit("Could you please update my daily alarm to 7 AM?"))
  }

  @Test fun cryptographicApprovalIsBoundToOwnerSessionScopeExactActionAndExpiry() {
    val p=PrivateAlarmProposal(a,daily.copy(time="07:00"),wall+3600000,60000)
    val pair=KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val enc=Base64.getUrlEncoder().withoutPadding()
    val key=PrivateVoiceKey("owner","test",setOf("alarm_edit"),enc.encodeToString(pair.public.encoded))
    fun approval()=PrivateAlarmApproval("owner","wake","session",p,"nonce")
    fun proof(a:PrivateAlarmApproval)=enc.encodeToString(Signature.getInstance("SHA256withECDSA").run{initSign(pair.private);update(a.message());sign()})
    val ok=approval()
    assertTrue(ok.consume(key,"owner","wake","session",1000,proof(ok)))
    assertFalse(ok.consume(key,"owner","wake","session",1000,proof(ok)))
    for (wrong in listOf(listOf("other","wake","session"),listOf("owner","other","session"),listOf("owner","wake","older"))) {
      val a=approval();assertFalse(a.consume(key,wrong[0],wrong[1],wrong[2],1000,proof(a)))
    }
    val expired=approval();assertFalse(expired.consume(key,"owner","wake","session",60000,proof(expired)))
    val altered=PrivateAlarmApproval("owner","wake","session",p.copy(rule=null,first=null),"nonce")
    assertFalse(altered.consume(key,"owner","wake","session",1000,proof(approval())))
    val unscoped=PrivateVoiceKey("owner","test",setOf("alarm"),key.publicKey)
    val no=approval();assertFalse(no.consume(unscoped,"owner","wake","session",1000,proof(no)))
  }
}
