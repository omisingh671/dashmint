'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import api from '@/lib/api';
import { Save, Check, ChevronDown, ChevronRight, Eye, EyeOff, Search } from 'lucide-react';
import { SchemaFieldMeta, SchemaModelMeta, getApiErrorMessage } from '@/lib/types';
import { DashboardConfigResponse, useDashboardConfig } from '../DashboardConfigContext';

interface SchemaTabProps {
  dashboardId: string;
  dashboard?: DashboardConfigResponse;
  refetch: () => void;
}

interface SchemaSaveConfig {
  models: Array<{
    id: string;
    isVisible: boolean;
    displayName: string;
    fields: Array<{
      id: string;
      isVisible: boolean;
      displayName: string;
      semanticRole: string;
      displayFormat: string;
    }>;
  }>;
}

const NOISE_TABLE_RE = /(?:^|_)(?:log|logs|audit|audits|migration|migrations|session|sessions|failed_jobs|jobs|job|queue|cache|telescope|temp|tmp|bak|backup)(?:$|_)/i;
const SENSITIVE_COLUMN_RE = /(?:password|passwd|pwd|secret|token|otp|hash|salt|ssn|aadhaar|aadhar|api_key|apikey|private_key|credit_card|card_number|cvv|pin_code)/i;

export default function SchemaTab({ dashboardId, dashboard, refetch }: SchemaTabProps) {
  const { setDirtyState } = useDashboardConfig();
  // Schema configuration state
  const [schemaModels, setSchemaModels] = useState<SchemaModelMeta[]>(() =>
    dashboard?.models ? JSON.parse(JSON.stringify(dashboard.models)) as SchemaModelMeta[] : []
  );
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});
  const [tableSearch, setTableSearch] = useState('');
  const [filterPreset, setFilterPreset] = useState<'all' | 'visible' | 'hasHidden' | 'noise'>('all');

  // Messages
  const [schemaSuccess, setSchemaSuccess] = useState('');
  const [schemaError, setSchemaError] = useState('');

  const resetSchemaDraft = useCallback(() => {
    setSchemaModels(dashboard?.models ? JSON.parse(JSON.stringify(dashboard.models)) as SchemaModelMeta[] : []);
  }, [dashboard]);

  const serializeSchemaEditable = (modelsList: SchemaModelMeta[]) =>
    JSON.stringify(
      modelsList.map((m) => ({
        id: m.id,
        isVisible: !!m.isVisible,
        displayName: m.displayName || '',
        fields: (m.fields || []).map((f) => ({
          id: f.id,
          isVisible: !!f.isVisible,
          displayName: f.displayName || '',
          semanticRole: f.semanticRole || 'dimension',
          displayFormat: f.displayFormat || 'default'
        }))
      }))
    );

  const isDirty = useMemo(() => {
    const baseline = dashboard?.models || [];
    return serializeSchemaEditable(schemaModels) !== serializeSchemaEditable(baseline);
  }, [schemaModels, dashboard?.models]);

  useEffect(() => {
    setDirtyState('schema', isDirty, resetSchemaDraft);
    return () => setDirtyState('schema', false);
  }, [isDirty, resetSchemaDraft, setDirtyState]);

  const saveSchemaConfigMutation = useMutation({
    mutationFn: (config: SchemaSaveConfig) => api.put(`/dashboards/${dashboardId}/schema-config`, { config }),
    onSuccess: () => {
      setSchemaSuccess('Layout and visibility configuration saved successfully.');
      setSchemaError('');
      refetch();
    },
    onError: (err: unknown) => {
      setSchemaError(getApiErrorMessage(err, 'Failed to save layout configuration'));
      setSchemaSuccess('');
    }
  });

  const toggleModelExpand = (modelId: string) => {
    setExpandedModels(prev => ({
      ...prev,
      [modelId]: !prev[modelId]
    }));
  };

  const handleModelVisibilityChange = (modelIdx: number, val: boolean) => {
    const nextModels = [...schemaModels];
    nextModels[modelIdx].isVisible = val;
    setSchemaModels(nextModels);
  };

  const handleModelNameChange = (modelIdx: number, val: string) => {
    const nextModels = [...schemaModels];
    nextModels[modelIdx].displayName = val;
    setSchemaModels(nextModels);
  };

  const handleFieldVisibilityChange = (modelIdx: number, fieldIdx: number, val: boolean) => {
    const nextModels = [...schemaModels];
    nextModels[modelIdx].fields[fieldIdx].isVisible = val;
    setSchemaModels(nextModels);
  };

  const handleFieldNameChange = (modelIdx: number, fieldIdx: number, val: string) => {
    const nextModels = [...schemaModels];
    nextModels[modelIdx].fields[fieldIdx].displayName = val;
    setSchemaModels(nextModels);
  };

  const handleFieldRoleChange = (modelIdx: number, fieldIdx: number, val: string) => {
    const nextModels = [...schemaModels];
    nextModels[modelIdx].fields[fieldIdx].semanticRole = val;
    setSchemaModels(nextModels);
  };

  const handleFieldFormatChange = (modelIdx: number, fieldIdx: number, val: string) => {
    const nextModels = [...schemaModels];
    nextModels[modelIdx].fields[fieldIdx].displayFormat = val;
    setSchemaModels(nextModels);
  };

  const handleSchemaConfigSubmit = () => {
    setSchemaSuccess('');
    setSchemaError('');
    // Construct simplified save object
    const config = {
      models: schemaModels.map(m => ({
        id: m.id,
        isVisible: m.isVisible,
        displayName: m.displayName,
        fields: m.fields.map((f: SchemaFieldMeta) => ({
          id: f.id,
          isVisible: f.isVisible,
          displayName: f.displayName,
          semanticRole: f.semanticRole,
          displayFormat: f.displayFormat
        }))
      }))
    };
    saveSchemaConfigMutation.mutate(config);
  };

  const visibleNoiseCount = schemaModels.filter(m => m.isVisible && NOISE_TABLE_RE.test(m.name)).length;
  const visibleSensitiveFieldCount = schemaModels.reduce(
    (sum, m) => sum + (m.fields || []).filter(f => f.isVisible && SENSITIVE_COLUMN_RE.test(f.name)).length,
    0
  );

  const handleBulkHideNoiseTables = () => {
    let changed = 0;
    const next = schemaModels.map(m => {
      if (m.isVisible && NOISE_TABLE_RE.test(m.name)) {
        changed++;
        return { ...m, isVisible: false };
      }
      return m;
    });
    if (changed > 0) {
      setSchemaModels(next);
      setSchemaSuccess(`Marked ${changed} log/noise table(s) as Hidden in draft. Click Save Schema Changes to apply.`);
      setSchemaError('');
    }
  };

  const handleBulkHideSensitiveFields = () => {
    let changed = 0;
    const next = schemaModels.map(m => ({
      ...m,
      fields: (m.fields || []).map(f => {
        if (f.isVisible && SENSITIVE_COLUMN_RE.test(f.name)) {
          changed++;
          return { ...f, isVisible: false };
        }
        return f;
      })
    }));
    if (changed > 0) {
      setSchemaModels(next);
      setSchemaSuccess(`Marked ${changed} secret/token/credential column(s) as Hidden in draft. Click Save Schema Changes to apply.`);
      setSchemaError('');
    }
  };

  const matchesModelFilter = (model: SchemaModelMeta) => {
    const q = tableSearch.trim().toLowerCase();
    if (
      q &&
      !String(model.name || '').toLowerCase().includes(q) &&
      !String(model.displayName || '').toLowerCase().includes(q)
    ) {
      return false;
    }
    if (filterPreset === 'visible') return !!model.isVisible;
    if (filterPreset === 'hasHidden') return (model.fields || []).some(f => !f.isVisible);
    if (filterPreset === 'noise') return NOISE_TABLE_RE.test(model.name);
    return true;
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
      {/* Left Column: Tables Configuration list */}
      <div className="lg:col-span-2 bg-card-bg border border-card-border rounded-2xl p-6.5 shadow-md space-y-6">
        <div>
          <h2 className="text-lg font-bold text-text-main">Dynamic Navigation Layout</h2>
          <p className="text-sm text-text-muted mt-1">Configure user-friendly labels and toggle visibility of tables/fields for admin users.</p>
        </div>

        {schemaSuccess && (
          <div className="bg-success-soft border border-success-line text-success-ink text-sm p-4 rounded-xl flex items-center gap-2.5">
            <Check className="h-4.5 w-4.5 text-success shrink-0" />
            <span className="font-semibold leading-relaxed">{schemaSuccess}</span>
          </div>
        )}
        {schemaError && (
          <div className="bg-danger-soft border border-danger-line text-danger-ink text-sm p-4 rounded-xl leading-relaxed">
            {schemaError}
          </div>
        )}

        {schemaModels.length > 0 ? (
          <div className="space-y-4 pt-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder={`Search across ${schemaModels.length} tables...`}
                  className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-card-border bg-card-bg text-xs sm:text-sm text-text-main"
                />
              </div>
              <span className="text-[11px] font-bold text-text-muted shrink-0">
                Showing {schemaModels.filter(matchesModelFilter).length} of {schemaModels.length} tables
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all' as const, label: `All (${schemaModels.length})` },
                  { id: 'visible' as const, label: `Visible Only (${schemaModels.filter(m => m.isVisible).length})` },
                  { id: 'hasHidden' as const, label: `Has Hidden Fields (${schemaModels.filter(m => (m.fields || []).some(f => !f.isVisible)).length})` },
                  { id: 'noise' as const, label: `Noise / Logs (${schemaModels.filter(m => NOISE_TABLE_RE.test(m.name)).length})` }
                ].map(pill => (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setFilterPreset(pill.id)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                      filterPreset === pill.id
                        ? 'border-accent bg-accent text-on-accent'
                        : 'border-card-border bg-surface-subtle text-text-muted hover:text-text-main'
                    }`}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>

              {(visibleNoiseCount > 0 || visibleSensitiveFieldCount > 0) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {visibleNoiseCount > 0 && (
                    <button
                      type="button"
                      onClick={handleBulkHideNoiseTables}
                      className="rounded-lg border border-warning-line bg-warning-soft px-2.5 py-1 text-[11px] font-bold text-warning-ink hover:bg-warning-subtle cursor-pointer"
                    >
                      Hide {visibleNoiseCount} Noise/Log Table{visibleNoiseCount === 1 ? '' : 's'}
                    </button>
                  )}
                  {visibleSensitiveFieldCount > 0 && (
                    <button
                      type="button"
                      onClick={handleBulkHideSensitiveFields}
                      className="rounded-lg border border-danger-line bg-danger-soft px-2.5 py-1 text-[11px] font-bold text-danger-ink hover:bg-danger-subtle cursor-pointer"
                    >
                      Hide {visibleSensitiveFieldCount} Secret Column{visibleSensitiveFieldCount === 1 ? '' : 's'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {schemaModels.map((model, mIdx) => {
              if (!matchesModelFilter(model)) {
                return null;
              }
              const isExpanded = !!expandedModels[model.id];
              return (
                <div key={model.id} className="border border-card-border bg-surface-subtle rounded-2xl overflow-hidden shadow-sm">
                  {/* Model header bar */}
                  <div className="p-4.5 flex items-center justify-between bg-surface-hover/40 hover:bg-surface-hover/80 transition-all select-none">
                    <div className="flex items-center gap-3.5 flex-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => toggleModelExpand(model.id)}
                        className="p-1.5 text-text-muted hover:text-text-main rounded-lg hover:bg-surface-hover transition-all"
                      >
                        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>
                      <span className="font-mono text-[10px] font-bold text-accent uppercase tracking-widest px-2.5 py-1 bg-card-bg border border-card-border rounded-lg">
                        {model.name}
                      </span>
                      <input
                        type="text"
                        value={model.displayName}
                        onChange={(e) => handleModelNameChange(mIdx, e.target.value)}
                        className="bg-transparent border border-transparent hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/20 text-text-main text-sm font-bold py-0.5 px-2 focus:outline-none focus-visible:outline-none w-52 transition-all rounded-lg"
                      />
                    </div>

                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => handleModelVisibilityChange(mIdx, !model.isVisible)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-full border transition-all cursor-pointer select-none ${
                          model.isVisible
                            ? 'bg-success-soft border-success-line text-success-ink hover:bg-success-subtle'
                            : 'bg-card-bg border-card-border text-text-muted hover:text-text-main'
                        }`}
                      >
                        {model.isVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        {model.isVisible ? 'Visible' : 'Hidden'}
                      </button>
                    </div>
                  </div>

                  {/* Fields list sub table */}
                  {isExpanded && (
                    <div className="p-5 bg-card-bg border-t border-card-border overflow-x-auto">
                      <table className="min-w-full divide-y divide-card-border text-xs text-text-main">
                        <thead>
                          <tr className="text-[10px] text-text-muted font-bold uppercase tracking-widest">
                            <th className="pb-3 text-left w-14">Show</th>
                            <th className="pb-3 text-left">DB Column</th>
                            <th className="pb-3 text-left">Friendly Label</th>
                            <th className="pb-3 text-left">Data Type</th>
                            <th className="pb-3 text-left">Role</th>
                            <th className="pb-3 text-left">Format</th>
                            <th className="pb-3 text-left">Keys</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-card-border">
                          {model.fields?.map((field: SchemaFieldMeta, fIdx: number) => (
                            <tr key={field.id} className="hover:bg-surface-subtle transition-colors">
                              <td className="py-3">
                                <input
                                  type="checkbox"
                                  checked={field.isVisible}
                                  onChange={(e) => handleFieldVisibilityChange(mIdx, fIdx, e.target.checked)}
                                  className="h-4.5 w-4.5 rounded border-card-border bg-card-bg text-accent focus:ring-focus cursor-pointer"
                                />
                              </td>
                              <td className="py-3 font-mono text-xs text-text-muted font-medium">{field.name}</td>
                              <td className="py-3">
                                <input
                                  type="text"
                                  value={field.displayName}
                                  onChange={(e) => handleFieldNameChange(mIdx, fIdx, e.target.value)}
                                  className="bg-transparent border border-transparent hover:border-card-border focus:border-accent focus:ring-2 focus:ring-accent/20 text-text-main text-xs py-0.5 px-2 focus:outline-none focus-visible:outline-none w-52 transition-all rounded-lg font-medium"
                                />
                              </td>
                              <td className="py-3 text-[10px] font-bold text-text-muted uppercase font-mono">{field.type}</td>
                              <td className="py-3">
                                <select
                                  value={field.semanticRole || 'dimension'}
                                  onChange={(e) => handleFieldRoleChange(mIdx, fIdx, e.target.value)}
                                  className="rounded-lg border border-card-border bg-card-bg px-2 py-1 text-[11px] font-medium text-text-main"
                                >
                                  <option value="metric">Metric</option>
                                  <option value="dimension">Dimension</option>
                                  <option value="date">Date</option>
                                  <option value="id">ID / Key</option>
                                  <option value="text">Text</option>
                                </select>
                              </td>
                              <td className="py-3">
                                <select
                                  value={field.displayFormat || 'default'}
                                  onChange={(e) => handleFieldFormatChange(mIdx, fIdx, e.target.value)}
                                  className="rounded-lg border border-card-border bg-card-bg px-2 py-1 text-[11px] font-medium text-text-main"
                                >
                                  <option value="default">Default</option>
                                  <option value="currency">Currency</option>
                                  <option value="number">Number</option>
                                  <option value="percent">Percent</option>
                                  <option value="date">Date</option>
                                </select>
                              </td>
                              <td className="py-3">
                                {field.isPrimaryKey && (
                                  <span className="text-[9px] font-extrabold uppercase bg-accent-soft text-accent-ink border border-accent-line px-2 py-0.5 rounded font-mono">
                                    🔑 Primary
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-16 border border-dashed border-card-border bg-surface-subtle rounded-2xl text-center text-text-muted font-medium">
            No schema detected yet. Please configure the MySQL connection or paste a Prisma schema first.
          </div>
        )}
      </div>

      {/* Right Column: Sticky Summary Sidebar Wrapper */}
      <div className="lg:col-span-1">
        <div className="lg:sticky lg:top-6 bg-card-bg border border-card-border rounded-2xl p-6 shadow-md space-y-5">
          <h3 className="text-sm font-bold text-text-main">Layout Summary</h3>
          <div className="divide-y divide-card-border text-xs font-semibold text-text-main space-y-3">
            <div className="flex justify-between pt-1">
              <span className="text-text-muted">Total Tables Detected</span>
              <span>{schemaModels.length}</span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Visible Tables (Sidebar)</span>
              <span>{schemaModels.filter((m) => m.isVisible).length}</span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Hidden Tables</span>
              <span>{schemaModels.filter((m) => !m.isVisible).length}</span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Hidden Columns</span>
              <span>
                {schemaModels.reduce(
                  (sum, m) => sum + (m.fields || []).filter((f) => !f.isVisible).length,
                  0
                )}
              </span>
            </div>
          </div>

          <div className="pt-4 border-t border-card-border">
            <button
              onClick={handleSchemaConfigSubmit}
              disabled={saveSchemaConfigMutation.isPending}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-3 text-sm font-bold text-on-accent shadow-lg transition-all cursor-pointer disabled:opacity-50"
            >
              <Save className="h-4.5 w-4.5" />
              Save Layout Configurations
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
