import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { getJwtSecret } from '../../utils/jwt';
import { unauthorized } from '../../errors/http-error';

export const WATCH_SECONDS = 7 * 86400;
const audience = 'buddy-calendar-alarm-watch';
export const alarmWatchInput = z.strictObject({connectionId:z.uuid(),
  eventIds:z.array(z.string().min(1).max(1024)).min(1).max(32).refine(ids=>new Set(ids).size===ids.length)});
const hash = (id:string) => createHash('sha256').update(id).digest('base64url');
const claims=z.object({sub:z.uuid(),sid:z.uuid(),connectionId:z.uuid(),
  eventHashes:z.array(z.string().regex(/^[A-Za-z0-9_-]{43}$/)).min(1).max(32),
  iat:z.number().int(),exp:z.number().int()});
export function issueAlarmWatch(owner:string,family:string,input:z.infer<typeof alarmWatchInput>) {
  const now=Math.floor(Date.now()/1000);
  const token=jwt.sign({sub:owner,sid:family,connectionId:input.connectionId,eventHashes:input.eventIds.map(hash),iat:now},
    getJwtSecret(),{algorithm:'HS256',issuer:'buddy',audience,expiresIn:WATCH_SECONDS});
  return {token,expiresAt:(now+WATCH_SECONDS)*1000};
}
export function verifyAlarmWatch(header:unknown,input:z.infer<typeof alarmWatchInput>) {
  try {
    if(typeof header!=='string' || !/^Bearer [A-Za-z0-9_.-]{1,8192}$/.test(header)) throw Error();
    const grant=claims.parse(jwt.verify(header.slice(7),getJwtSecret(),{algorithms:['HS256'],issuer:'buddy',audience}));
    if(grant.exp<=grant.iat || grant.exp-grant.iat>WATCH_SECONDS || grant.iat>Math.floor(Date.now()/1000)+5 ||
      grant.connectionId!==input.connectionId || !input.eventIds.every(id=>grant.eventHashes.includes(hash(id)))) throw Error();
    return grant;
  }catch{throw unauthorized('Calendar alarm watch expired or unauthorized.');}
}
