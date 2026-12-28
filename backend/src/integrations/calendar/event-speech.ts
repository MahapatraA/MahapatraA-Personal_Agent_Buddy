const small = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const tens = ['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
function spokenNumber(value: string): number | null {
  const words = value.toLowerCase().replace(/-/g, ' ').split(/\s+/);
  if (words.length === 1 && small.includes(words[0])) return small.indexOf(words[0]);
  const ten = tens.indexOf(words[0]);
  if (ten >= 2 && (words.length === 1 || (words.length === 2 && small.indexOf(words[1]) > 0 && small.indexOf(words[1]) < 10)))
    return ten * 10 + (words.length === 2 ? small.indexOf(words[1]) : 0);
  return null;
}
export function normalizeEventSpeech(text: string): string {
  const number = '(?:' + [...small, ...tens.filter(Boolean)].join('|') + ')(?:[ -](?:' + small.slice(1,10).join('|') + '))?';
  const hour = '(?:' + small.slice(1,13).join('|') + ')';
  return text
    .replace(/\s+and remind me /i, ' remind me ')
    .replace(/\b([ap])\s*\.?\s*m\.?(?=\s|,|$)/gi, '$1m')
    .replace(new RegExp('(?:^|\\bat )(' + hour + ') (' + number + ') (am|pm)\\b', 'gi'), (all, hourWord, minuteWord, period) => {
      const h = spokenNumber(hourWord), m = spokenNumber(minuteWord);
      return h === null || m === null || m > 59 ? all : 'at ' + h + ':' + String(m).padStart(2, '0') + ' ' + period;
    })
    .replace(new RegExp('(^|\\bat) ?(' + number + ') (am|pm)\\b', 'gi'), (all, prefix, value, period) => {
      const n = spokenNumber(value); return n === null ? all : (prefix || 'at') + ' ' + n + ' ' + period;
    })
    .replace(new RegExp('\\b(' + number + ') (minutes?|mins?|hours?|hrs?)\\b', 'gi'), (all, value, unit) => {
      const n = spokenNumber(value); return n === null ? all : n + ' ' + unit;
    });
}
