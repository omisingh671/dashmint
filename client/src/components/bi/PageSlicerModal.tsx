'use client';

import React, { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { X, Plus, Trash2, Loader2 } from 'lucide-react';
import api from '@/lib/api';
import { DashboardPageModel, SlicerConfig, safeParseJson } from '@/lib/biTypes';
import { SchemaModelMeta, getApiErrorMessage } from '@/lib/types';

interface PageSlicerModalProps {
  isOpen: boolean;
  onClose: () => void;
  page: DashboardPageModel;
  models: SchemaModelMeta[];
  onSaved: () => void;
}

export default function PageSlicerModal({
  isOpen,
  onClose,
  page,
  models,
  onSaved
}: PageSlicerModalProps) {
  const initialSlicers = useMemo(
    () => safeParseJson<SlicerConfig[]>(page.slicersJson, []),
    [page.slicersJson]
  );

  const [pageName, setPageName] = useState(page.name);
  const [slicers, setSlicers] = useState<SlicerConfig[]>(initialSlicers);
  const [newType, setNewType] = useState<'dateRange' | 'dropdown'>('dropdown');
  const [newTable, setNewTable] = useState(models[0]?.name || '');
  const [newField, setNewField] = useState('');
  const [error, setError] = useState('');

  const selectedModel = models.find(m => m.name === newTable);
  const candidateFields = (selectedModel?.fields || []).filter(f =>
    newType === 'dateRange'
      ? f.isVisible && f.semanticRole === 'date'
      : f.isVisible && f.semanticRole === 'dimension'
  );

  const saveMutation = useMutation({
    mutationFn: () =>
      api.put(`/pages/${page.id}`, {
        name: pageName.trim() || page.name,
        slicers
      }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to update page settings'));
    }
  });

  const handleAddSlicer = () => {
    const chosenField = newField || candidateFields[0]?.name;
    if (!newTable || !chosenField) return;
    const fMeta = selectedModel?.fields.find(f => f.name === chosenField);

    const next: SlicerConfig = {
      id: `sl_${newType}_${newTable}_${chosenField}`,
      type: newType,
      table: newTable,
      field: chosenField,
      label: fMeta?.displayName || chosenField,
      ...(newType === 'dateRange' ? { defaultPreset: 'all' } : {})
    };

    if (newType === 'dateRange') {
      setSlicers(prev => [next, ...prev.filter(s => s.type !== 'dateRange')]);
    } else {
      setSlicers(prev => [...prev, next]);
    }
    setNewField('');
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/40 backdrop-blur-xs p-4">
      <div className="bg-card-bg border border-card-border rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between border-b border-card-border pb-3">
          <h2 className="text-base font-black text-text-main">Page Title & Interactive Filters</h2>
          <button type="button" onClick={onClose} className="p-1 rounded-lg text-text-muted hover:text-text-main cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && <div className="bg-danger-soft border border-danger-line text-danger-ink text-xs p-3 rounded-xl">{error}</div>}

        <div>
          <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1">
            Page Tab Name
          </label>
          <input
            type="text"
            value={pageName}
            onChange={(e) => setPageName(e.target.value)}
            className="w-full rounded-xl border border-card-border px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
            Active Slicers on This Page
          </label>
          {slicers.length > 0 ? (
            <div className="space-y-2 max-h-40 overflow-y-auto">
              {slicers.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-subtle border border-card-border text-xs"
                >
                  <div>
                    <span className="font-bold text-text-main">{s.label}</span>
                    <span className="ml-2 text-[10px] font-mono text-text-muted">
                      ({s.type === 'dateRange' ? 'Date Range' : 'Dropdown'} · {s.table}.{s.field})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSlicers(prev => prev.filter(x => x.id !== s.id))}
                    className="p-1 text-danger hover:bg-danger-soft rounded cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-text-muted italic">No slicers configured yet.</p>
          )}
        </div>

        <div className="border-t border-card-border pt-4 space-y-2.5">
          <label className="block text-xs font-bold text-text-muted uppercase tracking-wider">
            Add Filter Slicer
          </label>
          <div className="grid grid-cols-3 gap-2">
            <select
              value={newType}
              onChange={(e) => {
                setNewType(e.target.value as 'dateRange' | 'dropdown');
                setNewField('');
              }}
              className="rounded-xl border border-card-border bg-card-bg px-2.5 py-2 text-xs font-semibold"
            >
              <option value="dropdown">Dropdown</option>
              <option value="dateRange">Date Range</option>
            </select>
            <select
              value={newTable}
              onChange={(e) => {
                setNewTable(e.target.value);
                setNewField('');
              }}
              className="rounded-xl border border-card-border bg-card-bg px-2.5 py-2 text-xs"
            >
              {models.map(m => (
                <option key={m.id} value={m.name}>
                  {m.displayName}
                </option>
              ))}
            </select>
            <select
              value={newField || candidateFields[0]?.name || ''}
              onChange={(e) => setNewField(e.target.value)}
              className="rounded-xl border border-card-border bg-card-bg px-2.5 py-2 text-xs"
            >
              {candidateFields.length === 0 ? (
                <option value="">No matching cols</option>
              ) : (
                candidateFields.map(f => (
                  <option key={f.id} value={f.name}>
                    {f.displayName}
                  </option>
                ))
              )}
            </select>
          </div>
          <button
            type="button"
            disabled={candidateFields.length === 0}
            onClick={handleAddSlicer}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-hover hover:bg-surface-hover text-xs font-bold text-text-main cursor-pointer disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" /> Add Slicer
          </button>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-card-border">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-text-muted bg-card-bg border border-card-border rounded-xl cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
            className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold text-on-accent bg-accent hover:bg-accent-hover rounded-xl cursor-pointer disabled:opacity-50"
          >
            {saveMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save Page Settings
          </button>
        </div>
      </div>
    </div>
  );
}
