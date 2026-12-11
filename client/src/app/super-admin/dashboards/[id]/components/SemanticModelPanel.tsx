'use client';

import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getApiErrorMessage, type SchemaModelMeta } from '@/lib/types';
import {
  approveMeasureDraft,
  createSemanticDimension,
  discoverSemanticModel,
  loadSemanticCatalog,
  measureListKey,
  previewMeasureDraftValue,
  reviewMeasureDraftStatus,
  semanticCatalogKey,
  updateFiscalCalendar,
  updateSemanticDimensionStatus,
  type SemanticLifecycleStatus,
  type SemanticMeasureDraft
} from '@/lib/semanticMeasures';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const STATUS_BADGE: Record<SemanticLifecycleStatus, string> = {
  draft: 'border-warning-line bg-warning-soft text-warning-ink',
  reviewed: 'border-card-border bg-surface-subtle text-text-main',
  approved: 'border-card-border bg-card-bg text-success-ink',
  rejected: 'border-card-border bg-surface-subtle text-text-muted line-through'
};

const inputClass = 'mt-1 block w-full rounded-lg border border-card-border bg-card-bg px-3 py-2 text-sm text-text-main';
const actionClass = 'min-h-8 rounded-lg bg-accent px-3 py-1.5 text-sm font-bold text-on-accent disabled:opacity-50';
const secondaryBtnClass = 'min-h-8 rounded-lg border border-card-border bg-card-bg px-2.5 py-1 text-xs font-semibold text-text-main hover:bg-surface-subtle disabled:opacity-50';

