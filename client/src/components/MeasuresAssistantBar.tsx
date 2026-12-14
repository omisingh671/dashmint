'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowRight, Check, Sparkles, Wand2 } from 'lucide-react';
import { getApiErrorMessage } from '@/lib/types';
import {
  applyMeasuresAssistantApi,
  measureListKey,
  proposeMeasuresAssistantApi,
  recommendationsKey,
  rulesetQueryKey,
  semanticCatalogKey,
  type MeasuresAssistantProposalResponse
} from '@/lib/semanticMeasures';

const QUICK_PROMPTS = [
  'Auto-configure rulesets, hidden fields, and starter KPIs',
  'Exclude disabled/deleted rows and hide internal price/PII columns',
  'Propose active course, enrollment, and revenue measures'
];

export default function MeasuresAssistantBar({
  dashboardId,
  onSelectStep
}: {
  dashboardId: string;
  onSelectStep: (step: 'rulesets' | 'semantic' | 'publish') => void;
}) {
  const cache = useQueryClient();
  const [instruction, setInstruction] = useState('');
  const [proposal, setProposal] = useState<MeasuresAssistantProposalResponse | null>(null);
  const [applyRuleset, setApplyRuleset] = useState(true);
  const [applyHiddenColumns, setApplyHiddenColumns] = useState(true);
  const [applyMeasureDrafts, setApplyMeasureDrafts] = useState(true);
  const [applyDimensions, setApplyDimensions] = useState(true);
  const [runRecalibrate, setRunRecalibrate] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const proposeMut = useMutation({
    mutationFn: (text?: string) => proposeMeasuresAssistantApi(dashboardId, text),
    onSuccess: res => {
      setProposal(res);
      setErrorMsg('');
      setStatusMsg('');
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not analyze schema with AI assistant.'))
  });

  const applyMut = useMutation({
    mutationFn: () => {
      if (!proposal) throw new Error('No proposal to apply');
      return applyMeasuresAssistantApi(dashboardId, {
        applyRuleset,
        applyHiddenColumns,
        applyMeasureDrafts,
        applyDimensions,
        runRecalibrate,
        plan: proposal.plan
      });
    },
    onSuccess: res => {
      cache.invalidateQueries({ queryKey: rulesetQueryKey('dashboard', dashboardId) });
      cache.invalidateQueries({ queryKey: semanticCatalogKey(dashboardId) });
      cache.invalidateQueries({ queryKey: measureListKey(dashboardId) });
      cache.invalidateQueries({ queryKey: recommendationsKey(dashboardId) });
      cache.invalidateQueries({ queryKey: ['dashboard', dashboardId] });
      setProposal(null);
      setErrorMsg('');
      setStatusMsg(
        `Applied setup plan: ${res.rulesetSaved ? 'ruleset saved' : 'ruleset skipped'}` +
          (res.hiddenFieldsUpdated ? ` (${res.hiddenFieldsUpdated} columns hidden)` : '') +
          `, ${res.draftsSaved} measure draft(s), ${res.dimensionsSaved} dimension(s)` +
          (res.recalibration ? `, dashboard recalibrated (${res.recalibration.widgetsValidated} widget(s) valid)` : '') +
          '.'
      );
    },
    onError: err => setErrorMsg(getApiErrorMessage(err, 'Could not apply assistant plan.'))
  });

  const plan = proposal?.plan;
  const rulesCount = plan
    ? plan.rulesetPatch.activeFilters.length +
      plan.rulesetPatch.canonicalColumns.length +
      plan.rulesetPatch.hiddenColumns.length +
      plan.rulesetPatch.enumMappings.length
    : 0;

  return (
    <section className="space-y-3 rounded-2xl border border-accent-line bg-accent-soft p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-accent" />
            <h2 className="font-bold text-text-main">Gemini Measures &amp; Ruleset Assistant</h2>
            <span className="rounded-full border border-card-border bg-card-bg px-2 py-0.5 text-[11px] font-semibold text-text-muted">
              Propose → Review → Apply
            </span>
          </div>
          <p className="mt-1 text-xs text-text-muted">
            Tell Gemini what rules or KPIs you need in plain English (or click Auto-Configure). It proposes active-record rules, hidden columns, candidate measures, and tells you what step to take next.
          </p>
        </div>

        <button
          type="button"
          disabled={proposeMut.isPending}
          onClick={() => proposeMut.mutate(instruction)}
          className="min-h-8 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
        >
          <Wand2 className="h-3.5 w-3.5" />
          {proposeMut.isPending ? 'Analyzing...' : instruction.trim() ? 'Ask Gemini Setup' : 'Auto-Configure with Gemini'}
        </button>
      </div>

      <div className="space-y-2">
        <input
          type="text"
          value={instruction}
          onChange={e => setInstruction(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              proposeMut.mutate(instruction);
            }
          }}
          placeholder="Optional: e.g. 'Hide internal price & PII, exclude disabled courses except in orders, propose revenue & enrollment KPIs'"
          className="block w-full rounded-xl border border-card-border bg-card-bg px-3.5 py-2 text-xs text-text-main placeholder:text-text-muted"
        />
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map(qp => (
            <button
              key={qp}
              type="button"
              onClick={() => {
                setInstruction(qp);
                proposeMut.mutate(qp);
              }}
              className="rounded-full border border-card-border bg-card-bg px-2.5 py-1 text-[11px] font-medium text-text-muted hover:text-text-main cursor-pointer"
            >
              {qp}
            </button>
          ))}
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-danger-line bg-danger-soft px-3 py-2 text-xs font-semibold text-danger-ink">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-success-line bg-success-soft px-3 py-2 text-xs font-semibold text-success-ink">
          <Check className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {proposal && plan && (
        <div className="space-y-4 rounded-xl border border-card-border bg-card-bg p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-text-main">{plan.summary}</p>
            <span className="rounded-full border border-card-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-semibold text-text-muted">
              Provider: {proposal.providerUsed}{proposal.llmCached ? ' (cached)' : ''}
            </span>
          </div>

          {proposal.fallbackReason && (
            <p className="rounded-lg border border-warning-line bg-warning-soft px-3 py-1.5 text-[11px] text-warning-ink">
              {proposal.fallbackReason}
            </p>
          )}

          {/* Recommended Next Steps */}
          {plan.nextSteps.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">What to do next</div>
              <div className="grid gap-2 sm:grid-cols-3">
                {plan.nextSteps.map((st, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onSelectStep(st.section)}
                    className="flex flex-col items-start justify-between gap-1 rounded-xl border border-card-border bg-surface-subtle p-2.5 text-left hover:border-accent-line cursor-pointer"
                  >
                    <span className="font-bold text-text-main">{st.title}</span>
                    <span className="text-[11px] text-text-muted">{st.detail}</span>
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-accent">
                      Go to section <ArrowRight className="h-3 w-3" />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Proposed Changes Summary */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-card-border bg-surface-subtle p-3 space-y-1">
              <div className="font-bold text-text-main">Ruleset Patch ({rulesCount})</div>
              <p className="text-[11px] text-text-muted">
                {plan.rulesetPatch.activeFilters.length} active filters · {plan.rulesetPatch.canonicalColumns.length} canonical · {plan.rulesetPatch.hiddenColumns.length} hidden columns
              </p>
            </div>
            <div className="rounded-lg border border-card-border bg-surface-subtle p-3 space-y-1">
              <div className="font-bold text-text-main">Measure Drafts ({plan.measureDrafts.length})</div>
              <p className="text-[11px] text-text-muted">
                {plan.measureDrafts.slice(0, 3).map(m => m.name).join(', ') || 'None'}
              </p>
            </div>
            <div className="rounded-lg border border-card-border bg-surface-subtle p-3 space-y-1">
              <div className="font-bold text-text-main">Dimensions ({plan.dimensions.length})</div>
              <p className="text-[11px] text-text-muted">
                {plan.dimensions.slice(0, 3).map(d => d.name).join(', ') || 'None'}
                {plan.recommendedFiscalStartMonth ? ` · Fiscal month ${plan.recommendedFiscalStartMonth}` : ''}
              </p>
            </div>
          </div>

          {/* Selection Checkboxes + Apply */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-card-border">
            <div className="flex flex-wrap gap-3 text-[11px] font-semibold text-text-main">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={applyRuleset} onChange={e => setApplyRuleset(e.target.checked)} />
                Apply Ruleset
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" disabled={!applyRuleset} checked={applyRuleset && applyHiddenColumns} onChange={e => setApplyHiddenColumns(e.target.checked)} />
                Hide Internal Columns
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={applyMeasureDrafts} onChange={e => setApplyMeasureDrafts(e.target.checked)} />
                Save Measure Drafts
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={applyDimensions} onChange={e => setApplyDimensions(e.target.checked)} />
                Save Dimensions
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={runRecalibrate} onChange={e => setRunRecalibrate(e.target.checked)} />
                Recalibrate Dashboard Now
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setProposal(null)}
                className="min-h-8 rounded-lg border border-card-border bg-card-bg px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-subtle cursor-pointer"
              >
                Dismiss
              </button>
              <button
                type="button"
                disabled={applyMut.isPending}
                onClick={() => applyMut.mutate()}
                className="min-h-8 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-bold text-on-accent hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                {applyMut.isPending ? 'Applying...' : 'Apply Selected'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
