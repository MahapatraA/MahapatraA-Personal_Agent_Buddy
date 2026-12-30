package com.mahapatraa.buddy.assistant

import java.util.Locale
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Local exact occurrence snapshot; changing the occurrence invalidates the preview. */
internal data class RecurringAlarmSnapshot(val id: String, val series: String, val label: String,
  val start: Long, val at: Long, val nextAt: Long?, val ringing: Boolean, val rule: RecurringAlarmRule)
internal data class PrivateAlarmProposal(val old: RecurringAlarmSnapshot, val rule: RecurringAlarmRule?,
  val first: Long?, val until: Long) {
  val cancel get() = rule == null
  fun message(owner: String, wake: String, session: String, nonce: String): ByteArray {
    val fields = listOf("buddy-private-alarm-edit-v1", owner, wake, session, nonce, until.toString(),
      old.id, old.series, old.label, old.start.toString(), old.at.toString(), old.nextAt.toString(), old.ringing.toString(),
      old.rule.zone, old.rule.time, old.rule.days.joinToString(","), rule?.zone.orEmpty(), rule?.time.orEmpty(),
      rule?.days?.joinToString(",").orEmpty(), first?.toString().orEmpty())
    return fields.joinToString("") { it.toByteArray(Charsets.UTF_8).size.toString()+":"+it }.toByteArray(Charsets.UTF_8)
  }
}
internal object PrivateAlarmEditPolicy {
  const val SCOPE = "alarm_edit"
  private val names = listOf("monday","tuesday","wednesday","thursday","friday","saturday","sunday")
  private val ordinals = listOf("first","second","third","fourth","fifth","sixth","seventh","eighth","ninth","tenth")
  private val numbers = listOf("zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve")
  private val edit = Regex("^(?:change|move|reschedule|update) (?:my |the )?(.+?) to (.+)$")
  private val cancel = Regex("^(?:cancel|delete|remove) (?:my |the )?(.+)$")
  private val alarm = Regex("\\b(?:alarm|reminder)s?\\b")
  fun clean(value: String) = value.trim().lowercase(Locale.ROOT)
    .replace(Regex("^(?:hey[ ,]+)?buddy[,: ]+"), "")
    .replace(Regex("^(?:(?:can|could|would|will) you |please )+"), "")
    .replace(Regex("[.!?]+$"), "").replace(Regex("\\s+"), " ").trim()
  fun safe(raw: String) = raw.length in 1..350 && raw.none { Character.isISOControl(it) || Character.getType(it) == Character.FORMAT.toInt() }
  fun listing(raw: String): Boolean = safe(raw) && Regex("^(?:(?:list|show|read|check)(?: me)?|what are) (?:my |the )?(?:recurring|repeating|daily) (?:alarms|reminders)$").matches(clean(raw))
  fun explicit(raw: String): Boolean {
    if (!safe(raw)) return false
    val q = clean(raw)
    val match = edit.matchEntire(q)?.groupValues?.get(1) ?: cancel.matchEntire(q)?.groupValues?.get(1)
    return listing(raw) || (match != null && alarm.containsMatchIn(match))
  }
  fun confirmationUtterance(raw: String) = safe(raw) && clean(raw) in setOf("confirm alarm change","confirm alarm cancellation")
  fun confirmed(raw: String, proposal: PrivateAlarmProposal): Boolean = safe(raw) && clean(raw) ==
    (if (proposal.cancel) "confirm alarm cancellation" else "confirm alarm change")
  data class Clock(val time: String?, val ambiguous: String? = null)
  data class Mutation(val cancel: Boolean, val reference: String, val clock: Clock? = null, val days: List<Int>? = null)
  private fun number(value: String): Int? = value.toIntOrNull() ?: numbers.indexOf(value).takeIf { it >= 0 }
  fun clock(raw: String): Clock? {
    val q = raw.trim().replace(Regex("\\b([ap])\\.?\\s*m\\.?$"), "$1m")
    val meridiem = Regex("(am|pm)$").find(q)?.value.orEmpty()
    val input=q.removeSuffix(meridiem).trim()
    val m = Regex("^(\\d{1,2}|[a-z]+)(?:(?::| )([0-9]{1,2}|[a-z]+(?: [a-z]+)?))?$").matchEntire(input) ?: return null
    var h = number(m.groupValues[1]) ?: return null
    val rawMinute = m.groupValues[2]
    val min = if (rawMinute.isBlank()) 0 else number(rawMinute) ?: when(rawMinute) {
      "fifteen" -> 15; "thirty" -> 30; "forty five" -> 45; else -> return null
    }
    if (min !in 0..59 || h !in 0..23 || (meridiem.isNotBlank() && h !in 1..12)) return null
    if (meridiem.isBlank() && !input.contains(':') && h in 1..12)
      return Clock(null, h.toString()+":"+min.toString().padStart(2,'0'))
    if (meridiem.isNotBlank()) h = h % 12 + if (meridiem == "pm") 12 else 0
    return Clock(h.toString().padStart(2,'0') + ":" + min.toString().padStart(2,'0'))
  }
  private fun weekdays(value: String): List<Int>? = when(value) {
    "daily", "every day" -> (1..7).toList()
    "weekdays", "every weekdays", "every weekday" -> (1..5).toList()
    "weekends", "every weekends", "every weekend" -> listOf(6,7)
    else -> if (!value.startsWith("every ")) null else value.removePrefix("every ")
      .split(Regex("\\s*,\\s*|\\s+and\\s+")).map { names.indexOf(it.removeSuffix("s")) + 1 }
      .takeIf { it.isNotEmpty() && it.all { day -> day in 1..7 } }?.distinct()?.sorted()
  }
  fun parse(raw: String, contextual: Boolean): Mutation? {
    if (!safe(raw)) return null
    val q = clean(raw); val stop = cancel.matchEntire(q); val change = edit.matchEntire(q)
    val ref = stop?.groupValues?.get(1) ?: change?.groupValues?.get(1) ?: return null
    if (!alarm.containsMatchIn(ref) && !(contextual && ref in setOf("it","that one","that"))) return null
    if (ref.length > 110 || Regex("\\b(?:all|and then|every alarm|every reminder)\\b").containsMatchIn(ref)) return null
    val reference = ref.replace(Regex("\\s+(?:alarm|reminder)$"), "").trim()
    if (stop != null) return Mutation(true, reference)
    val target = requireNotNull(change).groupValues[2].removePrefix("at ")
    val parts = target.split(" at ", limit=2)
    val days = weekdays(parts[0])
    val time = if (days != null) parts.getOrNull(1)?.let { clock(it) ?: return null } else clock(target) ?: return null
    return Mutation(false, reference, time, days)
  }
  fun ordinal(raw: String): Int? {
    val q = clean(raw).removePrefix("the ").replace(Regex(" (?:alarm|reminder)$"),"")
    return (q.toIntOrNull() ?: (ordinals.indexOf(q)+1)).takeIf { it in 1..10 }
  }
  fun resolve(rows: List<RecurringAlarmSnapshot>, ref: String, choices: List<RecurringAlarmSnapshot>, selected: RecurringAlarmSnapshot?): List<RecurringAlarmSnapshot> {
    if (ref in setOf("it", "that", "that one", "that alarm")) return listOfNotNull(selected?.takeIf { it in rows })
    ordinal(ref)?.let { return listOfNotNull(choices.getOrNull(it-1)?.takeIf { row -> row in rows }) }
    if (ref in setOf("alarm","reminder","recurring","repeating","")) return rows
    rows.filter { clean(it.label)==ref }.takeIf { it.isNotEmpty() }?.let { return it }
    if (ref in setOf("daily","everyday")) return rows.filter { it.rule.days.size==7 }
    if (ref in setOf("morning","afternoon","evening")) return rows.filter {
      val hour=it.rule.time.substringBefore(':').toInt()
      when(ref) { "morning" -> hour in 4..11; "afternoon" -> hour in 12..17; else -> hour in 18..23 }
    }
    return emptyList()
  }
  fun describe(row: RecurringAlarmSnapshot, rule: RecurringAlarmRule = row.rule): String =
    row.label + ", " + (if (rule.days.size==7) "daily" else rule.days.joinToString(", ") { names[it-1] }) + " at " + rule.time + " in " + rule.zone
  fun nextText(at: Long, zone: String): String = DateTimeFormatter.ofPattern("EEEE MMMM d, HH:mm", Locale.ENGLISH)
    .format(Instant.ofEpochMilli(at).atZone(ZoneId.of(zone)))
  fun eligible(now: Long, until: Long, ownerMatches: Boolean, wakeMatches: Boolean, editScope: Boolean, live: Boolean) =
    now < until && ownerMatches && wakeMatches && editScope && live
}

