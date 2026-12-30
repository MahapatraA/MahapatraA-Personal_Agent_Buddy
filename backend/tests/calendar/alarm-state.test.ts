import {describe,it,expect,vi} from 'vitest';
import {CalendarClient,alarmEventState} from '../../src/integrations/calendar/client';
const cfg={clientId:'test',clientSecret:'test',redirectUri:'https://example.org',key:Buffer.alloc(32)};
describe('minimal Calendar alarm evidence',()=>{
  it('uses positive exact identity and explicit status, never guesses cancellation',()=>{
    expect(alarmEventState('e',{id:'e',status:'cancelled'})).toEqual({id:'e',state:'cancelled'});
    expect(alarmEventState('e',{id:'wrong',status:'cancelled'}).state).toBe('unavailable');
    expect(alarmEventState('e',{id:'e',status:'confirmed',start:{date:'2031-01-01'}}).state).toBe('untimed');
    expect(alarmEventState('e',{id:'e',status:'confirmed',start:{dateTime:'2031-01-01T12:00:00+05:30'}})).toEqual({id:'e',state:'timed',start:'2031-01-01T06:30:00.000Z'});
    expect(alarmEventState('e',{id:'e',status:'confirmed'}).state).toBe('unavailable');
  });
  it('reads only exact id/status/start and retains alarms on provider failures',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({id:'e/1',status:'cancelled'})))
      .mockResolvedValueOnce(new Response('{}',{status:404})).mockResolvedValueOnce(new Response('{}',{status:403}));
    const client=new CalendarClient(cfg,fetcher);
    expect(await client.alarmState('access','e/1')).toEqual({id:'e/1',state:'cancelled'});
    expect(fetcher.mock.calls[0][0]).toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events/e%2F1?fields=id,status,start(date,dateTime)');
    expect(fetcher.mock.calls[0][1]?.method).toBe('GET');
    expect(await client.alarmState('access','e1')).toEqual({id:'e1',state:'unavailable'});
    expect(await client.alarmState('access','e1')).toEqual({id:'e1',state:'unavailable'});
  });
});
