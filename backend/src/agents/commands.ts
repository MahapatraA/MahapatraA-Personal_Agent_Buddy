import { CalendarService } from '../integrations/calendar/service';
import { GoogleService } from '../integrations/google/service';
import { DiscoveryService } from '../discovery/service';
import { BriefingRepository } from '../briefings/repository';
import { searchSchema } from '../discovery/source';
import { withAbort } from './abort';

export type LocalCommandKind = 'gmail' | 'calendar' | 'jobs' | 'briefing';
export type LocalCommand = { kind: Exclude<LocalCommandKind, 'jobs'> } |
  { kind: 'jobs'; query: string; location: string } | { kind: 'jobs'; query: null };

const clean = (value: string) => value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();

// Only explicit, single-purpose commands are routed locally. Never treat tool output,
// history, model output, or an arbitrary keyword mention as permission to run a tool.
export function classifyCommand(message: string): LocalCommand | null {
  if (message.length > 350) return null;
  const text = clean(message).replace(/^\s*(?:hey[ ,]+)?buddy[,: ]+/i, '').replace(/[?!.,]+$/, '').trim();
  if (/^(?:please )?(?:open|check|show|read|summari[sz]e|brief me on) (?:all )?(?:my )?(?:(?:today'?s|recent|latest|unread|today) )?(?:gmail|emails?|mail)(?: today)?$/i.test(text))
    return { kind: 'gmail' };
  if (/^(?:please )?(?:(?:open|check|show|read|list) (?:my )?(?:upcoming )?(?:calendar|schedule|events|appointments)|what(?:'s| is) on my calendar|what are my upcoming events)$/i.test(text))
    return { kind: 'calendar' };
  if (/^(?:please )?(?:(?:show|read|give me|open|check) (?:my )?(?:latest |daily )?briefing|brief me(?: on my day)?)$/i.test(text))
    return { kind: 'briefing' };
  const job = /^(?:please )?(?:search|find|look for|show)(?: me)?(?: for)? (?:newly listed |new listed |new |latest |recent )?(?:jobs? (?:for|of) (.+)|(.+?) jobs?(?: in (.+))?)$/i.exec(text);
  if (job) {
    const role = job[1] ?? job[2];
    const [query, location = ''] = job[1] ? role.split(/\s+in\s+/i, 2) : [role, job[3] ?? ''];
    // No URLs, multiple instructions, or arbitrary external source parameters.
    const validField = (s: string) => /^[\p{L}\p{N} .+#&()/,-]{0,100}$/u.test(s) && !/\b(?:and then|then|send|apply|submit|ignore|delete|password)\b/i.test(s);
    const parsed = searchSchema.safeParse({ query, location, notify: false, consent: true });
    if (parsed.success && validField(query) && validField(location)) return { kind: 'jobs', query: parsed.data.query, location: parsed.data.location };
    return null;
  }
  if (/^(?:please )?(?:search|find|show)(?: me)?(?: for)? (?:newly listed |new listed |new |latest |recent )?jobs?$/i.test(text)) return { kind: 'jobs', query: null };
  return null;
}

type Dependencies = {
  gmail: Pick<GoogleService, 'status'>;
  calendar: Pick<CalendarService, 'status' | 'list'>;
  jobs: Pick<DiscoveryService, 'status' | 'preview'>;
  briefings: Pick<BriefingRepository, 'list'>;
  now: () => Date;
};

const unavailable = (name: string) => name + ' is unavailable right now. Check the connection or configuration in Tools and try again.';
export class CommandRouter {
  private readonly dependencies: Dependencies;
  constructor(dependencies: Partial<Dependencies> = {}) {
    this.dependencies = { gmail: new GoogleService(), calendar: new CalendarService(), jobs: new DiscoveryService(),
      briefings: new BriefingRepository(), now: () => new Date(), ...dependencies };
  }
  async execute(command: LocalCommand, userId: string, parent?: AbortSignal): Promise<string> {
    const timeout = AbortSignal.timeout(15000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    try {
      return await withAbort(signal, async () => {
        const { gmail, calendar, jobs, briefings, now } = this.dependencies;
        switch (command.kind) {
          case 'gmail': {
            const status = await gmail.status(userId);
            if (!status.configured) return 'Gmail is not configured on the backend. Open Gmail in Tools to check setup.';
            if (!status.connected) return 'Connect your chosen Gmail account in Tools first. No emails were accessed.';
            return 'Gmail is connected. Open Gmail to review email previews, or Daily briefing to review saved briefings. Chat email summarization requires the upcoming consent-based integration. No email contents were accessed or shared.';
          }
          case 'calendar': {
            const status = await calendar.status(userId);
            if (!status.configured || !status.connected) return 'Calendar is not connected or configured. Open Calendar in Tools to connect your account.';
            signal.throwIfAborted();
            const from = now();
            const page = await calendar.list(userId, from, new Date(from.getTime() + 7 * 86400000), undefined, signal);
            const lines = page.items.map(event => '- ' + (clean(event.title) || 'Untitled event') + ' — ' + event.start + (event.allDay ? ' (all day)' : ''));
            return ['Upcoming calendar events (next seven days):', ...lines,
              ...(lines.length ? [] : [page.nextPageToken ? 'No events on this page.' : 'No upcoming events returned.']),
              ...(page.nextPageToken ? ['More events may be available. Open Calendar for the next page.'] : []),
              'Read-only; event data was not sent to the AI provider.'].join('\n');
          }
          case 'jobs': {
            if (command.query === null) return 'Tell me a role and optional location, for example: Find software engineer jobs in Bengaluru.';
            if (!jobs.status().configured) return 'Job sources are not configured on the backend. Open Discover jobs in Tools.';
            signal.throwIfAborted();
            const result = await jobs.preview({ query: command.query, location: command.location });
            if (result.sources.length && result.sources.every(source => source.status === 'unavailable')) {
              return 'Configured job boards could not be reached. No reliable search results are available. Try again later.';
            }
            const partial = result.truncated || result.sources.some(source => source.status !== 'available');
            const lines = result.items.slice(0, 5).map(job => '- ' + clean(job.title) + ' — ' + clean(job.company) + ' (' + clean(job.location) + ')\n  ' + job.url);
            return ['Matching public career-board listings (up to five):', ...lines,
              ...(lines.length ? [] : ['No matches returned from the configured sources.']),
              ...(partial || result.items.length > 5 ? ['Results are limited or some sources were unavailable.'] : []),
              'Listings were observed through configured boards; publication dates and continued availability are not verified. Open Discover jobs to save matches. No applications or notifications were sent.'].join('\n');
          }
          case 'briefing': {
            const [latest] = await briefings.list(userId);
            if (!latest) return 'No saved daily briefing yet. Open Daily briefing in Tools to configure or review scheduling.';
            return 'Latest saved briefing: ' + latest.localDate + '. Gmail status: ' + latest.sourceStatus + '. Calendar status: ' + latest.calendarStatus + '. Open Daily briefing for the stored details. No new briefing was generated.';
          }
        }
      });
    } catch {
      parent?.throwIfAborted();
      return unavailable({ gmail: 'Gmail', calendar: 'Calendar', jobs: 'Job discovery', briefing: 'Daily briefing' }[command.kind]);
    }
  }
}
