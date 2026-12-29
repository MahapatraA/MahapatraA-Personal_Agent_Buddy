import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { getDatabase, closeDatabase } from '../../src/db/client';
import { backgroundJobs, discoveredJobs, googleConnections, users } from '../../src/db/schema';
import { BriefingRepository } from '../../src/briefings/repository';
import { JobRepository } from '../../src/jobs/repository';
const repo = new BriefingRepository(), jobs = new JobRepository();
const ids: string[] = [];
const before = new Date('2031-01-02T07:59:00Z'), due = new Date('2031-01-02T08:00:00Z');
const config = { enabled: true, time: '08:00', timezone: 'UTC', push: false };
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' });
  await getDatabase().insert(googleConnections).values({ userId: id, email: id + '@example.org', bindingId: randomUUID(), refreshToken: 'test-only' });
  return id;
}
async function scheduled(userId: string) {
  return getDatabase().select().from(backgroundJobs).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing')));
}
describe('briefing persistence', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('commits incremental processing only with the saved snapshot and fences concurrent runs and other mailboxes',async()=>{
    const user=await account(), other=await account();
    await repo.configure(user,{...config,includeGmailDigest:true,incrementalGmailBatch:5},before);
    const settings=await repo.freshSettings(user);
    const {bindingId}=await repo.incrementalState(user);
    const batch={bindingId,items:[],ids:['id-a'],previouslyReviewed:0,complete:false,cursor:{start:10,end:100}};
    const data={sourceStatus:'available' as const,emails:[],truncated:true};
    const input={day:'2031-01-02',slot:'manual-'+randomUUID(),revision:settings!.revision};
    const [saved, racing]=await Promise.all([repo.storeManual(user,input,data,due,{batch}),repo.storeManual(user,{...input,slot:'manual-'+randomUUID()},data,due,{batch})]);
    expect([saved,racing].filter(Boolean)).toHaveLength(1);
    expect(await repo.knownUnread(user,bindingId,['id-a'])).toEqual(new Set(['id-a']));
    expect(await repo.knownUnread(other,bindingId,['id-a'])).toEqual(new Set());
    expect((await repo.incrementalState(user)).checkpoint?.cursor).toEqual(batch.cursor);
    await repo.clear(user);
    expect(await repo.knownUnread(user,bindingId,['id-a'])).toEqual(new Set());
    expect((await repo.incrementalState(user)).checkpoint).toBeUndefined();
  });
  it('schedules once under concurrent dispatchers, saves once, and isolates and deletes history', async () => {
    const user = await account(), other = await account();
    expect((await repo.configure(user, config, before)).nextRunAt).toEqual(due);
    await Promise.all([repo.schedule(due), repo.schedule(due)]);
    const [row, duplicate] = await scheduled(user); expect(row).toBeTruthy(); expect(duplicate).toBeUndefined();
    expect((await repo.settings(user)).nextRunAt?.toISOString()).toBe('2031-01-03T08:00:00.000Z');
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    const data = { sourceStatus: 'available' as const, emails: [], truncated: false };
    expect(await repo.store(job, setting, data, due)).toBe(true);
    expect(await repo.store(job, setting, data, due)).toBe(false);
    expect(await repo.list(user)).toHaveLength(1);
    expect(await repo.list(other)).toEqual([]);
    await repo.clear(user);
    expect(await repo.active(job)).toBeNull();
    expect(await repo.list(user)).toEqual([]);
    expect((await repo.settings(user)).enabled).toBe(false);
  });
  it('persists separate same-day slots, prevents concurrent duplication, isolates saved jobs and invalidates queued slots', async () => {
    const user = await account(), other = await account();
    const midday = new Date('2031-01-02T12:00:00Z'), evening = new Date('2031-01-02T18:00:00Z');
    await getDatabase().insert(discoveredJobs).values([user,other].map((userId,i)=>({userId,key:'greenhouse:example:123',provider:'greenhouse' as const,board:'example',company:'Example',title:i?'Private other role':'Engineer',location:'Remote',url:'https://job-boards.greenhouse.io/example/jobs/123',observedAt:before,discoveredAt:before})));
    expect(await repo.recentJobs(user,due)).toEqual({jobs:[{title:'Engineer',company:'Example',location:'Remote'}],truncated:false});
    await repo.configure(user,{...config,includeGmail:false,includeJobs:true,times:['08:00','12:00','18:00']},before);
    for (const at of [due,midday]) {
      await Promise.all([repo.schedule(at),repo.schedule(at)]);
      const row = (await scheduled(user)).find(j => +j.scheduledAt === +at)!;
      const job = (await jobs.claim({id:row.id,attempt:1},at))!;
      const setting = (await repo.active(job))!;
      const data = {sourceStatus:'not_requested' as const,emails:[],truncated:false,jobsStatus:'available' as const,jobs:[{title:'Engineer',company:'Example',location:'Remote'}]};
      expect(await repo.store(job,setting,data,at)).toBe(true);
      expect(await repo.store(job,setting,data,at)).toBe(false);
    }
    expect((await repo.list(user)).map(b=>b.slot)).toEqual(['12:00','08:00']);
    expect(await repo.list(other)).toEqual([]);
    expect((await repo.settings(user)).nextRunAt).toEqual(evening);
    await repo.schedule(evening); const pending = (await scheduled(user)).find(j=>+j.scheduledAt===+evening)!;
    await repo.clear(user); expect(await repo.active(pending)).toBeNull();
    expect(await repo.list(user)).toEqual([]);
  });
  it('defaults to metadata-only and isolates opted-in digest snapshots, clearing consent with history', async () => {
    const user = await account(), other = await account();
    expect((await repo.configure(user, config, before)).includeGmailDigest).toBe(false);
    expect((await repo.configure(user, { ...config, includeGmailDigest: true }, before)).includeExtendedGmailDigest).toBe(false);
    expect((await repo.configure(user, { ...config, includeGmailDigest: true, includeExtendedGmailDigest: true }, before)).includeExtendedGmailDigest).toBe(true);
    await repo.schedule(due);
    const [row] = await scheduled(user);
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    expect(setting.includeGmailDigest).toBe(true);
    expect(setting.includeExtendedGmailDigest).toBe(true);
    const gmailDigest = { from: before.toISOString(), to: due.toISOString(), scanned: 1, complete: true,
      counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
      highlights: [{ category: 'career' as const, subject: 'Private interview', excerpt: 'Confirm', actionCue: true }] };
    expect(await repo.store(job, setting, { sourceStatus: 'available', emails: [], truncated: false, gmailDigest }, due)).toBe(true);
    expect((await repo.list(user))[0].gmailDigest).toEqual(gmailDigest);
    expect(await repo.list(other)).toEqual([]);
    await repo.clear(user);
    expect((await repo.settings(user)).includeGmailDigest).toBe(false);
    expect((await repo.settings(user)).includeExtendedGmailDigest).toBe(false);
    expect(await repo.active(job)).toBeNull();
    expect(await repo.list(user)).toEqual([]);
  });
  it('invalidates running work when consent changes and skips stale schedules', async () => {
    const user = await account(); await repo.configure(user, config, before);
    await repo.schedule(due); const [row] = await scheduled(user);
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    await repo.configure(user, { ...config, enabled: false }, due);
    expect(await repo.store(job, setting, { sourceStatus: 'available', emails: [], truncated: false }, due)).toBe(false);
    const other = await account(); await repo.configure(other, config, before);
    await repo.schedule(new Date('2031-01-03T16:00:00Z'));
    expect(await scheduled(other)).toEqual([]);
    expect((await repo.settings(other)).nextRunAt?.toISOString()).toBe('2031-01-04T08:00:00.000Z');
  });
});
