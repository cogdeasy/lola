// Minimal Playwright config for Electron E2E tests.
// Tests use the programmatic _electron API, so this just configures the runner.

/** @type {import('@playwright/test').PlaywrightTestConfig} */
module.exports = {
  testDir: '.',
  testMatch: '*.spec.js',
  timeout: 600_000, // 10 min — real Claude Code tasks take 1-3 min each
  retries: 0,
  use: {
    trace: 'on-first-retry',
  },
};
