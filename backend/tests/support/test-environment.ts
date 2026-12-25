const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const parse = (value: string | undefined, label: string) => {
  if (!value) throw new Error('Set ' + label + ' explicitly for test infrastructure.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid ' + label + '.'); }
  if (!loopback.has(url.hostname) || url.search || url.hash) throw new Error(label + ' must target loopback without query or fragment.');
  return url;
};
export function testDatabaseUrl(value: string | undefined): string {
  const url = parse(value, 'TEST_DATABASE_URL');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[A-Za-z0-9_]+_test$/.test(url.pathname)) {
    throw new Error('TEST_DATABASE_URL must name a dedicated PostgreSQL database ending in _test.');
  }
  return value!;
}
export function testRedisUrl(value: string | undefined, required: boolean): string | undefined {
  if (!value && !required) return undefined;
  const url = parse(value, 'TEST_REDIS_URL');
  if (url.protocol !== 'redis:' || !/^\/?\d*$/.test(url.pathname)) throw new Error('TEST_REDIS_URL must be a local Redis URL.');
  return value!;
}
