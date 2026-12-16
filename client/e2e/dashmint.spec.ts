import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

interface MysqlConnectionLike {
  query: (sql: string) => Promise<unknown>;
  end: () => Promise<void>;
}

interface MysqlModuleLike {
  createConnection: (config: {
    host: string;
    port: number;
    user: string;
    password: string;
    database?: string;
    multipleStatements?: boolean;
  }) => Promise<MysqlConnectionLike>;
}

const API_BASE = process.env.E2E_API_BASE || 'http://localhost:5155/api';
const SUPER_EMAIL = 'super@dashmint.com';
const SUPER_PASS = 'adminpassword';

function parseServerDatabaseUrl(): { host: string; port: number; user: string; password: string } {
  const envPath = path.resolve(process.cwd(), '../server/.env');
  const envRaw = fs.readFileSync(envPath, 'utf8');
  const match = envRaw.match(/^DATABASE_URL=(.+)$/m);
  if (!match) {
    throw new Error(`DATABASE_URL not found in ${envPath}`);
  }
  const cleanUrl = match[1].trim().replace(/^['"]|['"]$/g, '');
  const parsed = new URL(cleanUrl);
  return {
    host: parsed.hostname || 'localhost',
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password)
  };
}

async function loadMysql(): Promise<MysqlModuleLike> {
  const mysqlPath = path.resolve(process.cwd(), '../node_modules/mysql2/promise.js');
  const mod = (await import(pathToFileURL(mysqlPath).href)) as { default?: MysqlModuleLike } & MysqlModuleLike;
  return mod.default ?? mod;
}

async function browserApiPost<T>(page: Page, endpoint: string, body: unknown): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ({ url, payload }) => {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = (await res.json().catch(() => ({}))) as unknown;
      return { status: res.status, data };
    },
    { url: `${API_BASE}${endpoint}`, payload: body }
  ) as Promise<{ status: number; data: T }>;
}

async function uiLogin(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: /Sign in to Dashboard/i }).click();
}

