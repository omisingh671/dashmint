import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(clientDir, '..');
const serverDir = path.join(rootDir, 'server');

const API_PORT = process.env.E2E_API_PORT || '5155';
const CLIENT_PORT = process.env.E2E_CLIENT_PORT || '3155';
const API_ORIGIN = `http://localhost:${API_PORT}`;
const CLIENT_ORIGIN = `http://localhost:${CLIENT_PORT}`;

async function waitForHttpOk(url, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

function terminateTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGKILL');
  }
}

async function main() {
  const forwardArgs = process.argv.slice(2);
  let serverProc;
  let clientProc;
  let exitCode = 1;

  try {
    serverProc = spawn(process.execPath, ['dist/index.js'], {
      cwd: serverDir,
      stdio: 'pipe',
      env: {
        ...process.env,
        PORT: API_PORT,
        CLIENT_URL: CLIENT_ORIGIN
      }
    });
    serverProc.stderr?.on('data', chunk => process.stderr.write(`[server] ${chunk}`));

    await waitForHttpOk(`${API_ORIGIN}/health`, 'DashMint API', 30_000);

    const nextBin = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
    clientProc = spawn(
      process.execPath,
      [nextBin, 'dev', '-p', CLIENT_PORT, '-H', 'localhost'],
      {
        cwd: clientDir,
        stdio: 'pipe',
        env: {
          ...process.env,
          NEXT_PUBLIC_API_URL: `${API_ORIGIN}/api`,
          NEXT_DIST_DIR: '.next-e2e'
        }
      }
    );
    clientProc.stderr?.on('data', chunk => process.stderr.write(`[client] ${chunk}`));

    await waitForHttpOk(`${CLIENT_ORIGIN}/login`, 'DashMint Next.js UI', 45_000);

    const playwrightBin = path.join(rootDir, 'node_modules', '@playwright', 'test', 'cli.js');
    exitCode = await new Promise(resolve => {
      const testProc = spawn(process.execPath, [playwrightBin, 'test', ...forwardArgs], {
        cwd: clientDir,
        stdio: 'inherit',
        env: {
          ...process.env,
          PLAYWRIGHT_BASE_URL: CLIENT_ORIGIN,
          E2E_API_BASE: `${API_ORIGIN}/api`
        }
      });
      testProc.on('exit', code => resolve(code ?? 1));
    });
  } finally {
    terminateTree(clientProc);
    terminateTree(serverProc);
  }

  process.exit(exitCode);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
