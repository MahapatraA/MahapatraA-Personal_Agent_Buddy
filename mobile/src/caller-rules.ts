// Only controls Buddy's foreground spoken alerts. Never controls Android ringing,
// call screening responses, answering, rejection, notifications or call history.
export type AnnouncementMode = 'name' | 'generic' | 'off';
export type CallerRule = { label: string; mode: AnnouncementMode; priority: boolean };
export type CallerRules = {
  identified: AnnouncementMode;
  unidentified: 'generic' | 'off';
  quiet: { start: string; end: string } | null;
  overrides: CallerRule[];
};

export const MAX_CALLER_RULES = 20;
export function defaultCallerRules(): CallerRules {
  return { identified: 'name', unidentified: 'generic', quiet: null, overrides: [] };
}
export function validCallerLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 80 &&
    value.trim() === value && /^[\p{L}\p{M} .’'_-]+$/u.test(value) && /\p{L}/u.test(value);
}
// Matching is an exact contact display-label match, not identity verification.
function key(label: string) { return label.normalize('NFC').toLowerCase(); }
export function clockMinutes(value: unknown): number | null {
  if (typeof value !== 'string' || value.length !== 5 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
function isMode(value: unknown): value is AnnouncementMode {
  return value === 'name' || value === 'generic' || value === 'off';
}
export function validatedCallerRules(input: unknown): CallerRules | null {
  if (!input || typeof input !== 'object') return null;
  const data = input as Partial<CallerRules>;
  if (!isMode(data.identified) || (data.unidentified !== 'generic' && data.unidentified !== 'off') ||
      !Array.isArray(data.overrides) || data.overrides.length > MAX_CALLER_RULES) return null;
  let quiet: CallerRules['quiet'] = null;
  if (data.quiet !== null) {
    if (!data.quiet || typeof data.quiet !== 'object') return null;
    const start = clockMinutes(data.quiet.start), end = clockMinutes(data.quiet.end);
    if (start === null || end === null || start === end) return null;
    quiet = { start: data.quiet.start, end: data.quiet.end };
  }
  const labels = new Set<string>();
  const overrides: CallerRule[] = [];
  for (const rule of data.overrides) {
    if (!rule || typeof rule !== 'object' || !validCallerLabel(rule.label) || !isMode(rule.mode) ||
        typeof rule.priority !== 'boolean' || (rule.priority && rule.mode === 'off')) return null;
    const normalized = key(rule.label);
    if (labels.has(normalized)) return null;
    labels.add(normalized);
    overrides.push({ label: rule.label, mode: rule.mode, priority: rule.priority });
  }
  return { identified: data.identified, unidentified: data.unidentified, quiet, overrides };
}
export function isQuietAt(quiet: CallerRules['quiet'], minute: number): boolean {
  if (!quiet) return false;
  const start = clockMinutes(quiet.start), end = clockMinutes(quiet.end);
  if (start === null || end === null || start === end) return true;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}
export type RuleDecision = { text: string | null; reason: 'invalid' | 'quiet' | 'override' | 'identified' | 'unidentified' };
export function evaluateCallerRules(input: unknown, label: string | null, minute: number): RuleDecision {
  const rules = validatedCallerRules(input);
  if (!rules || (label !== null && !validCallerLabel(label)) ||
      !Number.isInteger(minute) || minute < 0 || minute >= 1440) return { text: null, reason: 'invalid' };
  const override = label === null ? undefined : rules.overrides.find(rule => key(rule.label) === key(label));
  if (isQuietAt(rules.quiet, minute) && !override?.priority) return { text: null, reason: 'quiet' };
  const mode = override?.mode ?? (label === null ? rules.unidentified : rules.identified);
  const reason = override ? 'override' : label === null ? 'unidentified' : 'identified';
  if (mode === 'off') return { text: null, reason };
  if (mode === 'name' && label !== null) return { text: 'Incoming call from ' + label + '.', reason };
  // Generic identified alerts should not expose a name, even in an override.
  return { text: label === null ? 'Incoming call from an unidentified caller.' : 'Incoming call.', reason };
}
