import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts', 'tests/setup-unit.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/**/*.integration.test.ts']
  }
});
