// Conservative semantic aliases for interview / assessment descriptions.
// Exact time and a unique reciprocal source match are still required by the
// caller. Unknown terms, round numbers and conflicting stages are evidence,
// not discardable noise. No model or private external lookup is needed.
type Kind='interview'|'assessment';
const entities=(s:string)=>{
  const text=s.normalize('NFC').toLowerCase().replace(/\b(?:r|round)\s*[- ]?(\d+)\b/g,' round $1 ')
    .replace(/\b(first|second|third|fourth) round\b/g,(_,ordinal)=>'round '+({first:'1',second:'2',third:'3',fourth:'4'}[ordinal as 'first']??ordinal))
    .replace(/\b(tech(?:nical)? screen(?:ing)?|tech(?:nical)? interview)\b/g,' technical interview ')
    .replace(/\b(?:recruiter|recruitment|hr) screen(?:ing)?\b/g,' hr interview ')
    .replace(/\b(?:coding|online|programming) (?:test|assessment)\b|\boa\b/g,' assessment ');
  const type:Kind|undefined=/\bassessment\b/.test(text)?'assessment':/\binterview\b/.test(text)?'interview':undefined;
  const rounds=[...new Set([...text.matchAll(/\bround (\d+)\b/g)].map(x=>x[1]))];
  const stages=[...new Set(text.match(/\b(?:technical|hr|behavioral|behavioural|managerial|final|onsite)\b/g)??[])].sort();
  const generic=new Set('interview assessment meeting event appointment invitation invited scheduled schedule your with the for and round at on please confirm online coding test reminder deadline due technical video phone details confirmation regarding notification upcoming candidate team session screening screen job hiring recruitment recruiter hr behavioral behavioural managerial final onsite company corp corporation inc incorporated ltd limited pvt private llc'.split(' '));
  const tokens=new Set((text.replace(/\bround \d+\b/g,' ').match(/[\p{L}\p{N}]+/gu)??[]).filter(w=>!generic.has(w)&&(w.length>=2||/^\d+$/.test(w))));
  return {type,rounds,stages,tokens};
};
export function entityMatch(email:string,event:string,kind:Kind):'none'|'possible'|'strong'{
  const a=entities(email),b=entities(event);
  if(b.type!==kind||a.type&&a.type!==kind||a.rounds.length>1||b.rounds.length>1)return 'none';
  if(a.rounds.length&&b.rounds.length&&a.rounds[0]!==b.rounds[0])return 'none';
  if(a.stages.length&&b.stages.length&&a.stages.join()!==b.stages.join())return 'none';
  // Only equal identifying words are enough; partial overlap ("Acme" vs
  // "Acme Labs") is not proof of an identical company or appointment.
  if(!a.tokens.size||a.tokens.size!==b.tokens.size||[...a.tokens].some(x=>!b.tokens.has(x)))return 'none';
  return a.rounds.join()===b.rounds.join()&&a.stages.join()===b.stages.join()?'strong':'possible';
}