/** Dialogue state never leaves the native session. Confirmation consumes a
 * single exact preview immediately, before requesting fresh OS authentication. */
internal class PrivateAlarmDialogue {
  sealed interface Turn {
    data class Reply(val text: String): Turn
    data class Authenticate(val proposal: PrivateAlarmProposal): Turn
  }
  private var draft: PrivateAlarmEditPolicy.Mutation? = null
  private var choices = emptyList<RecurringAlarmSnapshot>()
  private var selected: RecurringAlarmSnapshot? = null
  private var pending: PrivateAlarmProposal? = null
  var engaged = false; private set
  fun clear() { draft=null; choices=emptyList(); selected=null; pending=null; engaged=false }
  fun applied(row: RecurringAlarmSnapshot?) { clear(); selected=row; engaged=row!=null }
  fun turn(raw: String, rows: List<RecurringAlarmSnapshot>, wall: Long, elapsed: Long, leaseUntil: Long): Turn {
    fun reply(text: String) = Turn.Reply(text)
    fun offer(list: List<RecurringAlarmSnapshot>): Turn {
      choices=list.take(3)
      if (choices.sumOf { PrivateAlarmEditPolicy.describe(it).length } > 560) { choices=emptyList(); draft=null; return reply("Too many details to read safely. Specify an exact alarm title.") }
      return reply(if (choices.isEmpty()) "No matching repeating device alarm. Nothing changed." else
        choices.mapIndexed { index,row -> (index+1).toString()+". "+PrivateAlarmEditPolicy.describe(row) }.joinToString(". ") +
        if (list.size>3) ". More alarms exist. Specify an exact title." else ". Choose a number or specify an exact title.")
    }
    if (!PrivateAlarmEditPolicy.safe(raw)) { clear(); return reply("Invalid alarm request. Nothing changed.") }
    if (elapsed>=leaseUntil) { clear(); return reply("Private authorization expired. Nothing changed.") }
    val q=PrivateAlarmEditPolicy.clean(raw); val old=pending; pending=null
    if (old!=null && PrivateAlarmEditPolicy.confirmed(raw,old)) {
      draft=null; choices=emptyList()
      return if (elapsed<old.until && old.old in rows) Turn.Authenticate(old)
      else { clear(); reply("That alarm or confirmation changed or expired. Nothing changed.") }
    }
    if (old!=null) draft=null
    if (q in setOf("discard alarm request","discard change","no","never mind","cancel confirmation")) {
      clear(); return reply("Alarm request discarded. Nothing changed.")
    }
    engaged=true
    if (PrivateAlarmEditPolicy.listing(raw)) {draft=null; selected=null; return offer(rows)}
    val before=draft
    if (before==null && (PrivateAlarmEditPolicy.ordinal(q)!=null || Regex("^(?:choose|select) .{1,100}$").matches(q))) {
      val ref=if(PrivateAlarmEditPolicy.ordinal(q)!=null) q else q.substringAfter(' ').removePrefix("the ").replace(Regex(" (?:alarm|reminder)$"),"")
      val found=PrivateAlarmEditPolicy.resolve(rows,ref,choices,selected)
      selected=found.singleOrNull()
      return selected?.let { reply("Selected "+PrivateAlarmEditPolicy.describe(it)+". Say what to change, or cancel it.") } ?: offer(if(found.isEmpty())rows else found)
    }
    val ambiguous=before?.clock?.ambiguous
    val mutate=when {
      before!=null && q in setOf("am","pm") && ambiguous!=null -> before.copy(clock=PrivateAlarmEditPolicy.clock(ambiguous+" "+q))
      before!=null && PrivateAlarmEditPolicy.ordinal(q)!=null -> before.copy(reference=q)
      before!=null && Regex("^(?:choose|select) .{1,100}$").matches(q) -> before.copy(reference=q.substringAfter(' ').removePrefix("the ").replace(Regex(" (?:alarm|reminder)$"),""))
      else -> PrivateAlarmEditPolicy.parse(raw,selected!=null || choices.isNotEmpty())
    }
    if (mutate==null) {
      draft=null
      return reply(if (old!=null) "Confirmation discarded. Ask for the exact change again." else "Specify one repeating alarm and the new time or weekdays, or say discard alarm request.")
    }
    draft=mutate
    val matches=PrivateAlarmEditPolicy.resolve(rows,mutate.reference,choices,selected)
    if (matches.size!=1) {selected=null; return offer(if(matches.isEmpty()) rows else matches)}
    val target=matches.single()
    selected=target; choices=listOf(target); draft=mutate.copy(reference="it")
    if (mutate.clock?.ambiguous!=null) return reply("Do you mean "+mutate.clock.ambiguous+" AM or PM?")
    val rule=if (mutate.cancel) null else RecurringAlarmRule(target.rule.zone,mutate.clock?.time?:target.rule.time,mutate.days?:target.rule.days)
    val first=rule?.let { nextRecurringAlarm(it,wall+5000) }
    if (rule==target.rule) { draft=null; return reply("That recurring alarm already has this rule. Nothing changed.") }
    if (rule!=null && rows.any { it.id!=target.id && it.label.equals(target.label,true) && it.rule==rule }) {
      draft=null; return reply("An equivalent recurring alarm already exists. Nothing changed.")
    }
    val proposal=PrivateAlarmProposal(target,rule,first,minOf(leaseUntil,elapsed+60_000L))
    val preview=if(proposal.cancel) "Cancel the entire series, "+PrivateAlarmEditPolicy.describe(target)+"? Say confirm alarm cancellation, then authenticate with Android."
      else "Change "+PrivateAlarmEditPolicy.describe(target)+" to "+PrivateAlarmEditPolicy.describe(target,requireNotNull(rule))+"? Next occurrence "+PrivateAlarmEditPolicy.nextText(requireNotNull(first),rule.zone)+". Say confirm alarm change, then authenticate with Android."
    if (preview.length>700) { clear(); return reply("This alarm is too detailed for a complete spoken preview. Unlock Buddy to review it. Nothing changed.") }
    pending=proposal; draft=null
    return reply(preview)
  }
}
