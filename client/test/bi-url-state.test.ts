import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDashboardUrlQuery, parseDashboardUrlParams } from '../src/lib/biUrlState';
import { useBiFilterStore } from '../src/store/biFilterStore';

test('buildDashboardUrlQuery omits defaults and round-trips active viewer context', () => {
  const empty = buildDashboardUrlQuery({
    pageId: 'page-1',
    defaultPageId: 'page-1',
    defaultPreset: 'all',
    dateRange: { preset: 'all', from: '', to: '' },
    dropdownSelections: {},
    crossFilter: null,
    timeGrainOverrides: {}
  });
  assert.equal(empty, '');

  const query = buildDashboardUrlQuery({
    pageId: 'page-2',
    defaultPageId: 'page-1',
    defaultPreset: 'all',
    dateRange: { preset: 'custom', from: '2026-11-01', to: '2026-11-30' },
    dropdownSelections: { sl_orders_status: ['PAID'] },
    crossFilter: {
      table: 'orders',
      field: 'status',
      value: 'PAID',
      label: 'Status: PAID',
      sourceWidgetId: 'w-donut'
    },
    timeGrainOverrides: { 'w-area': 'day' }
  });

  const parsed = parseDashboardUrlParams(new URLSearchParams(query));
  assert.equal(parsed.pageId, 'page-2');
  assert.equal(parsed.datePreset, 'custom');
  assert.equal(parsed.dateFrom, '2026-11-01');
  assert.equal(parsed.dateTo, '2026-11-30');
  assert.deepEqual(parsed.dropdownSelections, { sl_orders_status: ['PAID'] });
  assert.deepEqual(parsed.crossFilter, {
    table: 'orders',
    field: 'status',
    value: 'PAID',
    label: 'Status: PAID',
    sourceWidgetId: 'w-donut'
  });
  assert.deepEqual(parsed.timeGrainOverrides, { 'w-area': 'day' });
});

test('parseDashboardUrlParams ignores malformed JSON and invalid presets/grains', () => {
  const parsed = parseDashboardUrlParams(
    new URLSearchParams('page=p2&dr=invalid&dd={bad&cf=[1,2]&tg={"w1":"invalid","w2":"week"}')
  );
  assert.equal(parsed.pageId, 'p2');
  assert.equal(parsed.datePreset, null);
  assert.deepEqual(parsed.dropdownSelections, {});
  assert.equal(parsed.crossFilter, null);
  assert.deepEqual(parsed.timeGrainOverrides, { w2: 'week' });
});

test('hydrateForDashboard restores filters on reload and isolates another dashboard', () => {
  const store = useBiFilterStore.getState();
  store.hydrateForDashboard(
    'dash-a',
    {
      dropdownSelections: { sl_status: ['PAID'] },
      crossFilter: {
        table: 'orders',
        field: 'status',
        value: 'PAID',
        label: 'Status: PAID',
        sourceWidgetId: 'w1'
      },
      timeGrainOverrides: { w2: 'week' }
    },
    'all'
  );
  assert.equal(useBiFilterStore.getState().activeDashboardId, 'dash-a');
  assert.equal(useBiFilterStore.getState().crossFilter?.value, 'PAID');

  store.hydrateForDashboard('dash-b', {}, '30d');
  const dashB = useBiFilterStore.getState();
  assert.equal(dashB.activeDashboardId, 'dash-b');
  assert.equal(dashB.dateRange.preset, '30d');
  assert.deepEqual(dashB.dropdownSelections, {});
  assert.equal(dashB.crossFilter, null);
  assert.deepEqual(dashB.timeGrainOverrides, {});
});