test.describe('DashMint Live Browser E2E', () => {
  const suffix = Date.now().toString(36);
  const tempDbName = `dashmint_pw_e2e_${suffix}`;
  const tempAdminEmail = `pw.viewer.${suffix}@dashmint.com`;
  const tempAdminInitialPass = 'ViewerPass#123';
  const tempAdminRotatedPass = 'ViewerRotated#456';

  let createdDataSourceId = '';
  let createdDashboardId = '';
  let createdAdminId = '';

  test.beforeAll(async () => {
    const dbCreds = parseServerDatabaseUrl();
    const mysql = await loadMysql();
    const conn = await mysql.createConnection({
      host: dbCreds.host,
      port: dbCreds.port,
      user: dbCreds.user,
      password: dbCreds.password,
      multipleStatements: true
    });

    try {
      const rawSqlSeed = fs.readFileSync(
        path.resolve(process.cwd(), '../sample-databases/02_saas_subscription_billing.sql'),
        'utf8'
      );
      const sqlSeed = rawSqlSeed.replace(/sample_saas_billing/g, tempDbName);
      await conn.query(sqlSeed);
    } finally {
      await conn.end();
    }
  });

  test.afterAll(async () => {
    const loginRes = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: SUPER_EMAIL, password: SUPER_PASS })
    });
    const rawCookie = loginRes.headers.get('set-cookie');
    const cookieHeader = rawCookie ? rawCookie.split(';')[0] : '';

    if (cookieHeader) {
      const deleteWithCookie = (endpoint: string) =>
        fetch(`${API_BASE}${endpoint}`, {
          method: 'DELETE',
          headers: { cookie: cookieHeader }
        }).catch(() => {});

      if (createdDashboardId) await deleteWithCookie(`/dashboards/${createdDashboardId}`);
      if (createdDataSourceId) await deleteWithCookie(`/data-sources/${createdDataSourceId}`);
      if (createdAdminId) await deleteWithCookie(`/admins/${createdAdminId}`);
    }

    const dbCreds = parseServerDatabaseUrl();
    const mysql = await loadMysql();
    const conn = await mysql.createConnection({
      host: dbCreds.host,
      port: dbCreds.port,
      user: dbCreds.user,
      password: dbCreds.password
    });
    try {
      await conn.query(`DROP DATABASE IF EXISTS \`${tempDbName}\``);
    } finally {
      await conn.end();
    }
  });

  test('covers auth, audit logs page, self-service password rotation, restricted SQL UI, and dashboard views', async ({
    browser,
    page
  }) => {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    const attachGuards = (targetPage: Page) => {
      targetPage.on('pageerror', err => pageErrors.push(err.message));
      targetPage.on('response', res => {
        if (res.status() >= 500) {
          serverErrors.push(`${res.status()} ${res.url()}`);
        }
      });
    };

    attachGuards(page);

    // 1. Login validation + Super Admin sign-in
    await uiLogin(page, SUPER_EMAIL, 'wrong-password');
    await expect(page.getByText(/Invalid email or password/i)).toBeVisible();

    await page.fill('#password', SUPER_PASS);
    await page.getByRole('button', { name: /Sign in to Dashboard/i }).click();
    await expect(page).toHaveURL(/\/super-admin$/);
    await expect(page.getByText('Recent System Activity Logs')).toBeVisible();

    // 2. Super Admin Change Password modal validation (mismatch check, Esc close)
    await page.getByRole('button', { name: 'Change Password' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change Password' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: /Current Password/i }).fill(SUPER_PASS);
    await dialog.getByRole('textbox', { name: /New Password/i }).first().fill('NewPassword#123');
    await dialog.getByRole('textbox', { name: /Confirm New Password/i }).fill('Mismatch#123');
    await dialog.getByRole('button', { name: 'Update Password' }).click();
    await expect(dialog.getByText('New password and confirmation do not match.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();

    // 3. Dedicated Audit Logs page + filters + row expansion
    await page.getByRole('link', { name: 'View All Logs' }).click();
    await expect(page).toHaveURL(/\/super-admin\/audit-logs$/);
    await expect(page.getByRole('heading', { name: 'Audit Logs' })).toBeVisible();
    await page.getByPlaceholder('Email, dashboard ID, IP address...').fill(SUPER_EMAIL);
    await expect(page.locator('table tbody tr').first()).toBeVisible();
    const firstExpandBtn = page.locator('table tbody tr button[aria-expanded]').first();
    await firstExpandBtn.click();
    await expect(firstExpandBtn).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Reset' }).click();

    // 4. Create DataSource, Auto-Generate Dashboard, Assign Viewer
    const dbCreds = parseServerDatabaseUrl();
    const connectRes = await browserApiPost<{ source?: { id: string }; error?: string }>(page, '/data-sources/connect', {
      name: `PW E2E SaaS ${suffix}`,
      host: dbCreds.host,
      port: dbCreds.port,
      username: dbCreds.user,
      password: dbCreds.password,
      database: tempDbName,
      currencySymbol: 'USD'
    });
    expect(connectRes.status, JSON.stringify(connectRes.data)).toBe(201);
    createdDataSourceId = connectRes.data.source!.id;

    // Visit Data Source detail page and inspect Restricted SQL tab
    await page.goto(`/super-admin/data-sources/${createdDataSourceId}`);
    await page.getByRole('button', { name: 'Restricted SQL' }).click();
    await expect(page.getByPlaceholder('e.g. dashmint_reader')).toBeVisible();
    await expect(page.getByRole('button', { name: /Test & Save Restricted SQL Policy/i })).toBeVisible();

    // Create + Auto-generate Dashboard
    const createDashRes = await browserApiPost<{ id: string }>(page, '/dashboards', {
      name: `PW E2E Dashboard ${suffix}`,
      description: 'Playwright live E2E dashboard',
      dataSourceId: createdDataSourceId
    });
    expect(createDashRes.status).toBe(201);
    createdDashboardId = createDashRes.data.id;

    const autoGenRes = await browserApiPost<Record<string, unknown>>(page, `/dashboards/${createdDashboardId}/auto-generate`, {
      asDraft: false
    });
    expect([200, 201]).toContain(autoGenRes.status);

    // Create temp Admin viewer and assign dashboard
    const adminRes = await browserApiPost<{ id: string }>(page, '/admins', {
      email: tempAdminEmail,
      password: tempAdminInitialPass
    });
    expect(adminRes.status).toBe(201);
    createdAdminId = adminRes.data.id;

    const assignRes = await browserApiPost<Record<string, unknown>>(page, '/assignments', {
      userId: createdAdminId,
      dashboardId: createdDashboardId,
      permissionsJson: { read: true, detail: true, export: true }
    });
    expect([200, 201]).toContain(assignRes.status);

    // 5. Open live visual dashboard as Super Admin, create team-shared Saved View, verify Export PDF
    await page.goto(`/admin/dashboard/${createdDashboardId}`);
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Views' })).toBeVisible();

    await page.getByRole('button', { name: 'Views' }).click();
    await page.getByPlaceholder('Name current filters...').fill('PW Shared View');
    await page.getByLabel('Share with all dashboard viewers').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('PW Shared View', { exact: true })).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Views' }).click();
    await expect(page.getByText('PW Shared View', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Delete view PW Shared View' }).click();

    // 6. Fresh browser context for Admin viewer: login -> Change Password modal -> Sign Out -> Re-login with rotated password
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();
    attachGuards(viewerPage);

    try {
      await uiLogin(viewerPage, tempAdminEmail, tempAdminInitialPass);
      await expect(viewerPage).toHaveURL(/\/admin$/);
      await expect(viewerPage.getByText(`PW E2E Dashboard ${suffix}`)).toBeVisible();

      await viewerPage.getByRole('button', { name: 'Change Password' }).click();
      const viewerDialog = viewerPage.getByRole('dialog', { name: 'Change Password' });
      await expect(viewerDialog).toBeVisible();
      await viewerDialog.getByRole('textbox', { name: /Current Password/i }).fill(tempAdminInitialPass);
      await viewerDialog.getByRole('textbox', { name: /New Password/i }).first().fill(tempAdminRotatedPass);
      await viewerDialog.getByRole('textbox', { name: /Confirm New Password/i }).fill(tempAdminRotatedPass);
      await viewerDialog.getByRole('button', { name: 'Update Password' }).click();
      await expect(viewerDialog.getByText(/Password updated successfully/i)).toBeVisible();
      await viewerDialog.getByRole('button', { name: 'Done' }).click();

      await viewerPage.getByRole('button', { name: 'Sign Out' }).click();
      await expect(viewerPage).toHaveURL(/\/login$/);

      await uiLogin(viewerPage, tempAdminEmail, tempAdminRotatedPass);
      await expect(viewerPage).toHaveURL(/\/admin$/);
    } finally {
      await viewerContext.close();
    }

    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
