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
export function briefingNarration(item: Briefing, topic: BriefingVoiceTopic = 'all') {
  const sections: string[] = [];
  if (topic === 'all') sections.push('Here is your briefing.');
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
  return sections.join(' ').slice(0,3900);
}
