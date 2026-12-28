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
    .replace(/(\b(?:minutes?|mins?|hours?|hrs?) )(?:(?:earlier|prior)|before (?:it|the event) starts)$/i, '$1before')
    .replace(/\bthe day after tomorrow\b/gi, 'day after tomorrow')
    .replace(/\b(?:at the time of (?:the )?event|at (?:the )?(?:event )?start time|when (?:the )?event starts)$/i, '0 minutes before')
    .replace(/\bone and a half hours?\b/gi, '90 minutes')
    .replace(/\ban hour and a half\b/gi, '90 minutes')
    .replace(/\bhalf an hour\b/gi, '30 minutes')
    .replace(/\b(?:a|one) quarter of an hour\b/gi, '15 minutes')
    .replace(/\ban hour\b/gi, '60 minutes')
    .replace(/\bin (?:a|one) (day|week)\b/gi, 'in 1 $1')
    .replace(/(^|\bat )(noon|midnight)(?=$|[ ,])/gi, (_all, prefix, value) => prefix + (value.toLowerCase() === 'noon' ? '12 pm' : '12 am'))
    .replace(new RegExp('(^|\\bat )((?:' + hour + '|\\d{1,2})(?::\\d{2}| ' + number + ')?) in (?:the )?(morning|afternoon|evening)\\b', 'gi'),
      (_all, prefix, value, period) => prefix + value + ' ' + (period.toLowerCase() === 'morning' ? 'am' : 'pm'))
    .replace(new RegExp('(^|\\bat )(half past|quarter past|quarter to|a quarter past|a quarter to) (' + hour + '|\\d{1,2}) (am|pm)\\b', 'gi'), (all, prefix, phrase, value, period) => {
      const h = /^\d+$/.test(value) ? Number(value) : spokenNumber(value);
      if (h === null || h < 1 || h > 12) return all;
      const minutes = (h % 12 + (period.toLowerCase() === 'pm' ? 12 : 0)) * 60 +
        (/to$/i.test(phrase) ? -15 : /half/i.test(phrase) ? 30 : 15);
      if (minutes < 0) return all; // quarter to midnight needs an explicit date and time
      const clock = minutes % 1440;
      return prefix + String(Math.floor(clock / 60)).padStart(2, '0') + ':' + String(clock % 60).padStart(2, '0');
    })
    .replace(/\b([ap])\s*\.?\s*m\.?(?=\s|,|$)/gi, '$1m')
    .replace(new RegExp('(?:^|\\bat )(' + hour + ') (' + number + ') (am|pm)\\b', 'gi'), (all, hourWord, minuteWord, period) => {
      const h = spokenNumber(hourWord), m = spokenNumber(minuteWord);
      return h === null || m === null || m > 59 ? all : 'at ' + h + ':' + String(m).padStart(2, '0') + ' ' + period;
    })
    .replace(new RegExp('(^|\\bat) ?(' + number + ') (am|pm)\\b', 'gi'), (all, prefix, value, period) => {
      const n = spokenNumber(value); return n === null ? all : (prefix || 'at') + ' ' + n + ' ' + period;
    })
    .replace(new RegExp('(^|\\bat )(' + hour + ')(?=$|[, ]+(?:for |(?:and )?remind me(?: |$)|today\\b|tomorrow\\b|on ))', 'gi'), (_all, prefix, value) =>
      prefix + (spokenNumber(value) ?? value))
    .replace(new RegExp('\\b(' + number + ') (minutes?|mins?|hours?|hrs?|days?|weeks?)\\b', 'gi'), (all, value, unit) => {
      const n = spokenNumber(value); return n === null ? all : n + ' ' + unit;
    });
}
