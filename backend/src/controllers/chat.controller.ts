import { HttpError } from '../errors/http-error';
import {briefingReferenceSchema} from '../briefings/reference';
import { boundedWork } from '../middleware/security.middleware';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ChatService } from '../services/chat.service';
import {snapshotKey} from '../briefings/semantic';
import { validTimezone } from '../briefings/schedule';
import { parse, userId } from './conversation.controller';

const runChat = boundedWork(8);
const body = z.strictObject({
  conversationId: z.uuid(), requestId: z.uuid(), message: z.string().trim().min(1).max(16000), useMemory: z.boolean().optional().default(false), allowActions: z.boolean().optional().default(false), deviceTimezone: z.string().min(1).max(100).refine(validTimezone).optional(), briefingActionOnly: z.literal(true).optional(), briefingUnified: z.literal(true).optional(), briefingReference:briefingReferenceSchema.optional(),queryContinuation:z.uuid().optional(),briefingGmailSnapshot:snapshotKey.optional(),consentGrants:z.strictObject({actions:z.uuid().optional(),memory:z.uuid().optional()}).optional()
}).refine(input=>!input.briefingGmailSnapshot||!!(input.briefingUnified&&!input.briefingReference&&!input.queryContinuation),'Saved inbox pagination requires a separate authorized briefing query.').refine(input=>!input.queryContinuation||!!(input.briefingUnified&&!input.briefingReference),'Query pagination requires an authorized briefing context.').refine(input=>!input.briefingReference||!!(input.allowActions&&(input.briefingUnified||input.briefingActionOnly)), 'Reference requires briefing action consent.').refine(input => !input.briefingActionOnly || (input.allowActions && !input.useMemory && !input.briefingUnified), 'Briefing actions require explicit action permission and memory off.');
export function chatController(service: ChatService) {
  return async (req: Request, res: Response): Promise<void> => {
    const input = parse(body, req.body);
    const actor = userId(req);
    const {consentGrants,...request}=input;
    // Session ID is authenticated, never supplied by the client.
    if(consentGrants && (!!consentGrants.actions!==input.allowActions||!!consentGrants.memory!==input.useMemory))
      throw new HttpError(400,'Grant must match explicit turn consent.');
    // Older clients supplied explicit flags but no grant. Bind that compatibility
    // path to the authenticated family so a late legacy request cannot bypass
    // withdrawal. A new grant or new authenticated session is required afterward.
    const sessionId=req.user!.sessionId;
    const consent={sessionId,actions:input.allowActions?(consentGrants?.actions??sessionId):undefined,
      memory:input.useMemory?(consentGrants?.memory??sessionId):undefined};
    const streaming = req.accepts(['json', 'text/event-stream']) === 'text/event-stream';
    const abort = new AbortController();
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    res.on('close', onClose);
    const send = (name: string, data: unknown) => {
      if (!streaming || res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
      }
      res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      const result = await runChat(() => service.send({ userId: actor, ...request, consent, signal: abort.signal }, send));
      if (res.destroyed || res.writableEnded) return;
      if (streaming) {
        send(result.run.status === 'completed' ? 'done' : 'error', result);
        res.end();
      } else {
        const status = result.run.status === 'completed' ? 200 : result.run.errorCode === 'provider_unconfigured' ? 503 : result.run.status === 'cancelled' ? 409 : 502;
        res.status(status).json(result);
      }
    } catch (error) {
      if (!res.headersSent) throw error;
      send('error', { code: 'chat_failed' });
      res.end();
    } finally { res.off('close', onClose); }
  };
}
