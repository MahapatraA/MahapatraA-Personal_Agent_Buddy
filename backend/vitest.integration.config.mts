import { defineConfig } from 'vitest/config';
import { testDatabaseUrl, testRedisUrl } from './tests/support/test-environment';

// Never fall back to .env or a development/production DATABASE_URL.
process.env.DATABASE_URL = testDatabaseUrl(process.env.TEST_DATABASE_URL);
testRedisUrl(process.env.TEST_REDIS_URL, process.env.REQUIRE_TEST_REDIS === 'true' || process.env.CI === 'true');

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false, // Shared dedicated database and dispatcher; isolate cross-file state.
    include: ['tests/**/*.integration.test.ts'],
    setupFiles: ['tests/setup-integration.ts']
  }
});
