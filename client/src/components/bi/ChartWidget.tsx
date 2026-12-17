'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EChartsOption, ECElementEvent } from 'echarts';
import { AlertCircle, ChevronRight, Download, Filter, ImageDown, Layers, Table2 } from 'lucide-react';
import EChartBox, { type EChartBoxHandle } from './EChartBox';
import DrillThroughDialog from './DrillThroughDialog';
import WidgetFilterInspector from './WidgetFilterInspector';
import { DEFAULT_CHART_TOKENS, readChartThemeTokens, type ChartThemeTokens } from '@/lib/theme';
import {
  DashboardWidgetModel,
  TimeGrain,
  WidgetFilter,
  WidgetQueryConfig,
  WidgetQueryResult,
  WidgetVisualConfig,
  formatBiValue,
  formatCompactNumber,
  safeParseJson
} from '@/lib/biTypes';
import { useBiFilterStore } from '@/store/biFilterStore';
import { getWidgetErrorHint } from '@/lib/biErrorHint';

function chartNumber(value: unknown): number | null {
  const number = typeof value === 'number' || (typeof value === 'string' && value.trim())
    ? Number(value)
    : NaN;
  return Number.isFinite(number) ? number : null;
}

interface ChartWidgetProps {
  widget: DashboardWidgetModel;
  result?: WidgetQueryResult;
  isLoading: boolean;
  height?: number;
  currencySymbol?: string;
  interactive?: boolean;
  dashboardId?: string;
  pageId?: string;
  canExport?: boolean;
  canReadDetail?: boolean;
  runtimeSlicers?: WidgetFilter[];
  runtimeCrossFilters?: WidgetFilter[];
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function ChartWidget({
  widget,
  result,
  isLoading,
  height = 280,
  currencySymbol: defaultCurrency = '$',
  interactive = true,
  dashboardId,
  pageId,
  canExport = false,
  canReadDetail = false,
  runtimeSlicers = [],
  runtimeCrossFilters = []
}: ChartWidgetProps) {
  const chartBoxRef = useRef<EChartBoxHandle | null>(null);
  const queryConfig = safeParseJson<WidgetQueryConfig>(widget.queryConfigJson, { baseTable: '' });
  const visual = safeParseJson<WidgetVisualConfig>(widget.visualConfigJson, {});
  const crossFilter = useBiFilterStore((s) => s.crossFilter);
  const toggleCrossFilter = useBiFilterStore((s) => s.toggleCrossFilter);
  const timeGrainOverrides = useBiFilterStore((s) => s.timeGrainOverrides);
  const setWidgetTimeGrain = useBiFilterStore((s) => s.setWidgetTimeGrain);
  const drillPaths = useBiFilterStore((s) => s.drillPaths);
  const pushDrillStep = useBiFilterStore((s) => s.pushDrillStep);
  const popDrillToLevel = useBiFilterStore((s) => s.popDrillToLevel);
  const clearDrillPath = useBiFilterStore((s) => s.clearDrillPath);

  const widgetDrillPath = drillPaths[widget.id] ?? [];
  const hierarchyLevels = queryConfig.drillHierarchy ?? [];
  const hasHierarchyDrill = interactive && !queryConfig.customSql && hierarchyLevels.length > 1;
  const startGrain = queryConfig.dimensions?.[0]?.timeGrain;
  const hasTimeDrill = interactive && !queryConfig.customSql && Boolean(startGrain && ['year', 'quarter', 'month', 'week'].includes(startGrain));
  const canDrillFurther =
    (hasHierarchyDrill && widgetDrillPath.length < hierarchyLevels.length - 1) ||
    (hasTimeDrill && widgetDrillPath.length < (startGrain === 'week' ? 1 : startGrain === 'year' ? 3 : startGrain === 'quarter' ? 2 : 1));

  const [clickMode, setClickMode] = useState<'auto' | 'crossFilter' | 'drill' | 'detail'>('auto');
  const [detailTarget, setDetailTarget] = useState<{ open: boolean; value?: string }>({ open: false });
  const [themeTokens, setThemeTokens] = useState<ChartThemeTokens>(DEFAULT_CHART_TOKENS);

  useEffect(() => {
    const sync = () => setThemeTokens(readChartThemeTokens());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const resolvedMode: 'crossFilter' | 'drill' | 'detail' =
    clickMode !== 'auto'
      ? clickMode
      : hasHierarchyDrill
        ? 'drill'
        : startGrain && startGrain !== 'none'
          ? 'drill'
          : 'crossFilter';

  const dimCol = result?.columns.find(c => c.role === 'dimension') || queryConfig.dimensions?.[0];
  const metricCols = useMemo(
    () => result?.columns.filter(c => c.role === 'metric') || [],
    [result?.columns]
  );
  const primaryDimConfig = queryConfig.dimensions?.[0];
  const canGroupTime = interactive && !queryConfig.customSql && !result?.snapshot?.fromDate && !widgetDrillPath.length &&
    primaryDimConfig?.timeGrain && primaryDimConfig.timeGrain !== 'none';

  const activeTimeGrain: TimeGrain =
    timeGrainOverrides[widget.id] || primaryDimConfig?.timeGrain || 'month';

  const code = metricCols[0]?.currencyCode;
  const currencySymbol = code ? `${code} ` : visual.currencySymbol || defaultCurrency;
  const metricFormat = code ? 'currency' : metricCols[0]?.groupedCurrency ? 'number' : visual.format || metricCols[0]?.format || 'number';

  const isSourceOfCrossFilter = crossFilter?.sourceWidgetId === widget.id;
  const rows = result?.data;
  const hasMissingValues = Boolean(rows?.some(row => metricCols.some(metric => chartNumber(row[metric.key]) === null)));
  const hasNumericValues = Boolean(rows?.some(row => metricCols.some(metric => chartNumber(row[metric.key]) !== null)));

  const option = useMemo<EChartsOption>(() => {
    const rows = result?.data || [];
    const palette = themeTokens.palette;
    const dimKey = primaryDimConfig?.key || dimCol?.key || '';
    const categories = rows.map(r => {
      const val = r[dimKey];
      return val === null || val === undefined || val === '' ? 'Unknown' : String(val);
    });

    if (widget.type === 'donut') {
      const mKey = metricCols[0]?.key || queryConfig.metrics?.[0]?.key || '';
      const pieData = rows.flatMap((r, i) => {
        const name = categories[i];
        const value = chartNumber(r[mKey]);
        if (value === null) return [];
        const isDimmed =
          isSourceOfCrossFilter && crossFilter?.value !== name;
        return [{
          name,
          value,
          displayValue: formatBiValue(r[mKey], metricFormat, currencySymbol),
          itemStyle: {
            color: palette[i % palette.length],
            opacity: isDimmed ? 0.3 : 1
          }
        }];
      });

      return {
        color: palette,
        tooltip: {
          trigger: 'item',
          renderMode: 'richText',
          backgroundColor: themeTokens.cardBg,
          borderColor: themeTokens.cardBorder,
          textStyle: { color: themeTokens.foreground },
          formatter: (params: unknown) => {
            const p = params as { name: string; data: { displayValue: string }; percent: number };
            return `${p.name}\n${p.data.displayValue} (${p.percent}%)`;
          }
        },
        legend:
          visual.showLegend !== false
            ? {
                bottom: 0,
                type: 'scroll',
                textStyle: { fontSize: 11, color: themeTokens.textMuted }
              }
            : undefined,
        series: [
          {
            name: widget.title,
            type: 'pie',
            radius: ['46%', '72%'],
            center: ['50%', visual.showLegend !== false ? '44%' : '50%'],
            avoidLabelOverlap: true,
            itemStyle: { borderRadius: 6, borderColor: themeTokens.cardBg, borderWidth: 2 },
            label: { show: false },
            data: pieData
          }
        ]
      };
    }

    const isHorizontal = widget.type === 'bar' && visual.orientation === 'horizontal';

    const series = metricCols.map((mCol, sIdx) => {
      const seriesColor = palette[sIdx % palette.length];
      const baseData = rows.map((r, idx) => {
        const val = chartNumber(r[mCol.key]) ?? '-';
        if (widget.type === 'bar' && isSourceOfCrossFilter && categories[idx] !== crossFilter?.value) {
          return { value: val, itemStyle: { opacity: 0.3 } };
        }
        return val;
      });
      const tooltip = {
        valueFormatter: (_value: unknown, index: number) =>
          formatBiValue(
            rows[index]?.[mCol.key],
            mCol.currencyCode ? 'currency' : mCol.groupedCurrency ? 'number' : visual.format || mCol.format || 'number',
            mCol.currencyCode ? `${mCol.currencyCode} ` : currencySymbol
          )
      };

      if (widget.type === 'line' || widget.type === 'area') {
        return {
          name: mCol.displayName,
          type: 'line' as const,
          smooth: true,
          symbolSize: 6,
          data: baseData,
          tooltip,
          lineStyle: { width: 2.5, color: seriesColor },
          itemStyle: { color: seriesColor },
          areaStyle:
            widget.type === 'area'
              ? {
                  color: {
                    type: 'linear' as const,
                    x: 0,
                    y: 0,
                    x2: 0,
                    y2: 1,
                    colorStops: [
                      { offset: 0, color: `${seriesColor}44` },
                      { offset: 1, color: `${seriesColor}05` }
                    ]
                  }
                }
              : undefined
        };
      }

      return {
        name: mCol.displayName,
        type: 'bar' as const,
        barMaxWidth: 36,
        data: baseData,
        tooltip,
        itemStyle: {
          color: seriesColor,
          borderRadius: isHorizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]
        }
      };
    });

    const categoryAxis = {
      type: 'category' as const,
      data: categories,
      axisLine: { lineStyle: { color: themeTokens.cardBorder } },
      axisLabel: {
        color: themeTokens.textMuted,
        fontSize: 11,
        width: 90,
        overflow: 'truncate' as const
      }
    };

    const valueAxis = {
      type: 'value' as const,
      splitLine: { lineStyle: { color: themeTokens.surfaceSubtle } },
      axisLabel: {
        color: themeTokens.textMuted,
        fontSize: 11,
        formatter: (v: number) =>
          metricFormat === 'currency'
            ? `${currencySymbol}${formatCompactNumber(v)}`
            : formatCompactNumber(v)
      }
    };

    return {
      color: palette,
      tooltip: {
        trigger: 'axis',
        backgroundColor: themeTokens.cardBg,
        borderColor: themeTokens.cardBorder,
        textStyle: { color: themeTokens.foreground },
        axisPointer: { type: widget.type === 'bar' ? 'shadow' : 'line' },
        valueFormatter: (value: unknown) => formatBiValue(value, metricFormat, currencySymbol)
      },
      legend:
        metricCols.length > 1
          ? {
              bottom: 0,
              textStyle: { fontSize: 11, color: themeTokens.textMuted }
            }
          : undefined,
      grid: {
        top: 14,
        right: 16,
        bottom: metricCols.length > 1 ? 36 : 24,
        left: 12,
        containLabel: true
      },
      xAxis: isHorizontal ? valueAxis : categoryAxis,
      yAxis: isHorizontal ? categoryAxis : valueAxis,
      series
    };
  }, [
    result,
    widget.type,
    widget.title,
    primaryDimConfig,
    dimCol,
    metricCols,
    queryConfig.metrics,
    visual.showLegend,
    visual.orientation,
    visual.format,
    metricFormat,
    currencySymbol,
    isSourceOfCrossFilter,
    crossFilter?.value,
    themeTokens
  ]);

  const handlePointClick = (params: ECElementEvent) => {
    if (!interactive || queryConfig.customSql || !primaryDimConfig) return;
    const clickedVal = params.name;
    if (!clickedVal || clickedVal === 'Unknown') return;

    if (resolvedMode === 'detail' && canReadDetail && dashboardId && pageId) {
      setDetailTarget({ open: true, value: clickedVal });
      return;
    }

    if (resolvedMode === 'drill' && canDrillFurther) {
      pushDrillStep(widget.id, {
        value: clickedVal,
        label: (dimCol && 'displayName' in dimCol ? dimCol.displayName : dimCol?.label) || primaryDimConfig.label || widget.title
      });
      return;
    }

    // Time-bucket formatted labels (e.g. "2026-06" or "2026-Q2") aren't direct column equals; cross-filter raw categorical dims
    if (primaryDimConfig.timeGrain && primaryDimConfig.timeGrain !== 'none') return;
    if (widgetDrillPath.length > 0) return;

    toggleCrossFilter({
      table: primaryDimConfig.table,
      field: primaryDimConfig.field,
      value: clickedVal,
      label: `${primaryDimConfig.label || widget.title}: ${clickedVal}`,
      sourceWidgetId: widget.id
    });
  };

  const showDetailButton = interactive && !queryConfig.customSql && canReadDetail && Boolean(dashboardId && pageId);
  const canDownloadChart = canExport && interactive && Boolean(result?.data?.length && !result?.error);

  const handleDownloadPng = () => {
    const dataUrl = chartBoxRef.current?.exportPngDataUrl();
    if (!dataUrl) return;
    const link = document.createElement('a');
    const safeName = (widget.title || 'chart').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    link.href = dataUrl;
    link.download = `${safeName}.png`;
    link.click();
  };

  const handleDownloadCsv = () => {
    if (!result?.data?.length || !result.columns?.length) return;
    const header = result.columns.map(c => escapeCsvCell(c.displayName || c.key)).join(',');
    const lines = result.data.map(row =>
      result.columns.map(c => escapeCsvCell(row[c.key])).join(',')
    );
    const csvText = [header, ...lines].join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = (widget.title || 'chart').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    link.href = url;
    link.download = `${safeName}_summary.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl p-5 shadow-sm hover:shadow-md transition-shadow h-full flex flex-col">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-black text-text-main tracking-tight truncate">{widget.title}</h3>
            {isSourceOfCrossFilter && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-accent-soft text-accent-ink border border-accent-line px-2 py-0.5 rounded-full shrink-0">
                <Filter className="h-2.5 w-2.5" /> Filtering
              </span>
            )}
            {(hasHierarchyDrill || hasTimeDrill) && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-surface-subtle text-text-muted border border-card-border px-2 py-0.5 rounded-full shrink-0">
                <Layers className="h-2.5 w-2.5" aria-hidden="true" /> Drillable
              </span>
            )}
          </div>
          {widget.subtitle && (
            <p className="text-[11px] text-text-muted truncate mt-0.5">{widget.subtitle}</p>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {(hasHierarchyDrill || hasTimeDrill || showDetailButton) && (
            <div role="group" aria-label={`Click interaction mode for ${widget.title}`} className="flex items-center gap-0.5 bg-surface-hover p-0.5 rounded-lg border border-card-border">
              {(hasHierarchyDrill || hasTimeDrill) && (
                <button
                  type="button"
                  aria-pressed={resolvedMode === 'drill'}
                  onClick={() => setClickMode('drill')}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold cursor-pointer transition-all ${
                    resolvedMode === 'drill' ? 'bg-card-bg text-accent shadow-xs' : 'text-text-muted hover:text-text-main'
                  }`}
                >
                  Drill
                </button>
              )}
              {(!primaryDimConfig?.timeGrain || primaryDimConfig.timeGrain === 'none') && widgetDrillPath.length === 0 && (
                <button
                  type="button"
                  aria-pressed={resolvedMode === 'crossFilter'}
                  onClick={() => setClickMode('crossFilter')}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold cursor-pointer transition-all ${
                    resolvedMode === 'crossFilter' ? 'bg-card-bg text-accent shadow-xs' : 'text-text-muted hover:text-text-main'
                  }`}
                >
                  Filter
                </button>
              )}
              {showDetailButton && (
                <button
                  type="button"
                  onClick={() => setDetailTarget({ open: true })}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold text-text-muted hover:text-text-main cursor-pointer"
                >
                  <Table2 className="h-3 w-3" aria-hidden="true" /> Rows<span className="sr-only"> for {widget.title}</span>
                </button>
              )}
            </div>
          )}

          {canDownloadChart && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleDownloadPng}
                title="Download chart image (PNG)"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-card-border bg-surface-subtle hover:bg-surface-hover text-[10px] font-bold text-text-main cursor-pointer"
              >
                <ImageDown className="h-3 w-3 text-accent" aria-hidden="true" />
                PNG
              </button>
              <button
                type="button"
                onClick={handleDownloadCsv}
                title="Export chart summary CSV"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-card-border bg-surface-subtle hover:bg-surface-hover text-[10px] font-bold text-text-main cursor-pointer"
              >
                <Download className="h-3 w-3 text-accent" aria-hidden="true" />
                CSV
              </button>
            </div>
          )}

          {canGroupTime && visual.allowTimeGrainToggle !== false && (
            <div className="flex items-center gap-1 bg-surface-hover p-0.5 rounded-lg border border-card-border shrink-0">
              {(['day', 'week', 'month'] as TimeGrain[]).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setWidgetTimeGrain(widget.id, g)}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold capitalize cursor-pointer transition-all ${
                    activeTimeGrain === g
                      ? 'bg-card-bg text-accent shadow-xs'
                      : 'text-text-muted hover:text-text-main'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {widgetDrillPath.length > 0 && (
        <nav aria-label={`Drill-down breadcrumb for ${widget.title}`} className="mb-2 flex flex-wrap items-center gap-1 rounded-lg border border-card-border bg-surface-subtle px-2.5 py-1 text-[11px]">
          <button
            type="button"
            onClick={() => clearDrillPath(widget.id)}
            className="font-bold text-accent hover:underline cursor-pointer"
          >
            All
          </button>
          {widgetDrillPath.map((step, idx) => (
            <React.Fragment key={`${step.value}-${idx}`}>
              <ChevronRight className="h-3 w-3 text-text-muted" aria-hidden="true" />
              <button
                type="button"
                onClick={() => popDrillToLevel(widget.id, idx + 1)}
                className="font-semibold text-text-main hover:underline cursor-pointer"
              >
                {step.value}
              </button>
            </React.Fragment>
          ))}
          <button
            type="button"
            onClick={() => clearDrillPath(widget.id)}
            className="ml-auto font-semibold text-text-muted hover:text-text-main cursor-pointer"
          >
            Reset
          </button>
        </nav>
      )}

      <div className="flex-1 min-h-0 flex items-center justify-center">
        {isLoading ? (
          <div className="w-full h-full min-h-55 flex items-center justify-center">
            <div className="h-7 w-7 animate-spin rounded-full border-3 border-accent border-t-transparent" />
          </div>
        ) : result?.error ? (() => {
          const hint = getWidgetErrorHint(result.error);
          return (
            <div className="text-center text-xs space-y-2 p-6 max-w-md mx-auto">
              <AlertCircle className="h-6 w-6 mx-auto text-danger" />
              <p className="font-medium text-danger">{result.error}</p>
              {hint && (
                <p className="rounded-lg border border-card-border bg-surface-subtle px-3 py-2 text-[11px] text-text-muted">
                  {hint}
                </p>
              )}
            </div>
          );
        })() : !result?.data || result.data.length === 0 ? (
          <div className="text-center text-xs text-text-muted py-12 font-medium">
            No data matches the current filters.
          </div>
        ) : !hasNumericValues ? (
          <div className="py-12 text-center text-xs font-medium text-text-muted">
            No numeric values available.
          </div>
        ) : (
          <EChartBox ref={chartBoxRef} option={option} height={height} onPointClick={handlePointClick} />
        )}
      </div>
      {!isLoading && !result?.error && hasNumericValues && hasMissingValues && (
        <p className="mt-2 text-xs text-text-muted">Some values are unavailable.</p>
      )}
      {!isLoading && !result?.error && result?.filterContext && (
        <div className="mt-3"><WidgetFilterInspector title={widget.title} context={result.filterContext} /></div>
      )}
      {showDetailButton && dashboardId && pageId && (
        <DrillThroughDialog
          isOpen={detailTarget.open}
          onClose={() => setDetailTarget({ open: false })}
          dashboardId={dashboardId}
          pageId={pageId}
          widgetId={widget.id}
          widgetTitle={widget.title}
          currencySymbol={currencySymbol}
          clickedValue={detailTarget.value ?? (isSourceOfCrossFilter ? crossFilter?.value : undefined)}
          drillPath={widgetDrillPath}
          runtimeSlicers={runtimeSlicers}
          runtimeCrossFilters={runtimeCrossFilters}
        />
      )}
    </div>
  );
}
