import { HttpError } from '../errors/http-error';
export interface JobsConfig { redisUrl: string; prefix: string }
export function jobsConfig(source: NodeJS.ProcessEnv = process.env): JobsConfig | null {
  if (source.JOBS_ENABLED !== 'true') return null;
  const bad = () => new HttpError(503, 'Background jobs configuration is invalid.');
  if (!source.REDIS_URL) throw bad();
  let url: URL;
  try { url = new URL(source.REDIS_URL); } catch { throw bad(); }
  if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname || url.search || url.hash ||
      !/^\/(\d+)?$|^$/.test(url.pathname) || (source.NODE_ENV === 'production' && (url.protocol !== 'rediss:' || !url.password))) throw bad();
  const prefix = source.JOBS_PREFIX ?? 'buddy';
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(prefix)) throw bad();
  return { redisUrl: source.REDIS_URL, prefix };
}
