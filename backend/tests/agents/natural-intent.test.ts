import { describe, expect, it } from 'vitest';
import { planRequest, planMarker } from '../../src/agents/planner';
import { planWithContext } from '../../src/agents/context';

describe('natural spoken/typed routing regression corpus', () => {
  it.each([
    ['Check my Gmail', { kind: 'gmail' }],
    ['Gmail summary', { kind: 'gmail', scope: 'recent' }],
    ['Sum up my emails I received today', { kind: 'gmail', scope: 'today' }],
    ['Recap the last 24 hours of my emails', { kind: 'gmail', scope: 'recent' }],
    ['Did any recruiter email me today?', { kind: 'gmail', scope: 'today', focus: 'career' }],
    ['Any interview emails today?', { kind: 'gmail', scope: 'today', focus: 'interview' }],
    ['Anything important in my inbox?', { kind: 'gmail', scope: 'recent', focus: 'important' }],
    ['Summerise gmail', { kind: 'gmail', scope: 'recent' }],
    ['Buddy, summarise my latest gmails', { kind: 'gmail', scope: 'recent' }],
    ['Could you please give me a quick summary of my inbox?', { kind: 'gmail', scope: 'recent' }],
    ['Hey Buddy, catch me up on my emails from today please', { kind: 'gmail', scope: 'today' }],
    ['Read me my latest five emails', { kind: 'gmail', scope: 'recent', limit: 5 }],
    ['Give me a rundown of my unread emails today', { kind: 'gmail', scope: 'unreadToday' }],
    ['Show me my emails from the last 24 hours', { kind: 'gmail', scope: 'recent' }],
    ['What’s new in my inbox today?', { kind: 'gmail', scope: 'today' }],
    ['What emails have I received?', { kind: 'gmail', scope: 'recent' }],
    ['Catch me up on my latest unread emails', { kind: 'gmail', scope: 'unread' }],
    ['Check my unread Gmail messages', { kind: 'gmail', scope: 'unread' }],
    ['Do I have any meetings tomorrow?', { kind: 'calendar', window: 'tomorrow' }],
    ['What is my schedule today?', { kind: 'calendar', window: 'today' }],
    ['List my appointments for tomorrow', { kind: 'calendar', window: 'tomorrow' }],
    ['Play my daily briefing', { kind: 'briefing' }],
    ['I am looking for software engineer openings in Bengaluru', { kind: 'jobs', query: 'software engineer', location: 'Bengaluru' }],
    ['Help me find new backend developer vacancies in Kolkata', { kind: 'jobs', query: 'backend developer', location: 'Kolkata', newOnly: true }],
    ['Are there any software engineer roles in India?', { kind: 'jobs', query: 'software engineer', location: 'India' }],
    ['Show me new listed jobs for SDE in Bengaluru', { kind: 'jobs', query: 'SDE', location: 'Bengaluru', newOnly: true }],
    ['Schedule a generic reminder in 20 minutes', { kind: 'reminder', request: 'Schedule a generic reminder in 20 minutes' }],
    ['Look up Taj Mahal', { kind: 'web', query: 'Taj Mahal' }],
    ['What is the latest news about cricket?', { kind: 'web', query: 'What is the latest news about cricket' }],
    ['India vs Sri Lanka cricket score', { kind: 'web', query: 'India vs Sri Lanka cricket score' }]
  ])('routes %s', (message, expected) => {
    expect(planRequest(message as string)).toEqual({ kind: 'single', command: expected });
  });

  it.each([
    'Summarize my last 50 emails',
    'Summarize my last constructor emails', 'Summarize my last five unread emails', 'Check my emails from Alice',
    'Show my calendar this week', 'Find developer jobs at Google', 'Find backend jobs in India posted today',
    'Find software developer positions on LinkedIn', 'Catch me up on my emails and apply to those jobs',
    'Show me my emails and send them', 'Look up Taj Mahal and give me my briefing',
    'Find my calendar events and email them', 'Look up my Gmail',
    'Search the web for my latest emails today'
  ])('never dispatches ambiguous, private-to-public or mixed writes: %s', message => {
    const plan = planRequest(message);
    expect(plan.kind === 'clarify' || (plan.kind === 'single' && plan.command.kind === 'web' && plan.command.query === null)).toBe(true);
  });

  it.each(['How does Gmail work?', 'Tell me about calendar APIs', 'What is the Taj Mahal?', 'Do not read my emails', '"Read my emails"', 'Explain how to look up cricket scores'])
    ('keeps ordinary chat and quoted/negative instructions out of tools: %s', message => {
      expect(planRequest(message)).toEqual({ kind: 'chat' });
    });

  it('batches natural read requests, with the private run marker', () => {
    const plan = planRequest('Catch me up on my emails and show my agenda today');
    expect(plan).toEqual({ kind: 'batch', commands: [{ kind: 'gmail', scope: 'recent' }, { kind: 'calendar', window: 'today' }] });
    expect(planMarker(plan)).toBe('agent');
  });

  it('keeps a spoken count on an explicit date follow-up, but never widens an unsupported filter', () => {
    const now = new Date('2031-01-01T00:00:00Z');
    const turns = [{ content: 'Read me my latest five emails', localCommand: 'gmail', status: 'completed', finishedAt: now }];
    expect(planWithContext('Only today please', turns, now)).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'today', limit: 5 } });
    expect(planWithContext('Only unread please', turns, now).kind).toBe('clarify');
  });
});
