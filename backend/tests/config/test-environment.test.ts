import { describe, expect, it } from 'vitest';
import { testDatabaseUrl, testRedisUrl } from '../support/test-environment';

describe('integration infrastructure safety', () => {
  it('requires an explicit dedicated loopback database', () => {
    expect(testDatabaseUrl('postgresql://buddy:fixture@127.0.0.1:5432/buddy_test')).toContain('buddy_test');
    for (const url of [undefined, 'postgresql://localhost/buddy', 'postgresql://remote.example/buddy_test',
      'postgresql://localhost/buddy_test?host=remote.example', 'postgresql://localhost/buddy_test#x']) {
      expect(() => testDatabaseUrl(url)).toThrow(/TEST_DATABASE_URL/);
    }
  });
  it('requires Redis in CI and rejects remote or ambiguous destinations', () => {
    expect(testRedisUrl(undefined, false)).toBeUndefined();
    expect(() => testRedisUrl(undefined, true)).toThrow(/TEST_REDIS_URL/);
    expect(testRedisUrl('redis://127.0.0.1:6379/0', true)).toBe('redis://127.0.0.1:6379/0');
    for (const url of ['redis://remote.example:6379', 'redis://localhost?host=remote.example', 'https://localhost']) {
      expect(() => testRedisUrl(url, true)).toThrow(/TEST_REDIS_URL/);
    }
  });
});
