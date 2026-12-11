'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Sparkles,
  Send,
  Pin,
  X,
  CheckCircle2,
  Wand2,
  Loader2,
  AlertCircle
} from 'lucide-react';
import api from '@/lib/api';
import {
  DashboardWidgetModel,
  WidgetFilter,
  WidgetLayoutConfig,
  WidgetQueryConfig,
  WidgetQueryResult,
  WidgetType,
  WidgetVisualConfig
} from '@/lib/biTypes';
import { getApiErrorMessage } from '@/lib/types';
import KpiCardWidget from './KpiCardWidget';
import ChartWidget from './ChartWidget';
import TableWidget from './TableWidget';

export interface AiWidgetProposal {
  title: string;
  subtitle: string;
  explanation: string;
  warning?: string;
  type: WidgetType;
  layout: WidgetLayoutConfig;
  queryConfig: WidgetQueryConfig;
  visualConfig: WidgetVisualConfig;
}

interface AiPromptResponse {
  proposal: AiWidgetProposal;
  result: WidgetQueryResult;
  providerUsed: string;
  aiExternalConsent?: boolean;
  llmCached?: boolean;
  fallbackReason?: string;
}

interface AiStatusResponse {
  providerConfigured: string | null;
  isExternalProvider: boolean;
  aiExternalConsent: boolean;
}

interface AiPromptBarProps {
  dashboardId: string;
  activePageId?: string;
  widgetCount: number;
  currencySymbol?: string;
  canExport: boolean;
  isSuperAdmin: boolean;
  runtimeSlicers: WidgetFilter[];
  runtimeCrossFilters: WidgetFilter[];
  onPinned: () => void;
}

const PROVIDER_LABELS: Record<string, string> = {
  'smart-local-engine': 'Instant Local Engine',
  'gemini-free': 'Gemini Free AI',
  'groq-free': 'Groq Free AI',
  'ollama-local': 'Ollama Local AI'
};

