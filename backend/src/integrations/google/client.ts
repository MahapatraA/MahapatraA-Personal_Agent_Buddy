import { z } from 'zod';
import { HttpError } from '../../errors/http-error';
import { GMAIL_SCOPE, type GoogleConfig } from './config';

import { GoogleOAuthClient, GoogleRequestError } from './oauth-client';
import { ExpiredInboxCursor } from '../gmail-digest/incremental';

const messageId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const headerSchema = z.object({ name: z.string(), value: z.string() });
type Part = { mimeType?: string; filename?: string; headers?: z.infer<typeof headerSchema>[]; body?: { data?: string }; parts?: Part[] };
const partSchema: z.ZodType<Part> = z.object({ mimeType: z.string().optional(), filename: z.string().optional(),
  headers: z.array(headerSchema).optional(), body: z.object({ data: z.string().optional() }).optional(),
  get parts() { return z.array(partSchema).optional(); } });
const messageSchema = z.object({ id: messageId, snippet: z.string().optional(), labelIds:z.array(z.string()).optional(), internalDate:z.string().regex(/^\d{1,16}$/).optional(), payload: partSchema.optional() });
export const mailSchema = z.strictObject({ id: messageId, from: z.string(), subject: z.string(), date: z.string(), snippet: z.string(), text: z.string(), internalDate:z.number().int().nonnegative().optional(), labelIds:z.array(z.string()).optional() });
export const searchSchema = z.strictObject({ items: z.array(mailSchema).max(5), nextPageToken: z.string().nullable() });
export type Mail = z.infer<typeof mailSchema>;

function plainText(part?: Part): string {
  if (!part || part.filename) return '';
  if (part.mimeType?.toLowerCase() === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0, 6000);
  return (part.parts ?? []).map(plainText).filter(Boolean).join('\n').slice(0, 6000);
}
function checked<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(502, 'Unexpected Google response.');
  return result.data;
}
export class GoogleClient extends GoogleOAuthClient {
  constructor(cfg: GoogleConfig, fetcher: typeof fetch = fetch) { super(cfg, GMAIL_SCOPE, fetcher); }
  private gmail(path: string, access: string, signal?: AbortSignal) {
    return this.request('https://gmail.googleapis.com/gmail/v1/users/me' + path, { method: 'GET', headers: { Authorization: 'Bearer ' + access } }, signal);
  }
  async profile(access: string) {
    return checked(z.object({ emailAddress: z.email().max(320) }), await this.gmail('/profile?fields=emailAddress', access));
  }
  async read(access: string, id: string, signal?: AbortSignal, metadata = false, includeLabels=false): Promise<Mail> {
    const safeId = checked(messageId, id);
    const params = new URLSearchParams({ format: metadata ? 'metadata' : 'full' });
    if (metadata) for (const name of ['From', 'Subject', 'Date']) params.append('metadataHeaders', name);
    const result = checked(messageSchema, await this.gmail('/messages/' + encodeURIComponent(safeId) + '?' + params, access, signal));
    const header = (name: string) => (result.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? '').slice(0, 500);
    return { id: result.id, from: header('from'), subject: header('subject'), date: header('date'), snippet: (result.snippet ?? '').slice(0, 500), text: metadata ? '' : plainText(result.payload), ...(includeLabels&&result.labelIds?{labelIds:result.labelIds}:{}), ...(result.internalDate&&Number.isSafeInteger(Number(result.internalDate))?{internalDate:Number(result.internalDate)}:{}) };
  }
  async listIds(access: string, query: string, pageSize: number, pageToken?: string, signal?: AbortSignal) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) throw new Error('Invalid Gmail page size');
    const params = new URLSearchParams({ maxResults: String(pageSize), q: query, fields: 'messages(id),nextPageToken' });
    if (pageToken) params.set('pageToken', pageToken);
    let raw: unknown;
    try { raw = await this.gmail('/messages?' + params, access, signal); }
    catch (error) {
      if (pageToken && error instanceof GoogleRequestError && error.providerStatus === 400) throw new ExpiredInboxCursor('Gmail page expired');
      throw error;
    }
    const result = checked(z.object({ messages: z.array(z.object({ id: messageId })).max(pageSize).optional(), nextPageToken: z.string().max(2048).optional() }), raw);
    return { ids: (result.messages ?? []).map(m => m.id), next: result.nextPageToken ?? null };
  }
  async search(access: string, query: string, pageToken?: string, signal?: AbortSignal, pageSize = 5) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 25) throw new Error('Invalid Gmail page size');
    const params = new URLSearchParams({ maxResults: String(pageSize), q: query });
    if (pageToken) params.set('pageToken', pageToken);
    let raw:unknown;
    try{raw=await this.gmail('/messages?'+params,access,signal);}
    catch(error){if(pageToken&&error instanceof GoogleRequestError&&error.providerStatus===400)throw new ExpiredInboxCursor('Gmail page expired');throw error;}
    const result = checked(z.object({ messages: z.array(z.object({ id: messageId })).max(pageSize).optional(), nextPageToken: z.string().max(2048).optional() }),raw);
    const items: Mail[] = [];
    const ids = result.messages ?? [];
    for (let i = 0; i < ids.length; i += 5) {
      signal?.throwIfAborted();
      items.push(...await Promise.all(ids.slice(i, i + 5).map(m => this.read(access, m.id, signal, true))));
    }
    return { items, nextPageToken: result.nextPageToken ?? null };
  }
}
