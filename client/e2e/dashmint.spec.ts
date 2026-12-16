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
  let rawUrl = process.env.DATABASE_URL?.trim();
  if (!rawUrl) {
    const envPath = path.resolve(process.cwd(), '../server/.env');
    if (!fs.existsSync(envPath)) {
      throw new Error(`DATABASE_URL not set and ${envPath} not found`);
    }
    const envRaw = fs.readFileSync(envPath, 'utf8');
    const match = envRaw.match(/^DATABASE_URL=(.+)$/m);
    if (!match) {
      throw new Error(`DATABASE_URL not found in ${envPath}`);
    }
    rawUrl = match[1].trim();
  }
  const cleanUrl = rawUrl.replace(/^['"]|['"]$/g, '');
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

async function browserApiRequest<T>(
  page: Page,
  method: 'GET' | 'POST' | 'DELETE',
  endpoint: string,
  body?: unknown
): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ({ url, reqMethod, payload }) => {
      const res = await fetch(url, {
        method: reqMethod,
        credentials: 'include',
        headers: payload !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: payload !== undefined ? JSON.stringify(payload) : undefined
      });
      const data = (await res.json().catch(() => ({}))) as unknown;
      return { status: res.status, data };
    },
    { url: `${API_BASE}${endpoint}`, reqMethod: method, payload: body }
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
  let createdReportId = '';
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

      if (createdReportId) await deleteWithCookie(`/reports/${createdReportId}`);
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

  test('covers auth, admin validation, audit logs, rulesets, restricted SQL, AI builder, AI widget editor, RLS, report CSV export, and password rotation', async ({
    browser,
    page
  }) => {
    test.setTimeout(120_000);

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

    // 2. Super Admin Change Password modal validation (mismatch check, cancel)
    await page.getByRole('button', { name: 'Change Password' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change Password' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: /Current Password/i }).fill(SUPER_PASS);
    await dialog.getByRole('textbox', { name: /^New Password/i }).fill('NewPassword#123');
    await dialog.getByRole('textbox', { name: /Confirm New Password/i }).fill('Mismatch#123');
    await dialog.getByRole('button', { name: 'Update Password' }).click();
    await expect(dialog.getByText('New password and confirmation do not match.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();

    // 3. Admin Users UI: verify weak password validation, then create temp Admin viewer
    await page.getByRole('link', { name: 'Admin Users' }).click();
    await expect(page).toHaveURL(/\/super-admin\/admins$/);
    await page.getByRole('button', { name: 'Add Admin Account' }).click();
    await page.getByPlaceholder('admin@company.com').fill(tempAdminEmail);
    await page.getByPlaceholder('••••••••').fill('short');
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page.getByText(/at least 8 characters/i)).toBeVisible();

    await page.getByPlaceholder('••••••••').fill(tempAdminInitialPass);
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page.getByText(tempAdminEmail)).toBeVisible();

    const adminsList = await browserApiRequest<Array<{ id: string; email: string }>>(page, 'GET', '/admins');
    expect(adminsList.status).toBe(200);
    createdAdminId = adminsList.data.find(a => a.email === tempAdminEmail)?.id || '';
    expect(createdAdminId).toBeTruthy();

    // 4. Dedicated Audit Logs page + filters + row expansion
    await page.getByRole('link', { name: 'Audit Logs' }).click();
    await expect(page).toHaveURL(/\/super-admin\/audit-logs$/);
    await expect(page.getByRole('heading', { name: 'Audit Logs' })).toBeVisible();
    await page.getByPlaceholder('Email, dashboard ID, IP address...').fill(SUPER_EMAIL);
    await expect(page.locator('table tbody tr').first()).toBeVisible();
    const firstExpandBtn = page.locator('table tbody tr button[aria-expanded]').first();
    await firstExpandBtn.click();
    await expect(firstExpandBtn).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Reset' }).click();

    // 5. Connect DataSource, inspect Rulesets & Restricted SQL tabs
    const dbCreds = parseServerDatabaseUrl();
    const connectRes = await browserApiRequest<{ source?: { id: string }; error?: string }>(
      page,
      'POST',
      '/data-sources/connect',
      {
        name: `PW E2E SaaS ${suffix}`,
        host: dbCreds.host,
        port: dbCreds.port,
        username: dbCreds.user,
        password: dbCreds.password,
        database: tempDbName,
        currencySymbol: 'USD'
      }
    );
    expect(connectRes.status, JSON.stringify(connectRes.data)).toBe(201);
    createdDataSourceId = connectRes.data.source!.id;

    await page.goto(`/super-admin/data-sources/${createdDataSourceId}`);
    await page.getByRole('button', { name: 'Rulesets & Recalibrate' }).click();
    await page.getByRole('button', { name: /Auto-Detect from Schema/i }).click();
    await page.getByRole('button', { name: /Save Ruleset/i }).click();
    await expect(page.getByText(/Saved|recalibrated|active-record/i).first()).toBeVisible();

    await page.getByRole('button', { name: 'Restricted SQL' }).click();
    await expect(page.getByPlaceholder('e.g. dashmint_reader')).toBeVisible();
    await expect(page.getByRole('button', { name: /Test & Save Restricted SQL Policy/i })).toBeVisible();

    // 6. Create + Auto-generate Dashboard + Subscriptions Report
    const createDashRes = await browserApiRequest<{ id: string }>(page, 'POST', '/dashboards', {
      name: `PW E2E Dashboard ${suffix}`,
      description: 'Playwright live E2E dashboard',
      dataSourceId: createdDataSourceId
    });
    expect(createDashRes.status).toBe(201);
    createdDashboardId = createDashRes.data.id;

    const autoGenRes = await browserApiRequest<Record<string, unknown>>(
      page,
      'POST',
      `/dashboards/${createdDashboardId}/auto-generate`,
      { asDraft: false }
    );
    expect([200, 201]).toContain(autoGenRes.status);

    const createReportRes = await browserApiRequest<{ id: string }>(page, 'POST', '/reports', {
      dashboardId: createdDashboardId,
      name: `PW Subscriptions RLS Report ${suffix}`,
      description: 'Playwright RLS + CSV report',
      baseTable: 'subscriptions',
      columnsJson: [
        { table: 'subscriptions', field: 'id' },
        { table: 'subscriptions', field: 'status' },
        { table: 'subscriptions', field: 'mrr_amount' },
        { table: 'subscriptions', field: 'currency_code' }
      ],
      joinsJson: [],
      filtersJson: [],
      defaultSortColumn: 'subscriptions.id',
      defaultSortOrder: 'ASC'
    });
    expect(createReportRes.status, JSON.stringify(createReportRes.data)).toBe(201);
    createdReportId = createReportRes.data.id;

    // 7. Configure Access, Row-Level Security (RLS) Filter, and Report Permissions via AccessTab UI
    await page.goto(`/super-admin/dashboards/${createdDashboardId}/access`);
    await expect(page.getByText(tempAdminEmail).first()).toBeVisible();

    const viewChartsCheckbox = page.getByLabel(`View Charts for ${tempAdminEmail}`);
    await viewChartsCheckbox.click();
    await expect(viewChartsCheckbox).toBeChecked();

    const detailCheckbox = page.getByLabel(`Browse Tables and Detail for ${tempAdminEmail}`);
    await detailCheckbox.click();
    await expect(detailCheckbox).toBeChecked();

    const exportCsvCheckbox = page.getByLabel(`Export CSV for ${tempAdminEmail}`);
    await exportCsvCheckbox.click();
    await expect(exportCsvCheckbox).toBeChecked();

    await page.getByRole('button', { name: /Data Filters/i }).click();
    await page.getByLabel('RLS table').selectOption('subscriptions');
    await page.getByLabel('RLS field').selectOption('status');
    await page.getByLabel('RLS operator').selectOption('equals');
    await page.getByLabel('RLS value').fill('ACTIVE');
    await page.getByRole('button', { name: 'Add Rule' }).click();
    await expect(page.getByText('subscriptions.status is ACTIVE')).toBeVisible();

    const reportSection = page.locator('div.p-4').filter({ hasText: `PW Subscriptions RLS Report ${suffix}` }).last();
    const reportAssignCheckbox = reportSection.getByLabel(tempAdminEmail, { exact: true });
    await reportAssignCheckbox.click();
    await expect(reportAssignCheckbox).toBeChecked();
    const reportExportCheckbox = reportSection.getByLabel('Export', { exact: true });
    await reportExportCheckbox.click();
    await expect(reportExportCheckbox).toBeChecked();

    // 8. Live Dashboard Canvas: AI Builder + AI Widget Editor + Saved Views + Export PDF
    await page.goto(`/admin/dashboard/${createdDashboardId}`);
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeEnabled();

    await page.getByPlaceholder(/Ask in plain English|Ask a question/i).fill('Total active subscriptions');
    await page.getByRole('button', { name: 'Ask AI' }).click();
    await expect(page.getByText('Live AI Preview')).toBeVisible();
    await page.getByRole('button', { name: 'Pin to This Page' }).click();
    await expect(page.getByText(/Pinned .* to this page/i)).toBeVisible();

    await page.getByRole('button', { name: 'Edit Dashboard' }).click();
    await expect(page.getByText(/Edit Mode Active/i)).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
    await expect(page.getByText('AI Widget Assistant')).toBeVisible();
    await expect(page.getByRole('button', { name: /SQL & Advanced/i })).toHaveAttribute('aria-expanded', 'false');
    const widgetAiInput = page.getByLabel('AI widget edit instruction');
    await widgetAiInput.fill('Switch to KPI');
    await widgetAiInput.locator('..').getByRole('button', { name: /Ask AI/i }).click();
    await expect(page.getByText(/Validated \(/i)).toBeVisible();
    await page.getByRole('button', { name: 'Save widget' }).click();
    await expect(page.getByText('AI Widget Assistant')).not.toBeVisible();

    await page.getByRole('button', { name: 'Views' }).click();
    await page.getByPlaceholder('Name current filters...').fill('PW Shared View');
    await page.getByLabel('Share with all dashboard viewers').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('PW Shared View', { exact: true })).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Views' }).click();
    await expect(page.getByText('PW Shared View', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Delete view PW Shared View' }).click();

    // Super Admin sees unfiltered report (6 rows including PAST_DUE and CANCELLED)
    await page.goto(`/admin/dashboard/${createdDashboardId}/report/${createdReportId}`);
    await expect(page.locator('table tbody tr')).toHaveCount(6);
    await expect(page.locator('table tbody')).toContainText('PAST_DUE');

    // 9. Fresh Admin viewer context: verify RLS report rows + CSV export + Password Rotation
    const viewerContext = await browser.newContext({ acceptDownloads: true });
    const viewerPage = await viewerContext.newPage();
    attachGuards(viewerPage);

    try {
      await uiLogin(viewerPage, tempAdminEmail, tempAdminInitialPass);
      await expect(viewerPage).toHaveURL(/\/admin$/);
      await expect(viewerPage.getByText('Viewer', { exact: true }).first()).toBeVisible();
      await expect(viewerPage.getByText(`PW E2E Dashboard ${suffix}`)).toBeVisible();

      await viewerPage.goto(`/admin/dashboard/${createdDashboardId}`);
      await expect(viewerPage.getByText('Analytics Dashboard')).toBeVisible();
      await expect(viewerPage.getByText(tempDbName)).toHaveCount(0);

      // Admin viewer sees strictly RLS-filtered report (3 ACTIVE rows, zero PAST_DUE/CANCELLED)
      await viewerPage.goto(`/admin/dashboard/${createdDashboardId}/report/${createdReportId}`);
      await expect(viewerPage.locator('table tbody tr')).toHaveCount(3);
      await expect(viewerPage.locator('table tbody')).toContainText('ACTIVE');
      await expect(viewerPage.locator('table tbody')).not.toContainText('PAST_DUE');
      await expect(viewerPage.locator('table tbody')).not.toContainText('CANCELLED');

      const [download] = await Promise.all([
        viewerPage.waitForEvent('download'),
        viewerPage.getByRole('button', { name: 'Export CSV' }).click()
      ]);
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();
      const csvText = fs.readFileSync(downloadPath!, 'utf8');
      expect(csvText).toContain('ACTIVE');
      expect(csvText).not.toContain('PAST_DUE');
      expect(csvText).not.toContain('TRIALING');
      expect(csvText).not.toContain('CANCELLED');

      // Rotate password inside Admin portal WorkspaceShell
      await viewerPage.getByRole('button', { name: 'Change Password' }).click();
      const viewerDialog = viewerPage.getByRole('dialog', { name: 'Change Password' });
      await expect(viewerDialog).toBeVisible();
      await viewerDialog.getByRole('textbox', { name: /Current Password/i }).fill(tempAdminInitialPass);
      await viewerDialog.getByRole('textbox', { name: /^New Password/i }).fill(tempAdminRotatedPass);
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
