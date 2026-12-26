import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { matchScore, rankPostings } from '../../src/discovery/ranking';
import { DiscoveryService } from '../../src/discovery/service';
import { DiscoveryRepository } from '../../src/discovery/repository';
import { JobSourceClient, type Posting, type Source } from '../../src/discovery/source';
import { classifyCommand, CommandRouter } from '../../src/agents/commands';
import { parseMonitorRequest } from '../../src/monitoring/command';
import { sourceFingerprint } from '../../src/monitoring/types';
import { actionFingerprint, parseAction } from '../../src/approvals/actions';
const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
const now = new Date('2031-01-01T00:00:00Z'), user = randomUUID();
const post = (title: string, id = 123, location = 'Bangalore'): Posting => ({
  ...source, title, location, key: 'greenhouse:example:' + id, url: 'https://job-boards.greenhouse.io/example/jobs/' + id, observedAt: now
});
describe('ranked job discovery and monitoring commands', () => {
  it('matches aliases and exact tokens, ranks title relevance before broader matches, deduplicates', () => {
    const exact = post('Software Developer'), broader = post('Senior Software Engineer', 124), unrelated = post('Software Engineering Manager', 125);
    const query = { query: 'Software Engineer', location: 'Bengaluru' };
    expect(rankPostings([broader, unrelated, exact, exact], query)).toEqual([exact, broader]);
    expect(matchScore(post('JavaScript Developer'), { query: 'Java', location: '' })).toBeNull();
    expect(matchScore(post('C++ Engineer'), { query: 'C++ developer', location: '' })).not.toBeNull();
    expect(matchScore(post('Backend Engineer', 1, 'Non-remote'), { query: 'backend', location: 'remote' })).toBeNull();
  });
  it('honors explicit junior, SDE-1 and intern criteria without assuming seniority', () => {
    const junior = post('Software Development Engineer I'), senior = post('Senior Software Engineer', 124), generic = post('Software Engineer', 125);
    expect(rankPostings([senior, generic, junior], { query: 'SDE-1', location: '' })).toEqual([junior]);
    expect(matchScore(post('Data Science Intern'), { query: 'Data Science internship', location: '' })).not.toBeNull();
    expect(matchScore(post('Software Engineer'), { query: 'entry level software engineer', location: '' })).toBeNull();
  });
  it('filters saved history before the result cap without saving preview or notifying', async () => {
    const repo = new DiscoveryRepository(), sources = new JobSourceClient(), notify = { sendUpdate: vi.fn() };
    const known = Array.from({ length: 60 }, (_, i) => post('Backend Engineer', i+1));
    const newPost = post('Backend Engineer', 100);
    vi.spyOn(repo, 'knownKeys').mockResolvedValue(new Set(known.map(p => p.key)));
    const begin = vi.spyOn(repo, 'begin'), store = vi.spyOn(repo, 'store');
    vi.spyOn(sources, 'list').mockResolvedValue({ source, status: 'available', items: [...known, newPost] });
    const service = new DiscoveryService(repo, sources, notify, () => [source], () => now);
    expect((await service.previewNew(user, { query: 'backend', location: '' })).items).toEqual([newPost]);
    expect(repo.knownKeys).toHaveBeenCalledExactlyOnceWith(user, now);
    expect(begin).not.toHaveBeenCalled(); expect(store).not.toHaveBeenCalled(); expect(notify.sendUpdate).not.toHaveBeenCalled();
  });
  it('checks only saved owner-scoped listings and never treats incomplete absence as closed', async () => {
    const repo = new DiscoveryRepository(), sources = new JobSourceClient(), saved = post('Backend Engineer');
    const find = vi.spyOn(repo, 'findSaved').mockResolvedValueOnce(null).mockResolvedValue({ ...saved, discoveredAt: now });
    const feed = vi.spyOn(sources, 'list').mockResolvedValueOnce({ source, status: 'partial', items: [] })
      .mockResolvedValueOnce({ source, status: 'available', items: [] }).mockResolvedValueOnce({ source, status: 'partial', items: [saved] });
    const service = new DiscoveryService(repo, sources, { sendUpdate: vi.fn() }, () => [source], () => now);
    await expect(service.verify(user, saved.key)).rejects.toMatchObject({ status: 404 });
    expect(feed).not.toHaveBeenCalled();
    expect(await service.verify(user, saved.key)).toEqual({ status: 'unknown', observedAt: null });
    expect(await service.verify(user, saved.key)).toEqual({ status: 'not_listed', observedAt: null });
    expect(await service.verify(user, saved.key)).toEqual({ status: 'observed', observedAt: now.toISOString() });
    expect(find).toHaveBeenCalledWith(user, saved.key, now);
    expect(feed).toHaveBeenCalledTimes(3);
    expect(await new DiscoveryService(repo, sources, { sendUpdate: vi.fn() }, () => [], () => now).verify(user, saved.key)).toEqual({ status: 'unknown', observedAt: null });
    expect(feed).toHaveBeenCalledTimes(3);
  });
  it('parses explicit remote, new and daily monitoring commands; rejects mixed or ambiguous schedules', () => {
    expect(classifyCommand('Buddy find new remote backend developer jobs in India')).toEqual({ kind: 'jobs', query: 'backend developer', location: 'Remote India', newOnly: true });
    expect(parseMonitorRequest('Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me')).toEqual({ query: 'backend engineer', location: 'Bengaluru', time: '08:00', push: true });
    for (const text of ['Monitor backend jobs daily at 8', 'Monitor backend jobs every day at 25:00', 'Monitor backend jobs daily at 08:00 and apply', 'Monitor backend jobs in https://evil.test daily at 08:00'])
      expect(parseMonitorRequest(text), text).toBeNull();
  });
  it('creates only a pending exact monitoring proposal, requires actions, source setup and worker', async () => {
    const propose = vi.fn().mockResolvedValue(randomUUID()), preview = vi.fn(), previewNew = vi.fn().mockResolvedValue({ items: [post('Backend Engineer')], sources: [{ ...source, status: 'available' }], truncated: false });
    const router = new CommandRouter({ approvals: { propose }, jobs: { status: () => ({ configured: true, sources: [source] }), preview, previewNew },
      jobsEnabled: () => true, briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() } });
    const command = classifyCommand('Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me')!, id = randomUUID();
    expect(await router.execute(command, user, undefined, { id, allowActions: false })).toContain('Enable action proposals');
    expect(propose).not.toHaveBeenCalled();
    const response = await router.execute(command, user, undefined, { id, allowActions: true });
    expect(response).toContain('No schedule was changed');
    const input = { query: 'backend engineer', location: 'Bengaluru', time: '08:00', push: true, timezone: 'Asia/Kolkata', sources: [source], sourceFingerprint: sourceFingerprint([source]) };
    expect(propose).toHaveBeenCalledExactlyOnceWith(user, id, 'job-monitor', 'job_monitor_configure', input);
    const action = parseAction('job_monitor_configure', input);
    if (action.kind !== 'job_monitor_configure') throw Error();
    expect(actionFingerprint(id, user, id, { ...action, push: false })).not.toBe(actionFingerprint(id, user, id, action));
    expect(await router.execute(classifyCommand('Find new backend jobs')!, user)).toContain('not in your retained saved history');
    expect(previewNew).toHaveBeenCalledExactlyOnceWith(user, { query: 'backend', location: '' });
    expect(preview).not.toHaveBeenCalled();
  });
});
