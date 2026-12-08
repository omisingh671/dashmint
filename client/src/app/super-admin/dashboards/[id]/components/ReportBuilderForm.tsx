'use client';

import React, { useState } from 'react';
import { ChevronUp, ChevronDown, Trash2, Plus, GripVertical, Save } from 'lucide-react';
import { REPORT_PRESETS, ReportPreset } from '@/lib/presets';
import { SchemaModelMeta } from '@/lib/types';
import { ReportFilterItem, ReportJoinItem } from './reportPresetMapper';

interface ReportBuilderFormProps {
  models: SchemaModelMeta[];
  isEditing: boolean;
  isSubmitting: boolean;
  submitError: string;
  reportName: string;
  setReportName: (val: string) => void;
  reportDescription: string;
  setReportDescription: (val: string) => void;
  reportBaseTable: string;
  setReportBaseTable: (val: string) => void;
  reportJoins: ReportJoinItem[];
  setReportJoins: React.Dispatch<React.SetStateAction<ReportJoinItem[]>>;
  reportSelectedColumns: string[];
  setReportSelectedColumns: React.Dispatch<React.SetStateAction<string[]>>;
  reportColumnAliases: Record<string, string>;
  setReportColumnAliases: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  reportColumnFunctions: Record<string, string>;
  setReportColumnFunctions: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  reportDefaultSortColumn: string;
  setReportDefaultSortColumn: (val: string) => void;
  reportDefaultSortOrder: string;
  setReportDefaultSortOrder: (val: string) => void;
  reportFilters: ReportFilterItem[];
  setReportFilters: React.Dispatch<React.SetStateAction<ReportFilterItem[]>>;
  selectedPresetId: string;
  activePreset: ReportPreset | null;
  presetWarnings: string[];
  tableMappings: Record<string, string>;
  columnMappings: Record<string, string>;
  showMappingAssistant: boolean;
  setShowMappingAssistant: React.Dispatch<React.SetStateAction<boolean>>;
  onLoadPreset: (presetId: string) => void;
  onTableMapChange: (presetTable: string, actualTable: string) => void;
  onColumnMapChange: (presetColKey: string, actualCol: string) => void;
  onOpenSuggestions: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export default function ReportBuilderForm({
  models,
  isEditing,
  isSubmitting,
  submitError,
  reportName,
  setReportName,
  reportDescription,
  setReportDescription,
  reportBaseTable,
  setReportBaseTable,
  reportJoins,
  setReportJoins,
  reportSelectedColumns,
  setReportSelectedColumns,
  reportColumnAliases,
  setReportColumnAliases,
  reportColumnFunctions,
  setReportColumnFunctions,
  reportDefaultSortColumn,
  setReportDefaultSortColumn,
  reportDefaultSortOrder,
  setReportDefaultSortOrder,
  reportFilters,
  setReportFilters,
  selectedPresetId,
  activePreset,
  presetWarnings,
  tableMappings,
  columnMappings,
  showMappingAssistant,
  setShowMappingAssistant,
  onLoadPreset,
  onTableMapChange,
  onColumnMapChange,
  onOpenSuggestions,
  onSubmit,
  onCancel
}: ReportBuilderFormProps) {
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const visibleModels = models.filter(m => m.isVisible);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
      {/* Left Column: Form Content */}
      <div className="lg:col-span-2 bg-white border border-card-border rounded-2xl p-6.5 shadow-md space-y-6">
        <div className="border-b border-card-border pb-4">
          <h2 className="text-lg font-bold text-text-main">
            {isEditing ? 'Edit Custom Report' : 'Create Custom Report'}
          </h2>
          <p className="text-xs text-text-muted mt-1">
            Define report parameters, join tables, select fields, customize display order, and define default query constraints.
          </p>
        </div>

        <form id="report-form" onSubmit={onSubmit} className="space-y-6">
          {!isEditing && (
            <div className="bg-slate-50 border border-card-border p-4.5 rounded-2xl space-y-3 relative overflow-hidden shadow-xs">
              <div className="absolute top-0 left-0 bottom-0 w-1 bg-indigo-500" />
              <div className="flex flex-col gap-1.5 pl-2.5">
                <label className="block text-xs font-black text-indigo-700 uppercase tracking-widest font-mono">
                  Load Business Pack Preset
                </label>
                <p className="text-[10px] text-text-muted font-medium">
                  Select a predefined report preset or auto-generate recommended reports using database analysis.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 pl-2.5">
                <div className="max-w-sm flex-1 min-w-50">
                  <select
                    value={selectedPresetId}
                    onChange={(e) => onLoadPreset(e.target.value)}
                    className="block w-full rounded-xl border border-card-border bg-white py-2 px-3 text-xs text-text-main focus:border-indigo-500"
                  >
                    <option value="">-- Select Predefined Preset --</option>
                    {Object.entries(REPORT_PRESETS).map(([key, cat]) => (
                      <optgroup key={key} label={cat.label}>
                        {cat.presets.map((preset) => (
                          <option key={preset.id} value={preset.id}>{preset.name}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <span className="text-xs text-text-muted font-bold">OR</span>
                <button
                  type="button"
                  onClick={onOpenSuggestions}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl transition-all cursor-pointer shadow-sm active:scale-95"
                >
                  Auto-Suggest Reports
                </button>
              </div>

              {activePreset && (
                <div className="space-y-3 mt-3">
                  {presetWarnings.length === 0 ? (
                    <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] p-3.5 rounded-xl flex flex-col gap-1.5 leading-relaxed pl-2.5 shadow-sm">
                      <div className="font-bold flex items-center justify-between gap-1 w-full">
                        <span>Template Successfully Mapped to Your Schema</span>
                        <button
                          type="button"
                          onClick={() => setShowMappingAssistant(prev => !prev)}
                          className="text-[10px] text-indigo-700 font-bold hover:underline cursor-pointer"
                        >
                          {showMappingAssistant ? 'Hide Schema Mapping' : 'View / Edit Mappings'}
                        </button>
                      </div>
                      <p className="text-[10px] text-emerald-600 font-medium">
                        All preset tables and columns were matched automatically.
                      </p>
                    </div>
                  ) : (
                    <div className="bg-amber-50 border border-amber-200 text-amber-800 text-[11px] p-3.5 rounded-xl flex flex-col gap-1.5 leading-relaxed pl-2.5 shadow-sm">
                      <div className="font-bold flex items-center justify-between gap-1 w-full">
                        <span>Warning: Preset Mismatch Resolved via Auto-Mapper</span>
                        <button
                          type="button"
                          onClick={() => setShowMappingAssistant(prev => !prev)}
                          className="text-[10px] text-indigo-700 font-bold hover:underline cursor-pointer"
                        >
                          {showMappingAssistant ? 'Hide Schema Mapping' : 'Adjust Mapping Options'}
                        </button>
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-amber-700 font-semibold">
                        {presetWarnings.map((warn, i) => (
                          <li key={i}>{warn}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {(showMappingAssistant || presetWarnings.length > 0) && (
                    <div className="border border-slate-200 rounded-xl bg-white p-4.5 space-y-4 shadow-sm">
                      <div className="space-y-3">
                        <h4 className="text-[10px] font-black text-indigo-700 uppercase tracking-widest font-mono">Map Tables</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          {Object.keys(tableMappings).map(presetTable => (
                            <div key={presetTable} className="flex flex-col gap-1">
                              <label className="text-[10px] font-bold text-text-muted">
                                Template table <span className="font-mono bg-slate-100 px-1 py-0.5 rounded text-slate-800 font-black">{presetTable}</span> maps to:
                              </label>
                              <select
                                value={tableMappings[presetTable]}
                                onChange={(e) => onTableMapChange(presetTable, e.target.value)}
                                className="block w-full rounded-lg border border-card-border bg-slate-50 py-1.5 px-2.5 text-[11px] text-text-main focus:bg-white font-semibold"
                              >
                                {visibleModels.map(m => (
                                  <option key={m.id} value={m.name}>{m.displayName} ({m.name})</option>
                                ))}
                              </select>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-3 pt-3 border-t border-slate-100">
                        <h4 className="text-[10px] font-black text-indigo-700 uppercase tracking-widest font-mono">Map Columns</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          {Object.keys(columnMappings).map(colKey => {
                            const [presetTable, presetField] = colKey.split('.');
                            const actualTable = tableMappings[presetTable] || presetTable;
                            const model = models.find(m => m.name === actualTable);
                            const actualFields = model?.fields?.filter(f => f.isVisible) || [];

                            return (
                              <div key={colKey} className="flex flex-col gap-1">
                                <label className="text-[10px] font-bold text-text-muted">
                                  Template column <span className="font-mono bg-slate-100 px-1 py-0.5 rounded text-slate-800 font-black">{presetTable}.{presetField}</span> maps to:
                                </label>
                                <select
                                  value={columnMappings[colKey]}
                                  disabled={!actualTable}
                                  onChange={(e) => onColumnMapChange(colKey, e.target.value)}
                                  className="block w-full rounded-lg border border-card-border bg-slate-50 py-1.5 px-2.5 text-[11px] text-text-main focus:bg-white font-semibold disabled:opacity-50"
                                >
                                  {actualFields.map(f => (
                                    <option key={f.id} value={f.name}>{f.displayName} ({f.name})</option>
                                  ))}
                                </select>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Report Name</label>
              <input
                type="text"
                required
                value={reportName}
                onChange={(e) => setReportName(e.target.value)}
                placeholder="Order Details with Customers"
                className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Description</label>
              <input
                type="text"
                value={reportDescription}
                onChange={(e) => setReportDescription(e.target.value)}
                placeholder="Provides user orders alongside emails and profile data."
                className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-4 text-text-main placeholder-slate-400 sm:text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-2">Base Table</label>
              <select
                required
                disabled={isEditing}
                value={reportBaseTable}
                onChange={(e) => {
                  setReportBaseTable(e.target.value);
                  setReportJoins([]);
                  setReportSelectedColumns([]);
                  setReportColumnAliases({});
                  setReportFilters([]);
                }}
                className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-4 text-text-main sm:text-sm disabled:opacity-50"
              >
                <option value="">Select Table</option>
                {visibleModels.map(model => (
                  <option key={model.id} value={model.name}>{model.displayName} ({model.name})</option>
                ))}
              </select>
            </div>
          </div>

          {/* Joins Builder */}
          {reportBaseTable && (
            <div className="space-y-4 border-t border-card-border pt-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-text-main">Table Joins (Relational Connections)</h3>
                <button
                  type="button"
                  onClick={() => {
                    setReportJoins(prev => [...prev, { type: 'LEFT', relatedTable: '', fromColumn: '', toColumn: '' }]);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-card-border bg-white hover:bg-slate-50 text-indigo-600 rounded-xl transition-all cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Table Join
                </button>
              </div>

              {reportJoins.length > 0 ? (
                <div className="space-y-4">
                  {reportJoins.map((join, idx) => {
                    const participatingTables = Array.from(
                      new Set([reportBaseTable, ...reportJoins.slice(0, idx).map(j => j.relatedTable)].filter(Boolean))
                    );
                    const remainingTables = visibleModels
                      .filter(m => !participatingTables.includes(m.name) || m.name === join.relatedTable)
                      .map(m => m.name);

                    return (
                      <div key={idx} className="p-4 bg-slate-50 border border-card-border rounded-2xl flex flex-wrap gap-4 items-end">
                        <div className="w-28">
                          <label className="block text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">Join Type</label>
                          <select
                            value={join.type}
                            onChange={(e) => {
                              const nextJoins = [...reportJoins];
                              nextJoins[idx].type = e.target.value as 'LEFT' | 'INNER';
                              setReportJoins(nextJoins);
                            }}
                            className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main font-bold"
                          >
                            <option value="LEFT">LEFT JOIN</option>
                            <option value="INNER">INNER JOIN</option>
                          </select>
                        </div>

                        <div className="flex-1 min-w-37.5">
                          <label className="block text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">Join Table</label>
                          <select
                            required
                            value={join.relatedTable}
                            onChange={(e) => {
                              const nextJoins = [...reportJoins];
                              nextJoins[idx].relatedTable = e.target.value;
                              nextJoins[idx].toColumn = '';
                              setReportJoins(nextJoins);
                            }}
                            className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main"
                          >
                            <option value="">Select Table</option>
                            {remainingTables.map(tName => (
                              <option key={tName} value={tName}>
                                {models.find(m => m.name === tName)?.displayName || tName} ({tName})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex-1 min-w-37.5">
                          <label className="block text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">Source Column</label>
                          <select
                            required
                            value={join.fromColumn}
                            onChange={(e) => {
                              const nextJoins = [...reportJoins];
                              nextJoins[idx].fromColumn = e.target.value;
                              setReportJoins(nextJoins);
                            }}
                            className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main"
                          >
                            <option value="">Select Column</option>
                            {participatingTables.flatMap(tName => {
                              const fields = models.find(m => m.name === tName)?.fields?.filter(f => f.isVisible) || [];
                              return fields.map(f => (
                                <option key={`${tName}.${f.name}`} value={f.name}>
                                  {tName}.{f.name}
                                </option>
                              ));
                            })}
                          </select>
                        </div>

                        <div className="flex-1 min-w-37.5">
                          <label className="block text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">Target Column</label>
                          <select
                            required
                            disabled={!join.relatedTable}
                            value={join.toColumn}
                            onChange={(e) => {
                              const nextJoins = [...reportJoins];
                              nextJoins[idx].toColumn = e.target.value;
                              setReportJoins(nextJoins);
                            }}
                            className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main disabled:opacity-50"
                          >
                            <option value="">Select Column</option>
                            {models
                              .find(m => m.name === join.relatedTable)
                              ?.fields?.filter(f => f.isVisible)
                              .map(field => (
                                <option key={field.id} value={field.name}>{field.name}</option>
                              ))}
                          </select>
                        </div>

                        <button
                          type="button"
                          onClick={() => setReportJoins(prev => prev.filter((_, i) => i !== idx))}
                          className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer mb-0.5"
                        >
                          <Trash2 className="h-4.5 w-4.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-text-muted">No joins added. This report is restricted to querying the base table only.</p>
              )}
            </div>
          )}

          {/* Columns Selection */}
          {reportBaseTable && (
            <div className="space-y-4 border-t border-card-border pt-5">
              <h3 className="text-sm font-bold text-text-main">Select Columns to display</h3>

              <div className="space-y-4">
                {Array.from(new Set([reportBaseTable, ...reportJoins.map(j => j.relatedTable)].filter(Boolean))).map(tName => {
                  const model = models.find(m => m.name === tName);
                  if (!model) return null;

                  return (
                    <div key={tName} className="border border-card-border rounded-xl p-4 bg-slate-50/50">
                      <h4 className="text-xs font-bold text-indigo-700 uppercase tracking-widest font-mono mb-3">
                        {model.displayName} ({tName})
                      </h4>

                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                        {model.fields?.filter(f => f.isVisible).map(field => {
                          const colKey = `${tName}.${field.name}`;
                          const isChecked = reportSelectedColumns.includes(colKey);
                          return (
                            <div key={field.id} className="flex items-center justify-between gap-4 p-2 bg-white border border-card-border rounded-xl shadow-xs">
                              <label className="flex items-center gap-2.5 text-xs text-text-main font-semibold cursor-pointer select-none flex-1 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setReportSelectedColumns(prev => [...prev, colKey]);
                                    } else {
                                      setReportSelectedColumns(prev => prev.filter(c => c !== colKey));
                                    }
                                  }}
                                  className="h-4 w-4 rounded border-card-border text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                                />
                                <span className="truncate">
                                  {field.displayName} <span className="text-[10px] text-text-muted font-mono">({field.name})</span>
                                </span>
                              </label>

                              {isChecked && (
                                <input
                                  type="text"
                                  placeholder="Alias"
                                  value={reportColumnAliases[colKey] || ''}
                                  onChange={(e) =>
                                    setReportColumnAliases(prev => ({ ...prev, [colKey]: e.target.value }))
                                  }
                                  className="rounded-lg border border-card-border bg-slate-50 focus:bg-white py-1 px-2.5 text-xs text-text-main placeholder-slate-400 w-28"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Columns Order & Aggregations */}
          {reportBaseTable && reportSelectedColumns.length > 0 && (
            <div className="space-y-4 border-t border-card-border pt-5">
              <div>
                <h3 className="text-sm font-bold text-text-main">Selected Columns Order</h3>
                <p className="text-xs text-text-muted mt-0.5">Drag items or use arrows to rearrange sequence.</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {reportSelectedColumns.map((colKey, index) => {
                  const [tName, fName] = colKey.split('.');
                  const model = models.find(m => m.name === tName);
                  const field = model?.fields?.find(f => f.name === fName);
                  const displayName = field && model ? `${model.displayName} > ${field.displayName}` : colKey;
                  const isDragging = draggedIndex === index;

                  return (
                    <div
                      key={`${colKey}-${index}`}
                      draggable
                      onDragStart={(e) => {
                        setDraggedIndex(index);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDragEnter={() => {
                        if (draggedIndex === null || draggedIndex === index) return;
                        setReportSelectedColumns(prev => {
                          const next = [...prev];
                          const item = next[draggedIndex];
                          next.splice(draggedIndex, 1);
                          next.splice(index, 0, item);
                          return next;
                        });
                        setDraggedIndex(index);
                      }}
                      onDragEnd={() => setDraggedIndex(null)}
                      className={`flex items-center justify-between gap-4 p-3 bg-white border rounded-xl shadow-xs transition-all select-none ${
                        isDragging ? 'border-indigo-400 bg-indigo-50/20 opacity-50' : 'border-card-border hover:bg-slate-50/50'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="p-1 cursor-grab rounded text-slate-400">
                          <GripVertical className="h-4 w-4 shrink-0" />
                        </div>
                        <span className="text-xs font-bold text-text-muted font-mono w-5">{index + 1}.</span>
                        <span className="text-xs font-semibold text-text-main truncate">
                          {displayName} <span className="text-[10px] text-text-muted font-mono">({colKey})</span>
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <select
                          value={reportColumnFunctions[colKey] || 'NONE'}
                          onChange={(e) =>
                            setReportColumnFunctions(prev => ({ ...prev, [colKey]: e.target.value }))
                          }
                          className="rounded-lg border border-card-border bg-white py-1 px-2 text-xs text-text-main w-24"
                        >
                          <option value="NONE">None</option>
                          <option value="SUM">SUM</option>
                          <option value="COUNT">COUNT</option>
                          <option value="AVG">AVG</option>
                          <option value="MIN">MIN</option>
                          <option value="MAX">MAX</option>
                        </select>

                        <input
                          type="text"
                          placeholder="Alias"
                          value={reportColumnAliases[colKey] || ''}
                          onChange={(e) =>
                            setReportColumnAliases(prev => ({ ...prev, [colKey]: e.target.value }))
                          }
                          className="rounded-lg border border-card-border bg-white py-1 px-2.5 text-xs text-text-main w-32"
                        />

                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() =>
                            setReportSelectedColumns(prev => {
                              const next = [...prev];
                              const temp = next[index];
                              next[index] = next[index - 1];
                              next[index - 1] = temp;
                              return next;
                            })
                          }
                          className="p-1 text-indigo-600 hover:bg-indigo-50 rounded-lg disabled:opacity-30 cursor-pointer"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          disabled={index === reportSelectedColumns.length - 1}
                          onClick={() =>
                            setReportSelectedColumns(prev => {
                              const next = [...prev];
                              const temp = next[index];
                              next[index] = next[index + 1];
                              next[index + 1] = temp;
                              return next;
                            })
                          }
                          className="p-1 text-indigo-600 hover:bg-indigo-50 rounded-lg disabled:opacity-30 cursor-pointer"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Filters Selection */}
          {reportBaseTable && reportSelectedColumns.length > 0 && (
            <div className="space-y-4 border-t border-card-border pt-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-text-main">Default Query Filters</h3>
                <button
                  type="button"
                  onClick={() =>
                    setReportFilters(prev => [...prev, { table: '', field: '', operator: 'equals', value: '' }])
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-card-border bg-white hover:bg-slate-50 text-indigo-600 rounded-xl cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Query Filter
                </button>
              </div>

              {reportFilters.length > 0 ? (
                <div className="grid grid-cols-1 gap-3">
                  {reportFilters.map((filter, idx) => (
                    <div key={idx} className="p-3.5 bg-slate-50 border border-card-border rounded-xl flex flex-wrap gap-4 items-center">
                      <div className="flex-1 min-w-45">
                        <select
                          required
                          value={filter.table && filter.field ? `${filter.table}.${filter.field}` : ''}
                          onChange={(e) => {
                            const [table, field] = e.target.value ? e.target.value.split('.') : ['', ''];
                            const nextFilters = [...reportFilters];
                            nextFilters[idx].table = table;
                            nextFilters[idx].field = field;
                            setReportFilters(nextFilters);
                          }}
                          className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main font-semibold"
                        >
                          <option value="">Select Column</option>
                          {reportSelectedColumns.map((colKey, optionIndex) => {
                            const [t, f] = colKey.split('.');
                            const friendlyT = models.find(m => m.name === t)?.displayName || t;
                            const friendlyF = models.find(m => m.name === t)?.fields?.find(fld => fld.name === f)?.displayName || f;
                            return (
                              <option key={`${colKey}-${optionIndex}`} value={colKey}>
                                {friendlyT} - {friendlyF}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div className="w-32">
                        <select
                          value={filter.operator}
                          onChange={(e) => {
                            const nextFilters = [...reportFilters];
                            nextFilters[idx].operator = e.target.value as ReportFilterItem['operator'];
                            setReportFilters(nextFilters);
                          }}
                          className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main font-bold"
                        >
                          <option value="equals">Equals (=)</option>
                          <option value="contains">Contains (LIKE)</option>
                          <option value="greaterThan">Greater Than (&gt;)</option>
                          <option value="lessThan">Less Than (&lt;)</option>
                        </select>
                      </div>

                      <div className="flex-1 min-w-37.5">
                        <input
                          type="text"
                          required
                          value={filter.value}
                          onChange={(e) => {
                            const nextFilters = [...reportFilters];
                            nextFilters[idx].value = e.target.value;
                            setReportFilters(nextFilters);
                          }}
                          placeholder="Constraint value..."
                          className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => setReportFilters(prev => prev.filter((_, i) => i !== idx))}
                        className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl cursor-pointer"
                      >
                        <Trash2 className="h-4.5 w-4.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-text-muted">No filters. All matching rows will be retrieved.</p>
              )}
            </div>
          )}

          {/* Default Sorting Configuration */}
          {reportBaseTable && reportSelectedColumns.length > 0 && (
            <div className="space-y-4 border-t border-card-border pt-5">
              <div>
                <h3 className="text-sm font-bold text-text-main">Default Sorting Configuration</h3>
                <p className="text-xs text-text-muted mt-0.5">Define the default sorting criteria when loaded by admins.</p>
              </div>
              <div className="flex flex-wrap gap-4 items-center bg-slate-50 border border-card-border p-4.5 rounded-2xl">
                <div className="flex-1 min-w-50">
                  <label className="block text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">Sort By Column</label>
                  <select
                    value={reportDefaultSortColumn}
                    onChange={(e) => setReportDefaultSortColumn(e.target.value)}
                    className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main"
                  >
                    <option value="">-- No Default Sorting --</option>
                    {reportSelectedColumns.map((colKey, optionIndex) => {
                      const [t, f] = colKey.split('.');
                      const friendlyT = models.find(m => m.name === t)?.displayName || t;
                      const friendlyF = models.find(m => m.name === t)?.fields?.find(fld => fld.name === f)?.displayName || f;
                      return (
                        <option key={`${colKey}-${optionIndex}`} value={colKey}>
                          {friendlyT} - {friendlyF}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="w-40">
                  <label className="block text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">Sort Order</label>
                  <select
                    value={reportDefaultSortOrder}
                    onChange={(e) => setReportDefaultSortOrder(e.target.value)}
                    className="block w-full rounded-xl border border-card-border bg-white py-1.5 px-3 text-xs text-text-main font-bold"
                  >
                    <option value="ASC">Ascending (ASC)</option>
                    <option value="DESC">Descending (DESC)</option>
                  </select>
                </div>
              </div>
            </div>
          )}
        </form>
      </div>

      {/* Right Column: Sticky Summary */}
      <div className="lg:col-span-1">
        <div className="lg:sticky lg:top-6 bg-white border border-card-border rounded-2xl p-6 shadow-md space-y-5">
          <h3 className="text-sm font-bold text-text-main">Report Configuration Summary</h3>

          <div className="divide-y divide-card-border text-xs font-semibold text-text-main space-y-3">
            <div className="flex justify-between pt-1">
              <span className="text-text-muted">Report Name</span>
              <span className="truncate max-w-45 font-bold text-right" title={reportName || 'Untitled Report'}>
                {reportName || 'Untitled Report'}
              </span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Base Table</span>
              <span className="font-mono text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                {reportBaseTable || 'None Selected'}
              </span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Table Joins</span>
              <span>{reportJoins.length} active join(s)</span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Columns Selected</span>
              <span className={reportSelectedColumns.length === 0 ? 'text-red-500 font-bold' : 'text-emerald-600 font-bold'}>
                {reportSelectedColumns.length} selected
              </span>
            </div>
            <div className="flex justify-between pt-3">
              <span className="text-text-muted">Default Filters</span>
              <span>{reportFilters.length} filter(s)</span>
            </div>
          </div>

          <div className="pt-5 border-t border-card-border flex flex-col gap-3">
            <div>
              <div aria-live="polite">
                {submitError && <p className="mb-3 rounded-lg bg-red-50 p-3 text-xs text-red-800">{submitError}</p>}
              </div>
              <button
                type="submit"
                form="report-form"
                disabled={isSubmitting || !reportName || !reportBaseTable || reportSelectedColumns.length === 0}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 px-5 py-3 text-sm font-bold text-white shadow-md transition-all cursor-pointer disabled:opacity-50"
              >
                <Save className="h-4.5 w-4.5" />
                {isEditing ? 'Update Report Configuration' : 'Create Report Configuration'}
              </button>
            </div>

            <button
              type="button"
              onClick={onCancel}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-bold text-text-muted hover:text-text-main border border-card-border rounded-xl bg-white hover:bg-slate-50 transition-all cursor-pointer"
            >
              Cancel
            </button>

            {(!reportName || !reportBaseTable || reportSelectedColumns.length === 0) && (
              <div className="text-[10px] text-red-500 leading-normal bg-red-50/50 p-2.5 rounded-lg border border-red-100/50 space-y-0.5">
                {!reportName && <div>• Report name is required</div>}
                {!reportBaseTable && <div>• Base table is required</div>}
                {reportSelectedColumns.length === 0 && <div>• Select at least one column</div>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
