import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDashboardHistoryState, buildDashboardUrlQuery, parseDashboardUrlParams, readDashboardHistoryFilters } from '../src/lib/biUrlState';
import { useBiFilterStore } from '../src/store/biFilterStore';

test('buildDashboardUrlQuery omits defaults and round-trips active viewer context', () => {
  const empty = buildDashboardUrlQuery({
    pageId: 'page-1',
    defaultPageId: 'page-1',
    defaultPreset: 'all',
    dateRange: { preset: 'all', from: '', to: '' },
    timeGrainOverrides: {}
  });
  assert.equal(empty, '');

  const privateFilterKey = 'a'.repeat(32);
  const query = buildDashboardUrlQuery({
    pageId: 'page-2',
    defaultPageId: 'page-1',
    defaultPreset: 'all',
    dateRange: { preset: 'custom', from: '2026-11-01', to: '2026-11-30' },
    privateFilterKey,
    timeGrainOverrides: { 'w-area': 'day' }
  });

  const parsed = parseDashboardUrlParams(new URLSearchParams(query));
  assert.equal(parsed.pageId, 'page-2');
  assert.equal(parsed.datePreset, 'custom');
  assert.equal(parsed.dateFrom, '2026-11-01');
  assert.equal(parsed.dateTo, '2026-11-30');
  assert.equal(parsed.privateFilterKey, privateFilterKey);
  assert.equal(new URLSearchParams(query).has('dd'), false);
  assert.equal(new URLSearchParams(query).has('cf'), false);
  assert.deepEqual(parsed.timeGrainOverrides, { 'w-area': 'day' });
});

test('parseDashboardUrlParams ignores malformed JSON and invalid presets/grains', () => {
  const parsed = parseDashboardUrlParams(
    new URLSearchParams('page=p2&dr=invalid&dd={"status":["PAID"]}&cf=[1,2]&tg={"w1":"year","w2":"week"}&from=2026-02-30&view=invalid')
  );
  assert.equal(parsed.pageId, 'p2');
  assert.equal(parsed.datePreset, null);
  assert.equal(parsed.dateFrom, '');
  assert.equal(parsed.privateFilterKey, undefined);
  assert.equal('dropdownSelections' in parsed, false);
  assert.equal('crossFilter' in parsed, false);
  assert.deepEqual(parsed.timeGrainOverrides, { w2: 'week' });
});

test('private values belong to a matching browser entry, account, and dashboard', () => {
  const firstKey = 'a'.repeat(32);
  const secondKey = 'b'.repeat(32);
  const scope = 'account-one:dashboard-one';
  const first = { dropdownSelections: { status: ['PAID'] }, crossFilter: null };
  const second = { dropdownSelections: { status: ['VOID'] }, crossFilter: null };
  const backEntry = JSON.parse(JSON.stringify(buildDashboardHistoryState(scope, firstKey, first)));
  const forwardEntry = buildDashboardHistoryState(scope, secondKey, second);
  assert.deepEqual(readDashboardHistoryFilters(backEntry, scope, firstKey), first);
  assert.deepEqual(readDashboardHistoryFilters(forwardEntry, scope, secondKey), second);
  assert.equal(readDashboardHistoryFilters(forwardEntry, scope, firstKey), undefined);
  assert.equal(readDashboardHistoryFilters(backEntry, 'account-two:dashboard-one', firstKey), undefined);
  assert.equal(readDashboardHistoryFilters(backEntry, 'account-one:dashboard-two', firstKey), undefined);
  assert.equal(readDashboardHistoryFilters(null, scope, firstKey), undefined);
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
