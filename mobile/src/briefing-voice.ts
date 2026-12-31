import { localSourceNarration, priorityTimeline } from './briefing-context';
import type { Briefing } from './api';

export type BriefingVoiceTopic = 'all' | 'gmail' | 'calendar' | 'jobs';
export function briefingTopic(question: string): BriefingVoiceTopic | null {
  const q = question.toLowerCase().trim().replace(/^(?:hey )?buddy[, :]+/, '').replace(/[.!?]+$/, '');
  if (/^(repeat|repeat (the |my )?briefing|read (the |my )?briefing|read it again)$/.test(q)) return 'all';
  if (/^(emails?|gmail|read (my |the )?emails?|summari[sz]e (my |the )?(recent |latest )?(emails?|gmail)|summerise (my |the )?(recent |latest )?(emails?|gmail)|tell me about (my |the )?emails?)$/.test(q)) return 'gmail';
  if (/^(calendar|events|schedule|read (my |the )?calendar|what is on my calendar|what(?: is|'s) my schedule|what(?: is|'s) on my calendar|what(?: is|'s) on my schedule|tell me about (my |the )?calendar)$/.test(q)) return 'calendar';
  if (/^(jobs|read (my |the )?jobs|tell me about (my |the )?jobs|what jobs did you find)$/.test(q)) return 'jobs';
  return null;
}
export function isBriefingStop(text: string) {
  return /^(?:(?:hey )?buddy[, :]+)?(?:stop|end|finish)(?: (?:the |my )?(?:briefing|voice briefing|conversation))?[.!?]?$/i.test(text.trim());
}
const clean = (text: string, max = 180) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0,max);
/** Only whole successfully played initial narration may acknowledge these
 * exact highlights. Written-only and redacted entries remain pending. */
export function spokenGmailIndices(item:Briefing,outcome:{cancelled:boolean;error:string;truncated?:boolean}):number[]{
  if(outcome.cancelled||outcome.error||outcome.truncated||item.sourceStatus!=='available'||!item.incrementalReview||rawBriefingNarration(item).length>3900)return [];
  return (item.gmailDigest?.highlights??[]).slice(0,5).flatMap((h,i)=>h.category==='security'?[]:[i]);
}
export function briefingNarration(item: Briefing, topic: BriefingVoiceTopic = 'all') {return rawBriefingNarration(item,topic).slice(0,3900);}
function rawBriefingNarration(item: Briefing, topic: BriefingVoiceTopic = 'all') {
  const sections: string[] = [];
  if (topic === 'all') {
    sections.push('Here is your briefing.');
    const priorities=priorityTimeline(item).filter(x=>x.rank<=1).slice(0,3);
    if(priorities.length)sections.push('Items needing attention first: '+priorities.map(x=>clean(x.title)+' ('+x.sources.join(', ')+')').join('. ')+'.');
    sections.push(localSourceNarration(item));
  }
  if (topic === 'all' || topic === 'gmail') {
    if (item.sourceStatus === 'not_requested') sections.push('Gmail was not selected.');
    else if (item.sourceStatus === 'unavailable') sections.push('Gmail was unavailable.');
    else if (item.gmailDigest) {
      sections.push('Inbox: ' + item.gmailDigest.scanned + ' messages reviewed. ' + Object.entries(item.gmailDigest.counts).filter(([, n]) => n > 0).map(([k,n]) => n + ' ' + k).join(', ') + '.');
      if (item.gmailDigest.actionCount) sections.push(item.gmailDigest.actionCount + (item.gmailDigest.actionCount === 1 ? ' message mentions a possible action.' : ' messages mention possible actions.'));
      for (const h of item.gmailDigest.highlights.slice(0,5)) {
        sections.push((h.actionCue ? 'Possible action: ' : '') + clean(h.subject) + '. ' + clean(h.excerpt,220));
        const timing = h.actions?.find(action => action.timing)?.timing;
        if (timing) sections.push('Email mentions ' + clean(timing) + '. Verify in Gmail.');
      }
      if (!item.gmailDigest.complete || item.gmailDigest.highlights.length > 5) sections.push('This is a partial spoken summary. Check the written briefing.');
    } else {
      sections.push(item.emails.length ? 'Matching email subjects: ' + item.emails.map(m => clean(m.subject || 'No subject')).join('. ') + '.' : 'No matching emails.');
      if (item.truncated) sections.push('More emails may be available.');
    }
  }
  if (topic === 'all' || topic === 'calendar') {
    if (item.calendarStatus === 'not_requested') sections.push('Calendar was not selected.');
    else if (item.calendarStatus === 'unavailable') sections.push('Calendar was unavailable.');
    else {
      sections.push(item.events.length ? 'Upcoming events: ' + item.events.slice(0,5).map(e => clean(e.title || 'Untitled event') + ', ' + (e.allDay ? 'all day, ' + e.start : new Date(e.start).toLocaleString())).join('. ') + '.' : 'No upcoming events in this window.');
      if (item.calendarTruncated || item.events.length > 5) sections.push('Check the written briefing for more events.');
    }
  }
  if (topic === 'all' || topic === 'jobs') {
    if (item.jobsStatus === 'available') {
      sections.push(item.jobs?.length ? 'Recently saved jobs: ' + item.jobs.map(j => clean(j.title) + ' at ' + clean(j.company)).join('. ') + '. These listings are not verified as still open.' : 'No newly saved jobs.');
      if (item.jobsTruncated) sections.push('More matches may be in Job discovery.');
    } else if (item.jobsStatus === 'unavailable') sections.push('Saved jobs were unavailable.');
    else if (topic === 'jobs') sections.push('Saved jobs were not selected.');
  }
  return sections.join(' ');
}

/** Read-only questions against the already accepted snapshot. Never infer that
 * an omitted highlight means no matching mail in the actual inbox. */
export function briefingEmailFollowup(item: Briefing, question: string): string | null {return briefingEmailPresentation(item,question)?.text??null;}
export function briefingEmailPresentation(item:Briefing,question:string):{text:string;indices:number[]}|null{
  const q = question.toLowerCase().trim().replace(/^(?:hey )?buddy[, :]+/, '').replace(/[.!?]+$/, '');
  const remaining = /^(?:read|tell me about|show) (?:the )?(?:remaining|other|next) (?:email|gmail) highlights$/.test(q);
  const numbered = /^(?:read|tell me about|show) (?:the )?(?:email|gmail) highlight (10|[1-9]|one|two|three|four|five|six|seven|eight|nine|ten)$/.exec(q);
  const topic = /^(?:any|are there any|do i have any|which|show me|tell me about) (?:my )?(interview|assessment|job offer|career|actionable) emails?(?: today| in (?:my|the) briefing)?$/.exec(q);
  const action = /^(?:which emails (?:need|require) (?:a reply|action|a response)|what emails need (?:a reply|action)|what emails should i reply to)$/.test(q);
  if (!remaining && !numbered && !topic && !action) return null;
  if (!item.gmailDigest || item.sourceStatus !== 'available')
    return {text:'This saved briefing has no available Gmail digest. Ask for a fresh inbox digest after unlocking or open Gmail.',indices:[]};
  const d = item.gmailDigest;
  const highlights = d.highlights;
  const words = ['one','two','three','four','five','six','seven','eight','nine','ten'];
  let selected = highlights;
  if (remaining) selected = highlights.slice(5);
  else if (numbered) {
    const index = /^\d+$/.test(numbered[1]) ? Number(numbered[1]) - 1 : words.indexOf(numbered[1]);
    selected = highlights.slice(index, index + 1);
  } else if (action) selected = highlights.filter(h => h.actionCue);
  else if (topic) {
    const kind = topic[1];
    selected = highlights.filter(h => {
      if (kind === 'career') return h.category === 'career';
      if (kind === 'actionable') return h.actionCue;
      if (kind === 'job offer') return h.category === 'career' && /\b(?:job offer|offer letter|employment offer)\b/i.test(h.subject + ' ' + h.excerpt);
      return h.category !== 'security' && (h.actions?.some(a => a.kind === kind) || new RegExp('\\b' + kind + 's?\\b', 'i').test(h.subject + ' ' + h.excerpt));
    });
  }
  const spoken = selected.slice(0, 5).map(h => {
    const timing = h.actions?.find(a => a.timing)?.timing;
    return (h.actionCue ? 'Possible action: ' : '') + clean(h.subject) + '. ' + clean(h.excerpt, 220) +
      (timing ? ' Email mentions ' + clean(timing) + '. Verify in Gmail.' : '');
  });
  const text=['From the saved briefing, ' + d.scanned + ' messages were reviewed.',
    ...(spoken.length ? spoken : ['No matching saved highlight.']),
    'These are saved highlights, not a fresh inbox search. Other messages may match. Check Gmail before acting.'].join(' ');
  return {text:text.slice(0,3900),indices:text.length<=3900?selected.slice(0,5).flatMap(h=>h.category==='security'?[]:[highlights.indexOf(h)]):[]};
}
