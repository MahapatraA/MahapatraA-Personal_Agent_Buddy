import { describe, expect, it } from 'vitest';
import { briefingNarration, briefingTopic } from '../src/briefing-voice';
import type { Briefing } from '../src/api';
const item: Briefing = { localDate:'2031-01-02',slot:'08:00',generatedAt:'2031-01-02T08:00:00Z',sourceStatus:'available',emails:[{id:'x',from:'private sender',subject:'Interview invitation',date:'today'}],truncated:true,gmailDigest:null,calendarStatus:'unavailable',events:[],calendarTruncated:false,jobsStatus:'available',jobs:[{title:'Backend engineer',company:'Example',location:'Remote'}] };
describe('interactive local briefing voice',()=>{
  it('summarizes available sources, distinguishes unavailable, and does not speak sender/id',()=>{
    const spoken = briefingNarration(item);
    expect(spoken).toContain('Interview invitation');
    expect(spoken).toContain('Calendar was unavailable');
    expect(spoken).toContain('Backend engineer at Example');
    expect(spoken).toContain('not verified as still open');
    expect(spoken).not.toContain('private sender');
    expect(spoken.length).toBeLessThanOrEqual(3900);
  });
  it('recognizes only bounded read-only follow-ups; other questions require chat review',()=>{
    expect(briefingTopic('Read my emails.')).toBe('gmail');
    expect(briefingTopic('What is my schedule?')).toBe('calendar');
    expect(briefingTopic('Read my jobs')).toBe('jobs');
    expect(briefingTopic('Repeat')).toBe('all');
    expect(briefingTopic('Send an email to my recruiter')).toBeNull();
    expect(briefingNarration(item,'calendar')).not.toContain('Interview invitation');
    expect(briefingNarration(item,'jobs')).not.toContain('Calendar');
  });
});
