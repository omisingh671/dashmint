import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../', import.meta.url));
const env = {
  ...process.env,
  NODE_ENV: 'production',
  DATABASE_URL: 'mysql://root@127.0.0.1:1/dashmint_unused',
  JWT_SECRET: randomUUID(),
  ENCRYPTION_KEY: randomUUID()
};

function expectExit(entrypoint, overrides, message) {
  const result = spawnSync(process.execPath, [entrypoint], {
    cwd: server,
    env: { ...env, ...overrides },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
}

test('production boot rejects a missing JWT secret and a missing encryption secret', () => {
  expectExit('dist/index.js', { JWT_SECRET: '' }, /JWT_SECRET must be provisioned/);
  expectExit('dist/index.js', { ENCRYPTION_KEY: '' }, /ENCRYPTION_KEY must be provisioned/);
});

test('production cannot run the demo seed', () => {
  expectExit('dist/seed.js', {}, /demo seed is available only in development or test/);
});
