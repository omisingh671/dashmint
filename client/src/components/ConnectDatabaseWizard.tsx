'use client';

import React, { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { isAxiosError } from 'axios';
import { type DataSourceSummary, type RelationSuggestionItem, getApiErrorMessage } from '@/lib/types';
import {
  Database,
  Check,
  X,
  ArrowRight,
  Sparkles,
  Loader2,
  PlugZap,
  LayoutDashboard,
  AlertCircle
} from 'lucide-react';
import { useRouter } from 'next/navigation';

interface ConnectDatabaseWizardProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type WizardSource = Pick<DataSourceSummary, 'id' | 'name' | 'database'>;
type SavedConnection = WizardSource & { tableCount: number; relationCount: number; ready: boolean };
type HiddenSensitiveField = { table: string; field: string };
type ScanSummary = {
  tableCount: number;
  linkCount: number;
  discoveryMode: string;
  hiddenSensitiveFields?: HiddenSensitiveField[];
};
type ScannedConnection = {
  source: WizardSource;
  scan: {
    tableCount: number;
    declaredCount: number;
    autoLinkedCount: number;
    discoveryMode: string;
    reviewNeeded: RelationSuggestionItem[];
    hiddenSensitiveFields?: HiddenSensitiveField[];
  };
};

const DOMAIN_OPTIONS = [
  { value: 'auto', label: 'Auto-Detect Industry' },
  { value: 'ecommerce', label: 'E-Commerce & D2C Retail' },
  { value: 'saas', label: 'SaaS & Subscription Software' },
  { value: 'crm', label: 'CRM & B2B Sales Pipeline' },
  { value: 'hotel', label: 'Hotel & Hospitality Management' },
  { value: 'rental', label: 'Property & Short-Term Rental' },
  { value: 'realestate', label: 'Real Estate & Construction' },
  { value: 'healthcare', label: 'Healthcare, Clinic & Pharma' },
  { value: 'edtech', label: 'EdTech, LMS & Education' },
  { value: 'logistics', label: 'Logistics, Fleet & Supply Chain' },
  { value: 'hr', label: 'HR, Payroll & Workforce' },
  { value: 'finance', label: 'Finance, Accounting & Banking' },
  { value: 'fintech', label: 'FinTech & Payments' },
  { value: 'insurance', label: 'Insurance & Claims' },
  { value: 'manufacturing', label: 'Manufacturing & Inventory (ERP)' },
  { value: 'restaurant', label: 'Restaurant, Food & POS' },
  { value: 'travel', label: 'Travel, Events & Ticketing' },
  { value: 'marketplace', label: 'Two-Sided Marketplace' },
  { value: 'telecom', label: 'Telecom & Utilities' },
  { value: 'media', label: 'Media, Content & Subscriptions' },
  { value: 'automotive', label: 'Automotive & Dealership' },
  { value: 'legal', label: 'Legal, Compliance & Operations' },
  { value: 'support', label: 'Customer Support & Helpdesk' },
  { value: 'nonprofit', label: 'Nonprofit, NGO & Donations' },
  { value: 'other', label: 'Other / Custom System' }
];

export default function ConnectDatabaseWizard({ isOpen, onClose, onSuccess }: ConnectDatabaseWizardProps) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<1 | 2 | 3>(1);

  const [name, setName] = useState('');
  const [domainHint, setDomainHint] = useState('auto');
  const [currencySymbol, setCurrencySymbol] = useState('');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('3306');
  const [username, setUsername] = useState('root');
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState('');
  const [sslEnabled, setSslEnabled] = useState(false);

  const [testInfo, setTestInfo] = useState<{ version: string; tableCount: number; isReadOnlyUser?: boolean } | null>(null);
  const [error, setError] = useState('');

  const [createdDataSource, setCreatedDataSource] = useState<WizardSource | null>(null);
  const [savedConnection, setSavedConnection] = useState<SavedConnection | null>(null);
  const [scanSummary, setScanSummary] = useState<ScanSummary | null>(null);
  const connectionRequest = useRef<AbortController | null>(null);
  const [reviewSuggestions, setReviewSuggestions] = useState<RelationSuggestionItem[]>([]);
  const [selectedReviewIdx, setSelectedReviewIdx] = useState<Record<number, boolean>>({});

  const [dashboardName, setDashboardName] = useState('');
  const [dashboardDesc, setDashboardDesc] = useState('');
  const [autoGenerateVisuals, setAutoGenerateVisuals] = useState(true);
  const [createdDashboard, setCreatedDashboard] = useState<{ id: string; name: string } | null>(null);

  const resetWizard = () => {
    setStep(1);
    setName('');
    setDomainHint('auto');
    setCurrencySymbol('₹');
    setHost('127.0.0.1');
    setPort('3306');
    setUsername('root');
    setPassword('');
    setDatabase('');
    setSslEnabled(false);
    setTestInfo(null);
    setError('');
    setCreatedDataSource(null);
    setSavedConnection(null);
    setScanSummary(null);
    setReviewSuggestions([]);
    setSelectedReviewIdx({});
    setDashboardName('');
    setDashboardDesc('');
    setAutoGenerateVisuals(true);
    setCreatedDashboard(null);
  };

  const handleClose = () => {
    connectionRequest.current?.abort();
    connectionRequest.current = null;
    queryClient.invalidateQueries({ queryKey: ['data-sources'] });
    resetWizard();
    onClose();
  };

  const connection = { host, port: Number(port), username, password, database, sslEnabled };

  function beginConnectionRequest(mutate: (signal: AbortSignal) => void) {
    if (connectionRequest.current) return;
    const controller = new AbortController();
    connectionRequest.current = controller;
    setError('');
    setSavedConnection(null);
    setTestInfo(null);
    mutate(controller.signal);
  }

  function releaseConnectionRequest(signal: AbortSignal) {
    if (connectionRequest.current?.signal === signal) connectionRequest.current = null;
  }

  function showScannedSource(source: WizardSource, summary: ScanSummary, suggestions: RelationSuggestionItem[]) {
    setCreatedDataSource(source);
    setCreatedDashboard(null);
    setScanSummary(summary);
    setReviewSuggestions(suggestions);
    setSelectedReviewIdx({});
    setDashboardName(`${source.name} Dashboard`);
    setPassword('');
    setError('');
    setSavedConnection(null);
    queryClient.invalidateQueries({ queryKey: ['data-sources'] });
    setStep(2);
  }

  const testMutation = useMutation({
    mutationFn: (signal: AbortSignal) => api.post('/data-sources/test', connection, { signal, timeout: 25000 }),
    onSuccess: (res, signal) => {
      if (signal.aborted) return;
      setTestInfo({
        version: res.data.version,
        tableCount: res.data.tableCount,
        isReadOnlyUser: res.data.isReadOnlyUser
      });
      setError('');
    },
    onError: (err: unknown, signal) => {
      if (signal.aborted) return;
      setError(getApiErrorMessage(err, 'Could not reach MySQL database'));
    },
    onSettled: (_data, _error, signal) => releaseConnectionRequest(signal)
  });

  const connectAndScanMutation = useMutation({
    mutationFn: (signal: AbortSignal) => api.post<ScannedConnection>('/data-sources/connect', {
      ...connection, name: name.trim() || undefined, domainHint, currencySymbol: currencySymbol || undefined
    }, { signal, timeout: 120000 }),
    onSuccess: ({ data }, signal) => {
      if (signal.aborted) return;
      const { source, scan } = data;
      showScannedSource(source, {
        tableCount: scan.tableCount,
        linkCount: scan.declaredCount + scan.autoLinkedCount,
        discoveryMode: scan.discoveryMode,
        hiddenSensitiveFields: scan.hiddenSensitiveFields
      }, scan.reviewNeeded);
    },
    onError: (err: unknown, signal) => {
      if (signal.aborted) return;
      if (isAxiosError<{ code?: string; source?: SavedConnection }>(err) && err.response?.data.code === 'SOURCE_EXISTS') {
        setSavedConnection(err.response.data.source ?? null);
      }
      setError(getApiErrorMessage(err, 'Failed to connect and scan database'));
    },
    onSettled: (_data, _error, signal) => releaseConnectionRequest(signal)
  });

  const confirmLinksAndContinue = useMutation({
    mutationFn: async () => {
      const chosen = reviewSuggestions.filter((_, idx) => !!selectedReviewIdx[idx]);
      if (chosen.length > 0 && createdDataSource) {
        await api.post(`/relations/${createdDataSource.id}/bulk`, {
          relations: chosen.map(c => ({
            fromTable: c.fromTable,
            fromColumn: c.fromColumn,
            toTable: c.toTable,
            toColumn: c.toColumn,
            confidence: c.confidence
          }))
        });
      }
    },
    onSuccess: () => {
      setError('');
      setStep(3);
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to save selected relationships'));
    }
  });

  const createDashboardMutation = useMutation({
    mutationFn: async () => {
      let dash = createdDashboard;
      if (!dash) {
        const res = await api.post<{ id: string; name?: string }>('/dashboards', {
          name: dashboardName.trim(),
          description: dashboardDesc.trim() || undefined,
          dataSourceId: createdDataSource?.id
        });
        dash = { id: res.data.id, name: dashboardName.trim() };
        setCreatedDashboard(dash);
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      }
      if (autoGenerateVisuals && createdDataSource?.id) {
        await api.post(`/dashboards/${dash.id}/auto-generate`, { replaceExisting: true });
      }
      return dash.id;
    },
    onSuccess: (newDashId) => {
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      queryClient.invalidateQueries({ queryKey: ['data-sources'] });
      if (onSuccess) onSuccess();
      handleClose();
      router.push(autoGenerateVisuals ? `/admin/dashboard/${newDashId}` : `/super-admin/dashboards/${newDashId}`);
    },
    onError: (err: unknown) => {
      setError(getApiErrorMessage(err, 'Failed to create dashboard'));
    }
  });

  if (!isOpen) return null;
  const connectionBusy = testMutation.isPending || connectAndScanMutation.isPending;

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white border border-card-border rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-7 py-5 border-b border-card-border flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-600 text-white rounded-xl shadow-sm">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-black text-text-main tracking-tight">Connect MySQL Database</h2>
              <p className="text-xs text-text-muted font-medium">
                Step {step} of 3:{' '}
                {step === 1
                  ? 'Connection Credentials'
                  : step === 2
                    ? 'Review Discovered Table Links'
                    : 'Create Your Working Dashboard'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close connection wizard"
            onClick={handleClose}
            className="text-text-muted hover:text-text-main p-1.5 hover:bg-slate-200/60 rounded-xl transition-all cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-7 py-3 bg-white border-b border-card-border flex items-center gap-3 text-xs font-bold">
          {[
            { num: 1, label: '1. Connect DB' },
            { num: 2, label: '2. Table Links' },
            { num: 3, label: '3. Launch Dashboard' }
          ].map((s, idx) => (
            <React.Fragment key={s.num}>
              <div
                className={`flex items-center gap-1.5 px-3 py-1 rounded-full border ${
                  step === s.num
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                    : step > s.num
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-slate-50 border-card-border text-slate-400'
                }`}
              >
                {step > s.num && <Check className="h-3.5 w-3.5" />}
                <span>{s.label}</span>
              </div>
              {idx < 2 && <div className="h-px flex-1 bg-card-border" />}
            </React.Fragment>
          ))}
        </div>

        <div className="p-7 overflow-y-auto flex-1 space-y-5">
          <div role="status">
            {step === 1 && connectionBusy && (
              <p className="text-sm text-text-muted">
                {connectAndScanMutation.isPending ? 'Connecting and scanning the database…' : 'Testing the connection…'}
              </p>
            )}
          </div>
          {error && (
            <div role="alert" className="bg-red-50 border border-red-200 text-red-800 text-xs p-3.5 rounded-xl flex items-start gap-2.5 font-medium">
              <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          {savedConnection && (
            <button
              type="button"
              className="rounded-xl border border-card-border px-3.5 py-2 text-sm font-semibold text-indigo-700 cursor-pointer"
              onClick={() => {
                if (savedConnection.ready) {
                  showScannedSource(savedConnection, {
                    tableCount: savedConnection.tableCount,
                    linkCount: savedConnection.relationCount,
                    discoveryMode: 'saved'
                  }, []);
                } else {
                  handleClose();
                  router.push(`/super-admin/data-sources/${savedConnection.id}`);
                }
              }}
            >
              {savedConnection.ready ? 'Use saved connection' : 'Open connection settings'}
            </button>
          )}

          {step === 1 && (
            <form
              id="wizard-step1-form"
              aria-busy={connectionBusy}
              onChange={() => {
                if (savedConnection) {
                  setSavedConnection(null);
                  setError('');
                }
              }}
              onSubmit={(e) => {
                e.preventDefault();
                beginConnectionRequest(connectAndScanMutation.mutate);
              }}
            >
              <fieldset disabled={connectionBusy} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="connection-name" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Friendly DB Name
                  </label>
                  <input
                    id="connection-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Hotel PMS, EdTech LMS, Store DB"
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  />
                </div>

                <div>
                  <label htmlFor="connection-domain" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Business / System Type
                  </label>
                  <select
                    id="connection-domain"
                    value={domainHint}
                    onChange={(e) => setDomainHint(e.target.value)}
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  >
                    {DOMAIN_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="connection-host" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    MySQL Host *
                  </label>
                  <input
                    id="connection-host"
                    type="text"
                    required
                    value={host}
                    onChange={(e) => {
                      setHost(e.target.value);
                      setTestInfo(null);
                    }}
                    placeholder="127.0.0.1"
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  />
                </div>

                <div>
                  <label htmlFor="connection-port" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Port *
                  </label>
                  <input
                    id="connection-port"
                    type="number"
                    required
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => {
                      setPort(e.target.value);
                      setTestInfo(null);
                    }}
                    placeholder="3306"
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  />
                </div>

                <div>
                  <label htmlFor="connection-username" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Username *
                  </label>
                  <input
                    id="connection-username"
                    type="text"
                    required
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setTestInfo(null);
                    }}
                    placeholder="root"
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  />
                </div>

                <div>
                  <label htmlFor="connection-password" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Password
                  </label>
                  <input
                    id="connection-password"
                    type="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setTestInfo(null);
                    }}
                    placeholder="••••••••"
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  />
                </div>

                <div>
                  <label htmlFor="connection-database" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Database Name *
                  </label>
                  <input
                    id="connection-database"
                    type="text"
                    required
                    value={database}
                    onChange={(e) => {
                      setDatabase(e.target.value);
                      setTestInfo(null);
                    }}
                    placeholder="e.g. hotel_pms_db"
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  />
                </div>

                <div>
                  <label htmlFor="connection-currency" className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                    Default currency (optional)
                  </label>
                  <select
                    id="connection-currency"
                    value={currencySymbol}
                    onChange={(e) => setCurrencySymbol(e.target.value)}
                    className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main"
                  >
                    <option value="">Choose later</option>
                    <option value="INR">INR — Indian rupee</option>
                    <option value="USD">USD — US dollar</option>
                    <option value="EUR">EUR — Euro</option>
                    <option value="GBP">GBP — British pound</option>
                  </select>
                  <p className="mt-1 text-xs text-text-muted">Set this only for amounts stored in one currency without a currency column.</p>
                </div>

                <div className="sm:col-span-2 flex items-center justify-between pt-1">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-text-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sslEnabled}
                      onChange={(e) => {
                        setSslEnabled(e.target.checked);
                        setTestInfo(null);
                      }}
                      className="h-4 w-4 rounded border-card-border text-indigo-600"
                    />
                    Require SSL Connection
                  </label>

                  <button
                    type="button"
                    disabled={!host.trim() || !username.trim() || !database.trim() || !port}
                    onClick={() => beginConnectionRequest(testMutation.mutate)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-card-border bg-slate-50 hover:bg-slate-100 text-xs font-bold text-text-main cursor-pointer disabled:opacity-50 transition-all"
                  >
                    {testMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="h-3.5 w-3.5 text-indigo-600" />
                    )}
                    Test Connection
                  </button>
                </div>

                {testInfo && (
                  <div role="status" className="sm:col-span-2 space-y-2">
                    <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-3.5 text-xs font-bold flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2">
                        <Check className="h-4 w-4 text-emerald-600 shrink-0" />
                        Connection verified! MySQL {testInfo.version} · {testInfo.tableCount} base tables found.
                      </span>
                      <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                        Session Read-Only Locked
                      </span>
                    </div>
                    {testInfo.isReadOnlyUser === false && (
                      <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3 text-[11px] font-medium flex items-start gap-2">
                        <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          This MySQL account has write privileges. Dashmint locks all sessions to{' '}
                          <span className="font-mono font-bold">READ ONLY</span>, and for production client DBs we recommend connecting with a{' '}
                          <span className="font-mono font-bold">SELECT</span>-only MySQL user.
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </fieldset>
            </form>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-slate-50 border border-card-border rounded-2xl p-4 text-center">
                  <div className="text-2xl font-black text-text-main">{scanSummary?.tableCount || 0}</div>
                  <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider mt-1">
                    Tables Scanned
                  </div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-center">
                  <div className="text-2xl font-black text-emerald-700">{scanSummary?.linkCount || 0}</div>
                  <div className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider mt-1">
                    Saved Links
                  </div>
                </div>
                <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 text-center">
                  <div className="text-2xl font-black text-indigo-700">{reviewSuggestions.length}</div>
                  <div className="text-[11px] font-bold text-indigo-700 uppercase tracking-wider mt-1">
                    Needs Review
                  </div>
                </div>
              </div>

              {scanSummary?.discoveryMode === 'unavailable' && (
                <p role="status" className="text-xs text-amber-900">
                  The database is saved with its declared foreign keys. Additional link suggestions are unavailable right now.
                </p>
              )}

              {(scanSummary?.hiddenSensitiveFields?.length ?? 0) > 0 && (
                <div role="status" className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs text-amber-950 space-y-1">
                  <p className="font-bold">
                    {scanSummary!.hiddenSensitiveFields!.length} sensitive column
                    {scanSummary!.hiddenSensitiveFields!.length === 1 ? ' was' : 's were'} hidden by default
                  </p>
                  <p className="text-amber-800">
                    Review or expose fields like{' '}
                    <span className="font-mono font-semibold">
                      {scanSummary!.hiddenSensitiveFields!.slice(0, 3).map(f => `${f.table}.${f.field}`).join(', ')}
                    </span>
                    {scanSummary!.hiddenSensitiveFields!.length > 3
                      ? ` and ${scanSummary!.hiddenSensitiveFields!.length - 3} more`
                      : ''}{' '}
                    in Data Model → Visible Tables before sharing.
                  </p>
                </div>
              )}

              {reviewSuggestions.length > 0 ? (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 text-xs font-bold text-text-main">
                    <Sparkles className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" />
                    <div>
                      <div>Optional: Check any extra links below that are genuinely related</div>
                      <p className="text-[11px] font-medium text-text-muted mt-0.5">
                        Confirmed links are already counted under Saved Links.
                      </p>
                    </div>
                  </div>

                  {(() => {
                    const selectedCount = reviewSuggestions.filter((_, i) => !!selectedReviewIdx[i]).length;
                    const allSelected = selectedCount === reviewSuggestions.length;
                    const isNameMatched = (reason: string) =>
                      reason.toLowerCase().includes('column name matches target table');
                    const nameMatchedCount = reviewSuggestions.filter(s => isNameMatched(s.reason)).length;

                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-slate-50 border border-card-border">
                        <label className="inline-flex items-center gap-2 text-xs font-bold text-text-main cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={() => {
                              if (allSelected) {
                                setSelectedReviewIdx({});
                              } else {
                                const next: Record<number, boolean> = {};
                                reviewSuggestions.forEach((_, i) => {
                                  next[i] = true;
                                });
                                setSelectedReviewIdx(next);
                              }
                            }}
                            className="h-4 w-4 rounded border-card-border text-indigo-600"
                          />
                          <span>Select All ({reviewSuggestions.length})</span>
                          {selectedCount > 0 && (
                            <span className="text-[11px] font-semibold text-indigo-600">
                              · {selectedCount} selected
                            </span>
                          )}
                        </label>

                        <div className="flex items-center gap-2 flex-wrap">
                          {nameMatchedCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const next: Record<number, boolean> = {};
                                reviewSuggestions.forEach((s, i) => {
                                  if (isNameMatched(s.reason)) next[i] = true;
                                });
                                setSelectedReviewIdx(next);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-bold text-indigo-700 cursor-pointer transition-colors"
                            >
                              Select Name-Matched ({nameMatchedCount})
                            </button>
                          )}
                          {selectedCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedReviewIdx({})}
                              className="px-2 py-1 rounded-lg text-[11px] font-bold text-text-muted hover:text-rose-600 cursor-pointer transition-colors"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                    {reviewSuggestions.map((sug, idx) => {
                      const checked = !!selectedReviewIdx[idx];
                      return (
                        <label
                          key={idx}
                          className={`flex items-start gap-3 p-3.5 rounded-2xl border cursor-pointer transition-all ${
                            checked
                              ? 'border-indigo-400 bg-indigo-50/40'
                              : 'border-card-border bg-white hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedReviewIdx((prev) => ({ ...prev, [idx]: !prev[idx] }))
                            }
                            className="mt-0.5 h-4 w-4 rounded border-card-border text-indigo-600"
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="text-xs font-bold text-text-main flex flex-wrap items-center gap-1.5">
                              <span>{sug.fromDisplayName}</span>
                              <span className="font-mono text-[11px] text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">
                                {sug.fromColumn}
                              </span>
                              <span className="text-slate-400">→</span>
                              <span className="text-emerald-700">{sug.toDisplayName}</span>
                              <span className="font-mono text-[11px] text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                                {sug.toColumn}
                              </span>
                            </div>
                            <p className="text-[11px] text-text-muted">{sug.reason}</p>
                            {sug.samplePreview && (
                              <p className="text-[11px] text-slate-600 bg-slate-50 px-2.5 py-1 rounded-lg border border-card-border inline-block">
                                Example: <span className="font-mono">{sug.samplePreview.sourceValue}</span> →{' '}
                                <span className="font-bold text-text-main">{sug.samplePreview.targetLabel}</span>
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="bg-emerald-50/60 border border-emerald-200 rounded-2xl p-6 text-center space-y-2">
                  <Check className="h-7 w-7 text-emerald-600 mx-auto" />
                  <p className="text-sm font-bold text-emerald-900">Database ready</p>
                  <p className="text-xs text-emerald-700">
                    You can review and edit links from Data Sources.
                  </p>
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <form
              id="wizard-step3-form"
              onSubmit={(e) => {
                e.preventDefault();
                createDashboardMutation.mutate();
              }}
              className="space-y-4"
            >
              <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 flex items-center gap-3 text-xs text-indigo-900">
                <LayoutDashboard className="h-5 w-5 text-indigo-600 shrink-0" />
                <div>
                  <span className="font-bold">Connected to:</span> {createdDataSource?.name} (
                  <span className="font-mono">{createdDataSource?.database}</span>). You can create additional dashboards from this same database later.
                </div>
              </div>

              {createdDashboard && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-2.5 text-xs text-amber-950">
                  <p className="font-bold">
                    Dashboard &ldquo;{createdDashboard.name}&rdquo; was created, but auto-generating visuals did not finish.
                  </p>
                  <p className="text-amber-800">
                    Retry visual generation without creating a duplicate dashboard, or open settings to finish configuring it.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = createdDashboard.id;
                        handleClose();
                        router.push(`/super-admin/dashboards/${targetId}`);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                    >
                      Open Dashboard Settings
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = createdDashboard.id;
                        handleClose();
                        router.push(`/admin/dashboard/${targetId}`);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                    >
                      Open Without Visuals
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Dashboard Name *
                </label>
                <input
                  type="text"
                  required
                  disabled={!!createdDashboard}
                  value={dashboardName}
                  onChange={(e) => setDashboardName(e.target.value)}
                  placeholder="e.g. Executive Sales Dashboard"
                  className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main disabled:bg-slate-50 disabled:text-text-muted"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  Description
                </label>
                <textarea
                  disabled={!!createdDashboard}
                  value={dashboardDesc}
                  onChange={(e) => setDashboardDesc(e.target.value)}
                  placeholder="What insights or team is this dashboard for?"
                  className="block w-full rounded-xl border border-card-border bg-white py-2.5 px-3.5 text-sm text-text-main h-24 resize-none disabled:bg-slate-50 disabled:text-text-muted"
                />
              </div>

              <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoGenerateVisuals}
                  onChange={(e) => setAutoGenerateVisuals(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-emerald-300 text-emerald-600"
                />
                <div className="text-xs">
                  <div className="font-bold text-emerald-950 flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                    Auto-generate Power BI charts, KPIs & filters
                  </div>
                  <div className="text-emerald-800/80 mt-0.5">
                    Automatically builds Executive Overview & domain pages so your dashboard works immediately.
                  </div>
                </div>
              </label>
            </form>
          )}
        </div>

        <div className="px-7 py-4 border-t border-card-border bg-slate-50/70 flex items-center justify-between">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2.5 text-xs font-bold text-text-muted hover:text-text-main bg-white border border-card-border rounded-xl cursor-pointer"
          >
            {step === 1 ? 'Cancel' : 'Finish Later'}
          </button>

          {step === 1 && (
            <button
              type="submit"
              form="wizard-step1-form"
              disabled={connectionBusy}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white shadow-md cursor-pointer disabled:opacity-50"
            >
              {connectAndScanMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Connecting & Scanning...
                </>
              ) : (
                <>
                  Connect & Auto-Scan
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          )}

          {step === 2 && (
            <button
              type="button"
              disabled={confirmLinksAndContinue.isPending}
              onClick={() => confirmLinksAndContinue.mutate()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white shadow-md cursor-pointer disabled:opacity-50"
            >
              {confirmLinksAndContinue.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  Continue to Dashboard Setup
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          )}

          {step === 3 && (
            <button
              type="submit"
              form="wizard-step3-form"
              disabled={createDashboardMutation.isPending || !dashboardName.trim()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white shadow-md cursor-pointer disabled:opacity-50"
            >
              {createDashboardMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Building Dashboard...
                </>
              ) : (
                <>
                  {createdDashboard
                    ? 'Retry Visual Generation'
                    : autoGenerateVisuals
                      ? 'Create & Launch Dashboard'
                      : 'Create Dashboard'}
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
