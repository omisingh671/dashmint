import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import KpiCardWidget from '../src/components/bi/KpiCardWidget';
import { computeDatePresetRange, formatBiValue, type DashboardWidgetModel, type WidgetQueryResult } from '../src/lib/biTypes';

const widget: DashboardWidgetModel = {
  id: 'sales',
  pageId: 'sales-page',
  type: 'kpi',
  title: 'Sales',
  queryConfigJson: '{}',
  visualConfigJson: '{"format":"currency"}',
  layoutJson: '{}'
};

test('an empty KPI, a NULL value, and zero display distinct states', () => {
  function render(value: number | null | undefined) {
    const result: WidgetQueryResult = {
      data: value === undefined ? [] : [{ amount: value }],
      columns: [{ key: 'amount', name: 'orders.amount', displayName: 'Sales', type: 'decimal', function: 'SUM', role: 'metric' }],
      totalCount: value === undefined ? 0 : 1
    };
    return renderToStaticMarkup(<KpiCardWidget widget={widget} result={result} isLoading={false} />);
  }
  assert.match(render(undefined), /No data/);
  assert.match(render(null), /Unavailable/);
  assert.doesNotMatch(render(null), /\$0/);
  assert.match(render(0), /\$0/);
});

test('a decimal string beyond the safe numeric range is displayed without precision loss', () => {
  assert.equal(formatBiValue('9007199254740992.0300', 'currency'), '$9,007,199,254,740,992.03');
  assert.equal(formatBiValue('9007199254740995', 'number'), '9,007,199,254,740,995');
});

test('KPI comparison renders the rounded percentage without converting exact strings to numbers', () => {
  function render(deltaPercent: number | string | null) {
    const result: WidgetQueryResult = {
      data: [{ amount: '9007199254740992.0300' }],
      columns: [{ key: 'amount', name: 'orders.amount', displayName: 'Sales', type: 'decimal', function: 'SUM', role: 'metric' }],
      totalCount: 1,
      comparison: { previousValue: '9007199254740992.0100', currentValue: '9007199254740992.0300', deltaPercent }
    };
    return renderToStaticMarkup(<KpiCardWidget widget={widget} result={result} isLoading={false} />);
  }
  assert.match(render('9999999999999999900'), /\+9999999999999999900%/);
  assert.match(render('-9999999999999999900'), /-9999999999999999900%/);
  assert.match(render(0.1), /\+0\.1%/);
  assert.match(render(0), /0%/);
  assert.doesNotMatch(render(null), /vs prior period/);
});

test('INR currency values format in Crores with full Indian value in KPI title', () => {
  assert.equal(formatBiValue('1215274168.24', 'currency', 'INR '), 'INR 121.53 Cr');
  assert.equal(formatBiValue('1215274168.24', 'currency', 'INR ', 'full'), 'INR 1,21,52,74,168.24');
  assert.equal(formatBiValue('44020.51', 'currency', 'INR '), 'INR 44,020.51');

  const inrWidget: DashboardWidgetModel = {
    ...widget,
    visualConfigJson: '{"format":"currency","currencySymbol":"INR ","numberScale":"crore"}'
  };
  const result: WidgetQueryResult = {
    data: [{ amount: '1215274168.24' }],
    columns: [{ key: 'amount', name: 'payments.final_amount', displayName: 'Net Amount', type: 'decimal', function: 'SUM', role: 'metric', currencyCode: 'INR' }],
    totalCount: 1
  };
  const html = renderToStaticMarkup(<KpiCardWidget widget={inrWidget} result={result} isLoading={false} currencySymbol="INR" />);
  assert.match(html, /INR 121\.53 Cr/);
  assert.match(html, /title="INR 1,21,52,74,168\.24"/);
});

test('FY date preset spans April 1 to March 31', () => {
  const { from, to } = computeDatePresetRange('fy');
  assert.match(from, /^\d{4}-04-01$/);
  assert.match(to, /^\d{4}-03-31$/);
  assert.equal(Number(to.slice(0, 4)), Number(from.slice(0, 4)) + 1);
});
