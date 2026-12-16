import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, defineConfig } from '@playwright/test';

function resolveChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  const defaultExec = chromium.executablePath();
  if (defaultExec && fs.existsSync(defaultExec)) {
    return defaultExec;
  }

  const cacheDir =
    process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright')
      : path.join(os.homedir(), '.cache', 'ms-playwright');

  if (fs.existsSync(cacheDir)) {
    const entries = fs
      .readdirSync(cacheDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith('chromium-'))
      .sort((a, b) => b.name.localeCompare(a.name));

    for (const entry of entries) {
      const candidate =
        process.platform === 'win32'
          ? path.join(cacheDir, entry.name, 'chrome-win64', 'chrome.exe')
          : path.join(cacheDir, entry.name, 'chrome-linux', 'chrome');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  const systemCandidates =
    process.platform === 'win32'
      ? [
          'C:/Program Files/Google/Chrome/Application/chrome.exe',
          'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  return systemCandidates.find(candidate => fs.existsSync(candidate));
}

const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000
  },
  reporter: [['list']],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3155',
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: executablePath ? { executablePath } : undefined
  }
});
