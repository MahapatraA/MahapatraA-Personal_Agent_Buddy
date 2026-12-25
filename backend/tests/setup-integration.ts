import { testDatabaseUrl, testRedisUrl } from './support/test-environment';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = testDatabaseUrl(process.env.TEST_DATABASE_URL);
testRedisUrl(process.env.TEST_REDIS_URL, process.env.REQUIRE_TEST_REDIS === 'true' || process.env.CI === 'true');
process.env.JWT_SECRET = 'integration-test-only-signing-secret-0123456789';
// Empty values (instead of deleting them) prevent dotenv from reintroducing live credentials.
for (const key of [
  'AI_PROVIDER', 'AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI', 'GOOGLE_TOKEN_KEY', 'CALENDAR_CLIENT_ID', 'CALENDAR_CLIENT_SECRET',
  'CALENDAR_REDIRECT_URI', 'CALENDAR_TOKEN_KEY', 'FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY',
  'FCM_TOKEN_KEY', 'EMAIL_AI_BASE_URL', 'EMAIL_AI_API_KEY', 'EMAIL_AI_MODEL', 'EMAIL_AI_CONSENT_KEY',
  'REDIS_URL', 'JOB_DISCOVERY_SOURCES', 'METRICS_TOKEN', 'WORKER_METRICS_PORT', 'TRUST_PROXY_IP'
]) process.env[key] = '';
for (const key of ['JOBS_ENABLED', 'FCM_ENABLED', 'EMAIL_AI_ENABLED', 'EMAIL_AI_POLICY_ACKNOWLEDGED']) process.env[key] = 'false';
process.env.LOG_LEVEL = 'off';

// Real HTTP is reserved for loopback test apps. Provider adapters use explicit synthetic fetchers.
const localFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    return Promise.reject(new Error('Integration tests prohibit external fetch.'));
  }
  return localFetch(input, { ...init, redirect: 'error' });
};
