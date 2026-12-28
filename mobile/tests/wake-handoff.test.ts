import { describe, expect, it } from 'vitest';
import { isWakeRearm, WakeHandoff, supportsDirectVoice } from '../src/wake-handoff';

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

it('does not revive a pending voice entry after leaving and returning', () => {
  const handoff = new WakeHandoff();
  const first = handoff.begin();
  expect(first()).toBe(true);
  handoff.invalidate();
  expect(first()).toBe(false);
  const second = handoff.begin();
  expect(first()).toBe(false);
  expect(second()).toBe(true);
  handoff.begin();
  expect(second()).toBe(false);
});

it('keeps direct offline voice off on Android versions with wake-only support', () => {
  expect(supportsDirectVoice(31)).toBe(false);
  expect(supportsDirectVoice(32)).toBe(false);
  expect(supportsDirectVoice(33)).toBe(true);
});
