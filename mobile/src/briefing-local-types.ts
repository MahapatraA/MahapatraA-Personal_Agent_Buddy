import type { MissedCallSummary } from './missed-calls';

/** Local-only attachment: deliberately absent from every API payload schema. */
export type LocalBriefingSources = {
  calls: MissedCallSummary;
  alarmStatus: 'available'|'unavailable'|'not_requested';
  alarms: {id:string;at:number;label:string;eventId:string}[];
};
