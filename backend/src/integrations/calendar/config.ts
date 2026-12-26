import { HttpError } from '../../errors/http-error';
import type { GoogleConfig } from '../google/config';

// Only events on calendars owned by the signed-in Google account.
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned.readonly';
export const CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
export const calendarWritesEnabled = () => process.env.CALENDAR_WRITE_ENABLED === 'true';
export function calendarConfig(source: NodeJS.ProcessEnv = process.env): GoogleConfig | null {
  const { CALENDAR_CLIENT_ID: clientId, CALENDAR_CLIENT_SECRET: clientSecret, CALENDAR_REDIRECT_URI: redirectUri, CALENDAR_TOKEN_KEY: rawKey } = source;
  if (![clientId, clientSecret, redirectUri, rawKey].some(Boolean)) return null;
  if (!clientId || !clientSecret || !redirectUri || !rawKey || !/^[a-fA-F0-9]{64}$/.test(rawKey) ||
      clientId === source.GOOGLE_CLIENT_ID || rawKey.toLowerCase() === source.GOOGLE_TOKEN_KEY?.toLowerCase()) throw new HttpError(503, 'Calendar requires separate OAuth configuration and encryption key.');
  let url: URL;
  try { url = new URL(redirectUri); } catch { throw new HttpError(503, 'Invalid Calendar callback configuration.'); }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/api/integrations/calendar/callback' ||
      !(url.protocol === 'https:' || (source.NODE_ENV !== 'production' && local && url.protocol === 'http:')))
    throw new HttpError(503, 'Invalid Calendar callback configuration.');
  return { clientId, clientSecret, redirectUri, key: Buffer.from(rawKey, 'hex') };
}
export function requireCalendarConfig() {
  const config = calendarConfig();
  if (!config) throw new HttpError(503, 'Calendar integration is not configured.');
  return config;
}
