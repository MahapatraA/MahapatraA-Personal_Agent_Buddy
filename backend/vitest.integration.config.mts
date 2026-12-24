import dotenv from 'dotenv';
import { defineConfig } from 'vitest/config';

dotenv.config({ path: ['.env', '../.env'], quiet: true });
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to a dedicated integration test database.');

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false, // Shared database and dispatcher; isolate cross-file state.
    include: ['tests/**/*.integration.test.ts'],
    setupFiles: ['tests/setup.ts']
  }
});
