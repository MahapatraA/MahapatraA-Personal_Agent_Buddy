import { describe, expect, it } from 'vitest';
import { isWakeRearm } from '../src/wake-handoff';

describe('voice-requested wake rearm', () => {
  it('recognizes the exact local command, including a Buddy prefix', () => {
    expect(isWakeRearm('Rearm Hey Buddy')).toBe(true);
    expect(isWakeRearm('Buddy, rearm hey buddy!')).toBe(true);
  });
  it('does not treat ordinary chat as permission to restart the mic', () => {
    for (const text of ['hey buddy', 'how do I rearm Hey Buddy', 'rearm hey buddy and send email', 'do not rearm hey buddy', '']) {
      expect(isWakeRearm(text)).toBe(false);
    }
  });
});
