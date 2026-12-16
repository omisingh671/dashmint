'use client';

import React from 'react';
import { TrendingUp, TrendingDown, Minus, AlertCircle } from 'lucide-react';
import WidgetFilterInspector from './WidgetFilterInspector';
import {
  DashboardWidgetModel,
  WidgetQueryResult,
  WidgetVisualConfig,
  formatBiValue,
  safeParseJson
} from '@/lib/biTypes';
import { getWidgetErrorHint } from '@/lib/biErrorHint';

interface KpiCardWidgetProps {
  widget: DashboardWidgetModel;
  result?: WidgetQueryResult;
  isLoading: boolean;
  currencySymbol?: string;
}

export default function KpiCardWidget({ widget, result, isLoading, currencySymbol = '$' }: KpiCardWidgetProps) {
  const visual = safeParseJson<WidgetVisualConfig>(widget.visualConfigJson, {});
  const primaryMetricCol = result?.columns.find(c => c.role === 'metric') || result?.columns[0];
  const rawValue = primaryMetricCol ? result?.data?.[0]?.[primaryMetricCol.key] : null;
  const code = primaryMetricCol?.currencyCode;
  const format = code ? 'currency' : visual.format || primaryMetricCol?.format || 'number';
  const prefix = code ? `${code} ` : visual.currencySymbol || currencySymbol;
  const formattedValue = result?.data.length === 0 ? 'No data'
    : rawValue == null ? 'Unavailable'
    : formatBiValue(rawValue, format, prefix, visual.numberScale);
  const fullTitleValue = result?.data.length === 0 ? 'No data'
    : rawValue == null ? 'Unavailable'
    : formatBiValue(rawValue, format, prefix, 'full');
  const delta = result?.comparison?.deltaPercent ?? null;
  const deltaText = delta === null ? null : String(delta);

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl p-5 shadow-sm hover:shadow-md transition-shadow h-full flex flex-col justify-between">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-text-muted truncate" title={widget.title}>
            {widget.title}
          </p>
          {widget.subtitle && (
            <p className="text-[11px] text-text-muted truncate mt-0.5">{widget.subtitle}</p>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="mt-4 space-y-2 animate-pulse">
          <div className="h-9 w-32 bg-surface-hover rounded-lg" />
          <div className="h-4 w-24 bg-surface-hover rounded" />
        </div>
      ) : result?.error ? (() => {
        const hint = getWidgetErrorHint(result.error);
        return (
          <div className="mt-4 space-y-1.5 text-xs">
            <div className="flex items-start gap-1.5 text-danger font-medium">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{result.error}</span>
            </div>
            {hint && (
              <p className="rounded-lg bg-surface-subtle px-2.5 py-1.5 text-[11px] text-text-muted">
                {hint}
              </p>
            )}
          </div>
        );
      })() : (
        <div className="mt-3 space-y-2">
          <div className="text-3xl font-black text-text-main tracking-tight truncate" title={fullTitleValue}>
            {formattedValue}
          </div>

          {deltaText !== null ? (
            <div className="flex items-center gap-1.5 text-xs font-bold">
              {deltaText.startsWith('-') ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-danger-soft text-danger-ink border border-danger-line">
                  <TrendingDown className="h-3 w-3" /> {deltaText}%
                </span>
              ) : deltaText === '0' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-hover text-text-muted">
                  <Minus className="h-3 w-3" /> 0%
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success-soft text-success-ink border border-success-line">
                  <TrendingUp className="h-3 w-3" /> +{deltaText}%
                </span>
              )}
              <span className="text-[11px] text-text-muted font-medium">vs prior period</span>
            </div>
          ) : (
            <div className="text-[11px] text-text-muted font-medium">
              {primaryMetricCol?.displayName || 'Metric'}
            </div>
          )}
        </div>
      )}
      {!isLoading && !result?.error && result?.filterContext && (
        <div className="mt-3"><WidgetFilterInspector title={widget.title} context={result.filterContext} /></div>
      )}
    </div>
  );
}
