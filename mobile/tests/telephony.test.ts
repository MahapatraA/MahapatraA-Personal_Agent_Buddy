import { describe, expect, it } from 'vitest';
import { isDialNumber, parseContactCommand, validContactName, validatedContacts } from '../src/telephony';

describe('device contact commands', () => {
  it('recognizes explicit typed and dictated commands with exact names', () => {
    for (const input of ['Buddy, call Mom.', 'call Mom', 'Hey Buddy dial contact Mom', 'BUDDY CALL Mom', 'Please call Mom', 'Hey Buddy, could you please call Mom', 'Buddy make a call to Mom']) {
      expect(parseContactCommand(input)).toEqual({ kind: 'contact', name: 'Mom' });
    }
    expect(parseContactCommand('Buddy call Anish Mahapatra')).toEqual({ kind: 'contact', name: 'Anish Mahapatra' });
    expect(parseContactCommand('call মিঠু')).toEqual({ kind: 'contact', name: 'মিঠু' });
  });

  it('leaves questions for chat, rejects malformed commands locally', () => {
    for (const input of ['How do I call Mom?', 'What is a function call?', 'Summarize my calls', 'Tell me how to dial']) {
      expect(parseContactCommand(input)).toEqual({ kind: 'chat' });
    }
    for (const input of ['Buddy, call', 'call me', 'call a function', 'call 123456789', 'call Mom; dial Dad', 'Call Mom and show my calendar', 'Please call Mom then dial Dad', 'call Mom\nnow', 'call Mom?', 'call https://example.com']) {
      expect(parseContactCommand(input)).toEqual({ kind: 'invalid' });
    }
    expect(validContactName('a'.repeat(81))).toBe(false);
    expect(validContactName('Mom\n')).toBe(false);
  });

  it('accepts ordinary numbers only and forbids control sequences and URI injection', () => {
    expect(isDialNumber('+919000000000')).toBe(true);
    expect(isDialNumber('5551234567')).toBe(true);
    for (const input of ['*123#', '555,123', 'tel:123', '+12+34', '555123;ext=1', '123\n', ' 123', '1'.repeat(16), null]) {
      expect(isDialNumber(input)).toBe(false);
    }
  });

  it('preserves multiple distinct numbers for manual selection and rejects unexpected records', () => {
    const one = { name: 'Mom', number: '+919000000000' };
    const two = { name: 'MOM', number: '5551234567' };
    expect(validatedContacts([one, two, one], 'mom')).toEqual([one, two]);
    expect(validatedContacts([], 'mom')).toEqual([]);
    expect(validatedContacts([{ ...one, name: 'Café' }], 'Café')).toEqual([{ ...one, name: 'Café' }]);
    expect(() => validatedContacts([{ ...one, name: 'Café' }], 'Cafe')).toThrow();
    expect(() => validatedContacts([{ ...one, name: 'Other' }], 'mom')).toThrow();
    expect(() => validatedContacts([{ ...one, number: '*123#' }], 'mom')).toThrow();
    expect(() => validatedContacts(Array(51).fill(one), 'mom')).toThrow();
  });
});