export default function SemanticModelPanel({
  dashboardId,
  models
}: {
  dashboardId: string;
  models: SchemaModelMeta[];
}) {
  const cache = useQueryClient();
  const baseId = useId();
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [expectedInput, setExpectedInput] = useState('');
  const [evidenceInput, setEvidenceInput] = useState('');
  const [dimTable, setDimTable] = useState('');
  const [dimField, setDimField] = useState('');
  const [dimRole, setDimRole] = useState<'categorical' | 'time' | 'hierarchy' | 'geo' | 'currency'>('categorical');
  const [dimName, setDimName] = useState('');
  const [dimDesc, setDimDesc] = useState('');
  const [dimFiscalMonth, setDimFiscalMonth] = useState(1);
  const [actionStatus, setActionStatus] = useState('');
  const [actionError, setActionError] = useState('');

  const catalog = useQuery({
    queryKey: semanticCatalogKey(dashboardId),
    queryFn: ({ signal }) => loadSemanticCatalog(dashboardId, signal),
    retry: false
  });

  const refreshCatalog = () => cache.invalidateQueries({ queryKey: semanticCatalogKey(dashboardId) });

  const discover = useMutation({
    mutationFn: (useAi: boolean) => discoverSemanticModel(dashboardId, useAi),
    onSuccess: data => {
      cache.setQueryData(semanticCatalogKey(dashboardId), data);
      setActionError('');
      setActionStatus(
        data.discoveryMeta?.aiNote
          ? data.discoveryMeta.aiNote
          : `Semantic understanding saved via ${data.discoveryMeta?.sourceUsed ?? 'analyzer'} (${data.measures.length} candidate measures, ${data.dimensions.length} dimensions).`
      );
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Semantic discovery failed.'))
  });

  const setFiscal = useMutation({
    mutationFn: (month: number) => updateFiscalCalendar(dashboardId, month),
    onSuccess: () => {
      refreshCatalog();
      setActionError('');
      setActionStatus('Saved fiscal year calendar setting.');
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Could not save fiscal calendar.'))
  });

  const previewDraft = useMutation({
    mutationFn: (draftId: string) => previewMeasureDraftValue(dashboardId, draftId),
    onSuccess: res => {
      refreshCatalog();
      setActionError('');
      setActionStatus(`Live observed value for "${res.draft.name}": ${res.observedValue ?? 'NULL'}.`);
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Could not evaluate measure against live database.'))
  });

  const reviewDraft = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'draft' | 'reviewed' | 'rejected' }) =>
      reviewMeasureDraftStatus(dashboardId, id, { status }),
    onSuccess: updated => {
      refreshCatalog();
      setActionError('');
      setActionStatus(`Marked "${updated.name}" as ${updated.status}.`);
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Could not update draft status.'))
  });

  const approveDraft = useMutation({
    mutationFn: ({ id, expected, evidence }: { id: string; expected: string | null; evidence: string }) =>
      approveMeasureDraft(dashboardId, id, { expected, evidence }),
    onSuccess: res => {
      setApprovingId(null);
      setExpectedInput('');
      setEvidenceInput('');
      refreshCatalog();
      cache.invalidateQueries({ queryKey: measureListKey(dashboardId) });
      setActionError('');
      setActionStatus(`Approved "${res.revision.name}" and published immutable revision v${res.revision.revision}.`);
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Reconciliation failed; measure was not published.'))
  });

  const addDimension = useMutation({
    mutationFn: () =>
      createSemanticDimension(dashboardId, {
        name: dimName.trim(),
        description: dimDesc.trim(),
        role: dimRole,
        table: activeDimTable,
        field: activeDimField,
        fiscalStartMonth: dimRole === 'time' ? dimFiscalMonth : 1,
        status: 'draft'
      }),
    onSuccess: dim => {
      setDimName('');
      setDimDesc('');
      refreshCatalog();
      setActionError('');
      setActionStatus(`Saved reusable dimension "${dim.name}".`);
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Could not create semantic dimension.'))
  });

  const updateDimensionStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: SemanticLifecycleStatus }) =>
      updateSemanticDimensionStatus(dashboardId, id, { status }),
    onSuccess: dim => {
      refreshCatalog();
      setActionError('');
      setActionStatus(`Dimension "${dim.name}" marked ${dim.status}.`);
    },
    onError: err => setActionError(getApiErrorMessage(err, 'Could not update dimension status.'))
  });

  const selectedModel = models.find(m => m.name === dimTable) ?? models[0];
  const activeDimTable = selectedModel?.name ?? '';
  const visibleDimFields = (selectedModel?.fields ?? []).filter(f => f.isVisible);
  const activeDimField =
    visibleDimFields.find(f => f.name === dimField)?.name ?? visibleDimFields[0]?.name ?? '';

  const profile = catalog.data?.profile;
  const summary = profile?.summaryJson;
  const measures = catalog.data?.measures ?? [];
  const dimensions = catalog.data?.dimensions ?? [];

  const startApproval = (draft: SemanticMeasureDraft) => {
    setApprovingId(draft.id);
    setExpectedInput(draft.observedValue ?? '');
    setEvidenceInput(draft.evidence ?? `Verified from live preview (${draft.definition.table}.${draft.definition.field})`);
    setActionError('');
  };

  return (
    <section className="space-y-4 rounded-2xl border border-card-border bg-card-bg p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-bold text-text-main">AI Data Understanding &amp; Governed Semantic Model</h2>
          <p className="text-sm text-text-muted">
            Inspect domain roles, table grain, date semantics, and review proposed KPIs through the draft → reviewed → approved lifecycle before publishing immutable revisions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={actionClass}
            disabled={!models.length || discover.isPending}
            onClick={() => discover.mutate(Boolean(catalog.data?.aiExternalConsent))}
          >
            {discover.isPending
              ? 'Analyzing schema...'
              : profile
                ? 'Refresh Semantic Proposal'
                : 'Understand Schema & Propose'}
          </button>
          {catalog.data && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${baseId}-fiscal`} className="text-xs font-semibold text-text-muted">
                Fiscal year start
              </label>
              <select
                id={`${baseId}-fiscal`}
                className="rounded-lg border border-card-border bg-card-bg px-2 py-1 text-xs text-text-main"
                value={profile?.fiscalStartMonth ?? 1}
                disabled={setFiscal.isPending}
                onChange={e => setFiscal.mutate(Number(e.target.value))}
              >
                {MONTHS.map((m, idx) => (
                  <option key={m} value={idx + 1}>{m}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {catalog.data && !catalog.data.aiExternalConsent && (
        <p className="rounded-xl border border-warning-line bg-warning-soft px-3.5 py-2 text-xs text-warning-ink">
          External AI schema sharing is off for this source — semantic proposals use the built-in deterministic analyzer. Enable AI consent in Connection settings to enrich proposals with Gemini.
        </p>
      )}

      {(actionError || catalog.isError) && (
        <p role="alert" className="text-sm text-danger-ink">
          {actionError || getApiErrorMessage(catalog.error, 'Could not load semantic catalog.')}
        </p>
      )}
      {actionStatus && (
        <p role="status" aria-live="polite" className="text-xs font-medium text-text-muted">
          {actionStatus}
        </p>
      )}

      {summary && (
        <div className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-card-border bg-card-bg px-2.5 py-0.5 text-xs font-bold uppercase text-text-main">
                Domain: {summary.domain}
              </span>
              <span className="rounded-full border border-card-border bg-card-bg px-2.5 py-0.5 text-xs font-semibold text-text-muted tabular-nums">
                Confidence: {Math.round((summary.confidence ?? 0) * 100)}%
              </span>
              <span className="text-xs text-text-muted">
                Source: {profile?.source}
              </span>
            </div>
          </div>
          <p className="text-sm text-text-main">{summary.domainSummary}</p>
          {summary.assumptions?.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-text-muted">
              {summary.assumptions.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          )}

          {summary.tableClassifications?.length > 0 && (
            <div
              tabIndex={0}
              role="region"
              aria-labelledby={`${baseId}-table-roles-cap`}
              className="max-h-72 overflow-auto rounded-lg border border-card-border bg-card-bg"
            >
              <table className="w-full border-separate border-spacing-0 text-left text-xs">
                <caption id={`${baseId}-table-roles-cap`} className="sr-only">
                  Classified table roles, analytical grain, and business dates
                </caption>
                <thead className="sticky top-0 z-10 bg-surface-subtle text-text-muted">
                  <tr>
                    <th scope="col" className="p-2 font-semibold">Table</th>
                    <th scope="col" className="p-2 font-semibold">Role</th>
                    <th scope="col" className="p-2 font-semibold">Grain &amp; Keys</th>
                    <th scope="col" className="p-2 font-semibold">Date Role</th>
                    <th scope="col" className="p-2 font-semibold">Currency</th>
                    <th scope="col" className="p-2 font-semibold">Quality Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.tableClassifications.map(tc => (
                    <tr key={tc.table} className="border-t border-card-border">
                      <th scope="row" className="p-2 font-semibold text-text-main">{tc.table}</th>
                      <td className="p-2 uppercase">{tc.role}</td>
                      <td className="p-2">{tc.grainDescription}</td>
                      <td className="p-2">{tc.dateRole ? `${tc.dateRole} (${tc.dateField})` : '—'}</td>
                      <td className="p-2">{tc.currencyField ?? '—'}</td>
                      <td className="p-2 text-text-muted">{tc.qualityNotes ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="space-y-2.5">
        <h3 className="text-sm font-bold text-text-main">
          Candidate &amp; Governed Measures ({measures.length})
        </h3>
        {measures.length === 0 ? (
          <p className="text-xs text-text-muted">
            Click &ldquo;Understand Schema &amp; Propose&rdquo; to generate validated draft measures from this database.
          </p>
        ) : (
          <ul className="space-y-2.5">
            {measures.map(draft => (
              <li key={draft.id} className="space-y-2 rounded-xl border border-card-border p-3.5 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-text-main">{draft.name}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase ${STATUS_BADGE[draft.status]}`}>
                        {draft.status}
                      </span>
                      {draft.confidence !== null && draft.confidence !== undefined && (
                        <span className="text-text-muted tabular-nums">
                          {Math.round(draft.confidence * 100)}% confidence
                        </span>
                      )}
                      {draft.observedValue !== null && draft.observedValue !== undefined && (
                        <span className="rounded-md bg-surface-subtle px-2 py-0.5 font-mono font-semibold text-text-main">
                          Observed: {draft.observedValue}
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-text-muted">
                      {draft.definition.function}({draft.definition.table}.{draft.definition.field}
                      {draft.definition.denominator ? ` / ${draft.definition.denominator}` : ''})
                      {draft.definition.currencyCode ? ` · ${draft.definition.currencyCode}` : ''}
                      {draft.definition.dateField ? ` · Date: ${draft.definition.dateField}` : ''}
                      {draft.definition.filters?.length
                        ? ` · Where ${draft.definition.filters.map(f => `${f.field}=${f.value}`).join(', ')}`
                        : ''}
                    </p>
                    <p className="text-text-main">{draft.purpose}</p>
                    {draft.assumptions && (
                      <p className="text-text-muted">Assumptions: {draft.assumptions}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className={secondaryBtnClass}
                      disabled={previewDraft.isPending}
                      onClick={() => previewDraft.mutate(draft.id)}
                    >
                      Preview live<span className="sr-only"> {draft.name}</span>
                    </button>
                    {draft.status === 'draft' && (
                      <button
                        type="button"
                        className={secondaryBtnClass}
                        disabled={reviewDraft.isPending}
                        onClick={() => reviewDraft.mutate({ id: draft.id, status: 'reviewed' })}
                      >
                        Mark reviewed<span className="sr-only"> {draft.name}</span>
                      </button>
                    )}
                    {draft.status !== 'approved' && (
                      <button
                        type="button"
                        className={actionClass}
                        onClick={() => startApproval(draft)}
                      >
                        Approve &amp; Publish<span className="sr-only"> {draft.name}</span>
                      </button>
                    )}
                    {draft.status !== 'rejected' && draft.status !== 'approved' && (
                      <button
                        type="button"
                        className={secondaryBtnClass}
                        disabled={reviewDraft.isPending}
                        onClick={() => reviewDraft.mutate({ id: draft.id, status: 'rejected' })}
                      >
                        Reject<span className="sr-only"> {draft.name}</span>
                      </button>
                    )}
                    {draft.status === 'rejected' && (
                      <button
                        type="button"
                        className={secondaryBtnClass}
                        disabled={reviewDraft.isPending}
                        onClick={() => reviewDraft.mutate({ id: draft.id, status: 'draft' })}
                      >
                        Restore draft<span className="sr-only"> {draft.name}</span>
                      </button>
                    )}
                  </div>
                </div>

                {approvingId === draft.id && (
                  <form
                    aria-labelledby={`${baseId}-approve-${draft.id}`}
                    className="grid gap-2.5 rounded-lg border border-card-border bg-surface-subtle p-3 sm:grid-cols-2"
                    onSubmit={e => {
                      e.preventDefault();
                      approveDraft.mutate({
                        id: draft.id,
                        expected: expectedInput.trim().toUpperCase() === 'NULL' ? null : expectedInput.trim(),
                        evidence: evidenceInput.trim()
                      });
                    }}
                  >
                    <p id={`${baseId}-approve-${draft.id}`} className="font-semibold text-text-main sm:col-span-2">
                      Reconcile and publish immutable MeasureRevision for &ldquo;{draft.name}&rdquo;
                    </p>
                    <div>
                      <label htmlFor={`${baseId}-exp-${draft.id}`} className="block font-medium text-text-main">
                        Independent expected value (or NULL)
                      </label>
                      <input
                        id={`${baseId}-exp-${draft.id}`}
                        name="expected"
                        className={inputClass}
                        required
                        value={expectedInput}
                        onChange={e => setExpectedInput(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor={`${baseId}-ev-${draft.id}`} className="block font-medium text-text-main">
                        Verification evidence / SQL note
                      </label>
                      <input
                        id={`${baseId}-ev-${draft.id}`}
                        name="evidence"
                        className={inputClass}
                        required
                        value={evidenceInput}
                        onChange={e => setEvidenceInput(e.target.value)}
                      />
                    </div>
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      <button type="submit" className={actionClass} disabled={approveDraft.isPending}>
                        {approveDraft.isPending ? 'Verifying...' : 'Confirm & Publish Revision'}
                      </button>
                      <button type="button" className={secondaryBtnClass} onClick={() => setApprovingId(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-3 border-t border-card-border pt-4">
        <h3 className="text-sm font-bold text-text-main">
          Reusable Dimensions, Hierarchies &amp; Fiscal Calendars ({dimensions.length})
        </h3>
        {dimensions.length > 0 && (
          <ul className="space-y-2">
            {dimensions.map(dim => (
              <li key={dim.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border p-3 text-xs">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-text-main">{dim.name}</span>
                    <span className="rounded-md bg-surface-subtle px-1.5 py-0.5 uppercase text-text-muted">{dim.role}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase ${STATUS_BADGE[dim.status]}`}>
                      {dim.status}
                    </span>
                  </div>
                  <p className="text-text-muted">
                    {dim.table}.{dim.field}
                    {dim.hierarchyJson?.length
                      ? ` · Hierarchy: ${dim.hierarchyJson.map(s => `${s.label} (${s.table}.${s.field})`).join(' → ')}`
                      : ''}
                    {dim.role === 'time' ? ` · Fiscal start: ${MONTHS[(dim.fiscalStartMonth ?? 1) - 1]}` : ''}
                  </p>
                  <p className="text-text-main">{dim.description}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {dim.status === 'draft' && (
                    <button
                      type="button"
                      className={secondaryBtnClass}
                      disabled={updateDimensionStatus.isPending}
                      onClick={() => updateDimensionStatus.mutate({ id: dim.id, status: 'reviewed' })}
                    >
                      Mark reviewed<span className="sr-only"> {dim.name}</span>
                    </button>
                  )}
                  {dim.status !== 'approved' && (
                    <button
                      type="button"
                      className={actionClass}
                      disabled={updateDimensionStatus.isPending}
                      onClick={() => updateDimensionStatus.mutate({ id: dim.id, status: 'approved' })}
                    >
                      Approve<span className="sr-only"> {dim.name}</span>
                    </button>
                  )}
                  {dim.status !== 'rejected' && (
                    <button
                      type="button"
                      className={secondaryBtnClass}
                      disabled={updateDimensionStatus.isPending}
                      onClick={() => updateDimensionStatus.mutate({ id: dim.id, status: 'rejected' })}
                    >
                      Reject<span className="sr-only"> {dim.name}</span>
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        <form
          aria-labelledby={`${baseId}-add-dim-heading`}
          className="grid gap-3 rounded-xl border border-card-border bg-surface-subtle p-3.5 text-xs sm:grid-cols-3"
          onSubmit={e => {
            e.preventDefault();
            addDimension.mutate();
          }}
        >
          <p id={`${baseId}-add-dim-heading`} className="font-bold text-text-main sm:col-span-3">
            Define reusable dimension or fiscal time role
          </p>
          <div>
            <label htmlFor={`${baseId}-dim-name`} className="block font-medium text-text-main">Name</label>
            <input
              id={`${baseId}-dim-name`}
              name="dimName"
              className={inputClass}
              required
              maxLength={120}
              value={dimName}
              onChange={e => setDimName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-dim-table`} className="block font-medium text-text-main">Table</label>
            <select
              id={`${baseId}-dim-table`}
              name="dimTable"
              className={inputClass}
              value={activeDimTable}
              onChange={e => {
                setDimTable(e.target.value);
                setDimField('');
              }}
            >
              {models.map(m => (
                <option key={m.name} value={m.name}>{m.displayName}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-dim-field`} className="block font-medium text-text-main">Field</label>
            <select
              id={`${baseId}-dim-field`}
              name="dimField"
              className={inputClass}
              value={activeDimField}
              onChange={e => setDimField(e.target.value)}
            >
              {visibleDimFields.map(f => (
                <option key={f.name} value={f.name}>{f.displayName}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-dim-role`} className="block font-medium text-text-main">Semantic Role</label>
            <select
              id={`${baseId}-dim-role`}
              name="dimRole"
              className={inputClass}
              value={dimRole}
              onChange={e => setDimRole(e.target.value as typeof dimRole)}
            >
              <option value="categorical">Categorical</option>
              <option value="time">Time / Fiscal</option>
              <option value="hierarchy">Hierarchy Root</option>
              <option value="geo">Geography</option>
              <option value="currency">Currency</option>
            </select>
          </div>
          {dimRole === 'time' && (
            <div>
              <label htmlFor={`${baseId}-dim-fiscal`} className="block font-medium text-text-main">Fiscal Year Start</label>
              <select
                id={`${baseId}-dim-fiscal`}
                name="dimFiscalMonth"
                className={inputClass}
                value={dimFiscalMonth}
                onChange={e => setDimFiscalMonth(Number(e.target.value))}
              >
                {MONTHS.map((m, idx) => (
                  <option key={m} value={idx + 1}>{m}</option>
                ))}
              </select>
            </div>
          )}
          <div className={dimRole === 'time' ? 'sm:col-span-1' : 'sm:col-span-2'}>
            <label htmlFor={`${baseId}-dim-desc`} className="block font-medium text-text-main">Business description</label>
            <input
              id={`${baseId}-dim-desc`}
              name="dimDesc"
              className={inputClass}
              required
              maxLength={400}
              value={dimDesc}
              onChange={e => setDimDesc(e.target.value)}
            />
          </div>
          <div className="sm:col-span-3">
            <button type="submit" className={actionClass} disabled={!activeDimTable || !activeDimField || addDimension.isPending}>
              Save reusable dimension
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
