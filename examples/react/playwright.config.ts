import { defineConfig, devices } from '@playwright/test';

const url = 'http://127.0.0.1:4179';

export default defineConfig({
  testDir: './tests',
  reporter: 'list',
  use: { baseURL: url },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Builds the app and serves that build, so each run tests the current source.
  webServer: {
    command: 'npm run build && npx vite preview --host 127.0.0.1 --port 4179 --strictPort',
    url,
    reuseExistingServer: false,
  },
});
