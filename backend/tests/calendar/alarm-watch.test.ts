import { randomUUID } from 'node:crypto';
import { expect,it } from 'vitest';
import { issueAlarmWatch,verifyAlarmWatch,alarmWatchInput } from '../../src/integrations/calendar/alarm-watch';
import { signAccessToken,verifyAccessToken } from '../../src/utils/jwt';
it('scopes background grants to owner, session, exact connection and approved events',()=>{
  const owner=randomUUID(),family=randomUUID(),connectionId=randomUUID(),eventIds=['event1','event2'];
  const {token,expiresAt}=issueAlarmWatch(owner,family,{connectionId,eventIds});
  expect(expiresAt-Date.now()).toBeLessThanOrEqual(7*86400000);
  const header='Bearer '+token;
  expect(verifyAlarmWatch(header,{connectionId,eventIds:['event2']})).toMatchObject({sub:owner,sid:family,connectionId});
  expect(()=>verifyAlarmWatch(header,{connectionId,eventIds:['event3']})).toThrow();
  expect(()=>verifyAlarmWatch(header,{connectionId:randomUUID(),eventIds})).toThrow();
  expect(()=>verifyAlarmWatch('Bearer '+signAccessToken(owner,family),{connectionId,eventIds})).toThrow();
  expect(()=>verifyAccessToken(token)).toThrow();
  expect(alarmWatchInput.safeParse({connectionId,eventIds:['event1','event1']}).success).toBe(false);
});
