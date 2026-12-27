import { describe, expect, it } from 'vitest';
import { clockMinutes, defaultCallerRules, evaluateCallerRules, isQuietAt, validatedCallerRules } from '../src/caller-rules';

describe('local caller announcement rules', () => {
  it('preserves defaults without exposing an unidentified number', () => {
    expect(evaluateCallerRules(defaultCallerRules(), 'Mom', 720).text).toBe('Incoming call from Mom.');
    expect(evaluateCallerRules(defaultCallerRules(), null, 720).text).toBe('Incoming call from an unidentified caller.');
  });
  it('can mask identified names and suppress unidentified callers independently', () => {
    const rules = { ...defaultCallerRules(), identified: 'generic', unidentified: 'off' };
    expect(evaluateCallerRules(rules, 'Mom', 720).text).toBe('Incoming call.');
    expect(evaluateCallerRules(rules, null, 720).text).toBeNull();
  });
  it('matches normalized exact labels, not substrings or caller guesses', () => {
    const rules = { ...defaultCallerRules(), identified: 'off', overrides: [{ label: 'José', mode: 'name', priority: false }] };
    expect(evaluateCallerRules(rules, 'JOSE\u0301', 720).reason).toBe('override');
    expect(evaluateCallerRules(rules, 'Jose', 720).text).toBeNull();
    expect(evaluateCallerRules(rules, 'José Jr', 720).text).toBeNull();
  });
  it('supports quiet hours spanning midnight and half-open boundaries', () => {
    const quiet = { start: '22:00', end: '08:00' };
    for (const minute of [1320, 1439, 0, 479]) expect(isQuietAt(quiet, minute)).toBe(true);
    for (const minute of [480, 720, 1319]) expect(isQuietAt(quiet, minute)).toBe(false);
    expect(isQuietAt({ start: '12:00', end: '14:00' }, 720)).toBe(true);
    expect(isQuietAt({ start: '12:00', end: '14:00' }, 840)).toBe(false);
  });
  it('allows only explicitly marked priority labels through Buddy quiet hours', () => {
    const rules = { ...defaultCallerRules(), quiet: { start: '22:00', end: '08:00' }, overrides: [
      { label: 'Mom', mode: 'generic', priority: true }, { label: 'Dad', mode: 'name', priority: false }
    ] };
    expect(evaluateCallerRules(rules, 'Mom', 60).text).toBe('Incoming call.');
    expect(evaluateCallerRules(rules, 'Dad', 60).reason).toBe('quiet');
    expect(evaluateCallerRules(rules, 'Mom Work', 60).text).toBeNull();
    expect(evaluateCallerRules(rules, null, 60).text).toBeNull();
  });
  it('can suppress one contact while leaving defaults alone', () => {
    const rules = { ...defaultCallerRules(), overrides: [{ label: 'Test Contact', mode: 'off', priority: false }] };
    expect(evaluateCallerRules(rules, 'test contact', 60).text).toBeNull();
    expect(evaluateCallerRules(rules, 'Other Contact', 60).text).toBe('Incoming call from Other Contact.');
  });
  it('rejects invalid time, rule mode, number-like labels and conflicting rules', () => {
    const d = defaultCallerRules();
    for (const time of ['24:00', '9:00', '12:60', '12:00\n', '']) expect(clockMinutes(time)).toBeNull();
    expect(clockMinutes('00:00')).toBe(0);
    const rule = { label: 'Mom', mode: 'name', priority: false };
    for (const invalid of [
      { ...d, quiet: { start: '08:00', end: '08:00' } },
      { ...d, identified: 'reject' }, { ...d, unidentified: 'name' },
      { ...d, overrides: [rule, { ...rule, label: 'MOM' }] },
      { ...d, overrides: [{ ...rule, label: '+919000000000' }] },
      { ...d, overrides: [{ ...rule, mode: 'off', priority: true }] },
      { ...d, overrides: Array.from({ length: 21 }, () => rule) },
      { ...d, overrides: [null] }, { ...d, quiet: undefined }
    ]) expect(validatedCallerRules(invalid)).toBeNull();
    expect(evaluateCallerRules(d, 'Mom 123', 10).text).toBeNull();
    expect(evaluateCallerRules(d, 'Mom', 1440).text).toBeNull();
  });
  it('copies input and output, preventing mutation of validated rules', () => {
    const source = defaultCallerRules();
    source.overrides.push({ label: 'Mom', mode: 'name', priority: true });
    const validated = validatedCallerRules(source)!;
    source.overrides[0].mode = 'off';
    expect(validated.overrides[0].mode).toBe('name');
  });
});
