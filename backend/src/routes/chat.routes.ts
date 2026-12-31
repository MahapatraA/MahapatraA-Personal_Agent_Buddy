import { revokeChatConsent } from '../services/chat-consent';
import { freshKey,getFreshContext,publicFreshView } from '../briefings/fresh-context';
import { getDatabase } from '../db/client';
import { GoogleService } from '../integrations/google/service';
import { classifyDigestMessage } from '../integrations/gmail-digest/digest';
import { parse,userId } from '../controllers/conversation.controller';
import { HttpError } from '../errors/http-error';
import { z } from 'zod';
import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { chatController } from '../controllers/chat.controller';
import { ChatService } from '../services/chat.service';
export function createChatRouter(service: ChatService,reader:Pick<GoogleService,'read'>=new GoogleService(), revokeVoice?:(owner:string,family:string,scope:'actions'|'memory')=>void) {
  const router = Router();
  const limit=rateLimit({max:30,windowMs:60000,key:req=>req.user!.id});
  router.post('/consent/revoke',authenticate,limit,async(req,res)=>{
    const {scope,grant}=parse(z.strictObject({scope:z.enum(['actions','memory']),grant:z.uuid()}),req.body);
    revokeVoice?.(userId(req),req.user!.sessionId,scope);
    await revokeChatConsent(userId(req),req.user!.sessionId,scope,grant);
    revokeVoice?.(userId(req),req.user!.sessionId,scope);
    res.status(204).end();
  });
  router.post('/result',authenticate,limit,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const key=parse(freshKey,req.body);
    const row=await getFreshContext(getDatabase(),userId(req),key.conversationId,key.runId,new Date(),req.user!.sessionId);
    if(!row)throw new HttpError(409,'Query result unavailable or no longer authorized.');
    res.json(publicFreshView(row,key.runId));
  });
  router.post('/result/email',authenticate,limit,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {conversationId,runId,index}=parse(freshKey.extend({index:z.number().int().min(0).max(9)}),req.body);
    const owner=userId(req),row=await getFreshContext(getDatabase(),owner,conversationId,runId,new Date(),req.user!.sessionId);
    if(row?.context.kind!=='gmail'||!row.context.fresh)throw new HttpError(409,'Query result unavailable or no longer authorized.');
    const highlight=row.context.fresh.digest.highlights[index],id=highlight?.messageId;
    if(!id||highlight.category==='security')throw new HttpError(404,'No readable email at this position. Open Gmail for the original.');
    const mail=await reader.read(owner,id,AbortSignal.timeout(12000),row.context.bindingId);
    const current=await getFreshContext(getDatabase(),owner,conversationId,runId,new Date(),req.user!.sessionId);
    if(!current||current.pref.revision!==row.pref.revision||current.context.bindingId!==row.context.bindingId)
      throw new HttpError(409,'Source authorization changed.');
    if(classifyDigestMessage(mail).category==='security'||classifyDigestMessage({...mail,snippet:mail.text.slice(0,500)}).category==='security')
      throw new HttpError(409,'Security-related email details are hidden. Open Gmail.');
    res.json({subject:mail.subject,text:mail.text||mail.snippet,excerptOnly:!mail.text||mail.text.length>=6000});
  });
  router.post('/', authenticate, rateLimit({ max: 12, windowMs: 60000, key: req => req.user!.id }),
    (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, chatController(service));
  return router;
}
