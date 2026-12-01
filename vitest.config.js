import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.js'],
    // Tests of the older behaviour rotate on every refresh; the 24h rule has its own test file that restores the default.
    env: { REFRESH_ROTATE_AFTER_MS: '0' },
    // Windows CI runners are slow: the first request of a file (password hashing, cold start) can pass the 5s default.
    testTimeout: 30000,
    setupFiles: ['tests/setup/licenseIndexReady.js'],
  },
});
