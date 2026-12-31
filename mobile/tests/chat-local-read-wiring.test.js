import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';

it('routes local contextual references before the separate recurring mutation and contact inventories in production',()=>{
 const source=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
 const send=source.slice(source.indexOf('const send = async (spoken?'));
 expect(send.indexOf('localReads.current.answer(messageDraft')).toBeGreaterThan(0);
 expect(send.indexOf('localReads.current.answer(messageDraft')).toBeLessThan(send.indexOf('parseAlarmMutation(messageDraft'));
 expect(send.indexOf('localReads.current.answer(messageDraft')).toBeLessThan(send.indexOf('parseContactCommand(messageDraft'));
 expect(send).toContain('recentAlarm.current=null;recentContact.current=null;');
});