export default function AiPromptBar({
  dashboardId,
  activePageId,
  widgetCount,
  currencySymbol = '$',
  canExport,
  isSuperAdmin,
  runtimeSlicers,
  runtimeCrossFilters,
  onPinned
}: AiPromptBarProps) {
  const queryClient = useQueryClient();
  const [prompt, setPrompt] = useState('');
  const [preview, setPreview] = useState<AiPromptResponse | null>(null);
  const [pinnedNotice, setPinnedNotice] = useState<string | null>(null);
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const { data: aiStatus } = useQuery<AiStatusResponse>({
    queryKey: ['ai-status', dashboardId],
    queryFn: () => api.get<AiStatusResponse>(`/ai/status/${dashboardId}`).then(r => r.data),
    enabled: isSuperAdmin,
    staleTime: 60 * 1000
  });

  const consentMutation = useMutation({
    mutationFn: (aiExternalConsent: boolean) =>
      api.put(`/dashboards/${dashboardId}/ai-consent`, { aiExternalConsent }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai-status', dashboardId] });
      queryClient.invalidateQueries({ queryKey: ['dashboard', dashboardId] });
    }
  });

  const { data: suggestionsData } = useQuery<{ prompts: string[] }>({
    queryKey: ['ai-suggestions', dashboardId],
    queryFn: () =>
      api.get<{ prompts: string[] }>(`/ai/suggestions/${dashboardId}`).then(r => r.data),
    staleTime: 5 * 60 * 1000
  });

  const starterPrompts = suggestionsData?.prompts ?? [];

  const askMutation = useMutation({
    mutationFn: (text: string) =>
      api
        .post<AiPromptResponse>('/ai/prompt', { dashboardId, prompt: text })
        .then(r => r.data),
    onSuccess: (data) => {
      setPinnedNotice(null);
      setPreview(data);
    }
  });

  const pinMutation = useMutation({
    mutationFn: (proposal: AiWidgetProposal) => {
      if (!activePageId) {
        throw new Error('No active dashboard page selected');
      }
      return api.post(`/pages/${activePageId}/widgets`, {
        title: proposal.title,
        subtitle: proposal.subtitle,
        type: proposal.type,
        layout: {
          ...proposal.layout,
          order: widgetCount
        },
        queryConfig: proposal.queryConfig,
        visualConfig: proposal.visualConfig
      });
    },
    onSuccess: () => {
      const title = preview?.proposal.title || 'Widget';
      setPinnedNotice(`Pinned "${title}" to this page`);
      setPreview(null);
      setPrompt('');
      onPinned();
    }
  });

  const syntheticWidget = useMemo<DashboardWidgetModel | null>(() => {
    if (!preview) return null;
    return {
      id: '__ai_preview__',
      pageId: activePageId || '__preview__',
      title: preview.proposal.title,
      subtitle: preview.proposal.subtitle || null,
      type: preview.proposal.type,
      layoutJson: JSON.stringify({ ...preview.proposal.layout, order: widgetCount }),
      queryConfigJson: JSON.stringify(preview.proposal.queryConfig),
      visualConfigJson: JSON.stringify(preview.proposal.visualConfig)
    };
  }, [preview, activePageId, widgetCount]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = prompt.trim();
    if (!clean || askMutation.isPending) return;
    setPinnedNotice(null);
    askMutation.mutate(clean);
  };

  const handleChipClick = (chip: string) => {
    setPrompt(chip);
    setPinnedNotice(null);
    askMutation.mutate(chip);
  };

  const askError = askMutation.isError
    ? getApiErrorMessage(askMutation.error, 'Could not interpret that prompt. Try naming a metric or table.')
    : null;

  const pinError = pinMutation.isError
    ? getApiErrorMessage(pinMutation.error, 'Failed to pin widget to page')
    : null;

  return (
    <div className="space-y-3">
      {/* Compact AI Prompt Bar */}
      <div className="bg-card-bg border border-accent-line/80 rounded-2xl p-3 sm:p-3.5 shadow-xs bg-linear-to-r from-accent-soft/50 via-card-bg to-accent-soft/40">
        <div className="flex sm:hidden items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-accent text-on-accent text-[11px] font-bold tracking-wide shadow-xs">
            <Sparkles className="h-3.5 w-3.5" />
            {isSuperAdmin ? 'AI Builder' : 'Ask Your Data'}
          </span>
          <button
            type="button"
            aria-expanded={mobileExpanded}
            onClick={() => setMobileExpanded(prev => !prev)}
            className="text-xs font-bold text-accent-ink px-2.5 py-1 rounded-lg bg-accent-soft border border-accent-line cursor-pointer"
          >
            {mobileExpanded ? 'Hide AI Bar' : 'Ask AI'}
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className={`${mobileExpanded ? 'mt-2.5 flex' : 'hidden sm:flex'} flex-col sm:flex-row sm:items-center gap-2.5`}
        >
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-accent text-on-accent text-[11px] font-bold tracking-wide shadow-xs">
              <Sparkles className="h-3.5 w-3.5" />
              {isSuperAdmin ? 'AI Builder' : 'Ask Your Data'}
            </span>
          </div>

          <div className="relative flex-1">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                isSuperAdmin
                  ? 'Ask in plain English (e.g. "Top 5 properties by revenue" or "Monthly bookings trend")'
                  : 'Ask a question about your data (e.g. "Total revenue" or "Breakdown by status")'
              }
              className="w-full px-3.5 py-2 pr-10 rounded-xl bg-card-bg border border-card-border text-xs sm:text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-focus/30 focus:border-accent-line"
            />
            {prompt && !askMutation.isPending && (
              <button
                type="button"
                onClick={() => setPrompt('')}
                aria-label="Clear prompt"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-text-muted hover:text-text-muted cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={!prompt.trim() || askMutation.isPending}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-inverse hover:bg-inverse-hover disabled:opacity-45 disabled:cursor-not-allowed text-on-inverse text-xs font-bold shadow-xs cursor-pointer transition-colors shrink-0"
          >
            {askMutation.isPending ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Analyzing...
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                Ask AI
              </>
            )}
          </button>
        </form>

        {/* Starter Prompt Chips */}
        {starterPrompts.length > 0 && (
          <div className={`${mobileExpanded ? 'flex' : 'hidden sm:flex'} mt-2.5 items-center gap-1.5 flex-wrap`}>
            <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted mr-1 inline-flex items-center gap-1 shrink-0">
              <Wand2 className="h-3 w-3 text-accent" />
              Try:
            </span>
            {starterPrompts.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={askMutation.isPending}
                onClick={() => handleChipClick(chip)}
                className="px-2.5 py-1.5 rounded-xl bg-card-bg hover:bg-accent-soft border border-card-border hover:border-accent-line text-[11px] font-medium text-text-muted hover:text-accent-ink transition-colors cursor-pointer disabled:opacity-50 text-left leading-snug max-w-full"
              >
                {chip}
              </button>
            ))}
          </div>
        )}

        {/* External AI Consent Notice */}
        {isSuperAdmin && aiStatus?.providerConfigured && aiStatus.isExternalProvider && !aiStatus.aiExternalConsent && (
          <div className={`${mobileExpanded ? 'flex' : 'hidden sm:flex'} mt-2.5 flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface-subtle border border-card-border text-[11px] text-text-muted`}>
            <span>
              External AI ({PROVIDER_LABELS[aiStatus.providerConfigured] || aiStatus.providerConfigured}) is ready, but schema sharing is off for this data source. Only visible table/column names and status labels are sent (never credentials or hidden fields).
            </span>
            <button
              type="button"
              disabled={consentMutation.isPending}
              onClick={() => consentMutation.mutate(true)}
              className="px-2.5 py-1 rounded-lg bg-accent hover:bg-accent-hover text-on-accent font-bold text-[11px] cursor-pointer disabled:opacity-50 shrink-0"
            >
              {consentMutation.isPending ? 'Enabling...' : 'Enable External AI'}
            </button>
          </div>
        )}

        {/* Inline Error or Pin Confirmation */}
        {askError && (
          <div className="mt-2.5 flex items-center gap-2 px-3 py-2 rounded-xl bg-danger-soft border border-danger-line text-xs text-danger-ink">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{askError}</span>
          </div>
        )}

        {pinnedNotice && (
          <div className="mt-2.5 flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-success-soft border border-success-line text-xs text-success-ink font-medium">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
              {pinnedNotice}
            </span>
            <button
              type="button"
              onClick={() => setPinnedNotice(null)}
              className="text-success hover:text-success-ink cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Live Preview Card */}
      {preview && syntheticWidget && (
        <div className="bg-card-bg border-2 border-accent-line/70 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-4 py-2.5 bg-accent-soft/70 border-b border-accent-line flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-accent text-on-accent text-[10px] font-extrabold uppercase tracking-wider">
                <Sparkles className="h-3 w-3" />
                Live AI Preview
              </span>
              <span className="text-[11px] font-semibold text-text-muted">
                {preview.proposal.explanation}
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-card-bg border border-accent-line text-accent-ink">
                {PROVIDER_LABELS[preview.providerUsed] || preview.providerUsed}
                {preview.llmCached ? ' · cached' : ''}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isSuperAdmin && activePageId && (
                <button
                  type="button"
                  disabled={pinMutation.isPending}
                  onClick={() => pinMutation.mutate(preview.proposal)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-xs font-bold shadow-xs cursor-pointer"
                >
                  {pinMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Pin className="h-3.5 w-3.5" />
                  )}
                  Pin to This Page
                </button>
              )}
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-card-bg hover:bg-surface-hover border border-card-border text-xs font-bold text-text-muted cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Dismiss
              </button>
            </div>
          </div>

          {(preview.fallbackReason || preview.proposal.warning) && (
            <div className="px-4 py-2 bg-warning-soft border-b border-warning-line text-xs text-warning-ink flex flex-col gap-1.5 font-medium">
              {preview.fallbackReason && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-3.5 w-3.5 text-warning shrink-0" />
                    <span>{preview.fallbackReason}</span>
                  </div>
                  {isSuperAdmin && /consent|sharing is off/i.test(preview.fallbackReason) && (
                    <button
                      type="button"
                      disabled={consentMutation.isPending || askMutation.isPending}
                      onClick={async () => {
                        await consentMutation.mutateAsync(true);
                        const activePrompt = prompt.trim();
                        if (activePrompt) askMutation.mutate(activePrompt);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-accent hover:bg-accent-hover text-on-accent font-bold text-[11px] cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {consentMutation.isPending ? 'Enabling...' : 'Enable Gemini & Retry'}
                    </button>
                  )}
                </div>
              )}
              {preview.proposal.warning && (
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-3.5 w-3.5 text-warning shrink-0" />
                  <span>{preview.proposal.warning}</span>
                </div>
              )}
            </div>
          )}

          {pinError && (
            <div className="px-4 py-2 bg-danger-soft border-b border-danger-line text-xs text-danger-ink flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{pinError}</span>
            </div>
          )}

          <div className="p-4 bg-surface-subtle/40">
            <div className={preview.proposal.type === 'kpi' ? 'max-w-sm' : 'w-full'}>
              {preview.proposal.type === 'kpi' ? (
                <KpiCardWidget
                  widget={syntheticWidget}
                  result={preview.result}
                  isLoading={false}
                  currencySymbol={currencySymbol}
                />
              ) : preview.proposal.type === 'table' ? (
                <TableWidget
                  key={syntheticWidget.queryConfigJson}
                  dashboardId={dashboardId}
                  widget={syntheticWidget}
                  result={preview.result}
                  isLoading={false}
                  canExport={canExport}
                  preview
                  currencySymbol={currencySymbol}
                  runtimeSlicers={runtimeSlicers}
                  runtimeCrossFilters={runtimeCrossFilters}
                />
              ) : (
                <ChartWidget
                  widget={syntheticWidget}
                  result={preview.result}
                  isLoading={false}
                  height={preview.proposal.layout.height === 'lg' ? 340 : 280}
                  currencySymbol={currencySymbol}
                  interactive={false}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
