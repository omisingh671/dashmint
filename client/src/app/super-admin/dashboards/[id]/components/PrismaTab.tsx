'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import api from '@/lib/api';
import { FileUp, Check } from 'lucide-react';
import { getApiErrorMessage } from '@/lib/types';
import { useDashboardConfig } from '../DashboardConfigContext';

interface PrismaTabProps {
  dashboardId: string;
  refetch: () => void;
}

export default function PrismaTab({ dashboardId, refetch }: PrismaTabProps) {
  const { setDirtyState } = useDashboardConfig();
  const [schemaText, setSchemaText] = useState('');
  const [prismaSuccess, setPrismaSuccess] = useState('');
  const [prismaError, setPrismaError] = useState('');

  const resetPrismaDraft = useCallback(() => setSchemaText(''), []);
  const isDirty = schemaText.trim().length > 0;

  useEffect(() => {
    setDirtyState('prisma', isDirty, resetPrismaDraft);
    return () => setDirtyState('prisma', false);
  }, [isDirty, resetPrismaDraft, setDirtyState]);

  const uploadPrismaMutation = useMutation({
    mutationFn: (text: string) =>
      api.post<{ hiddenSensitiveFields?: Array<{ table: string; field: string }> }>(
        `/dashboards/${dashboardId}/upload-schema`,
        { schemaText: text }
      ),
    onSuccess: (res) => {
      const hidden = res.data?.hiddenSensitiveFields || [];
      setPrismaSuccess(
        hidden.length > 0
          ? `Prisma schema parsed and synchronized. ${hidden.length} sensitive column(s) (${hidden.slice(0, 3).map(h => `${h.table}.${h.field}`).join(', ')}) were hidden by default for review.`
          : 'Prisma schema parsed and synchronized successfully.'
      );
      setPrismaError('');
      setSchemaText('');
      refetch();
    },
    onError: (err: unknown) => {
      setPrismaError(getApiErrorMessage(err, 'Prisma schema file parsing failed.'));
      setPrismaSuccess('');
    }
  });

  const handlePrismaSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPrismaSuccess('');
    setPrismaError('');
    uploadPrismaMutation.mutate(schemaText);
  };

  return (
    <div className="bg-card-bg border border-card-border rounded-2xl p-6.5 shadow-md space-y-6">
      <div>
        <h2 className="text-lg font-bold text-text-main">Upload Prisma Schema</h2>
        <p className="text-sm text-text-muted mt-1">Paste your schema.prisma file content. The parser will detect tables and properties without affecting your live database connection.</p>
      </div>

      {prismaSuccess && (
        <div className="bg-success-soft border border-success-line text-success-ink text-sm p-4 rounded-xl flex items-center gap-2.5">
          <Check className="h-4.5 w-4.5 text-success shrink-0" />
          <span className="font-semibold leading-relaxed">{prismaSuccess}</span>
        </div>
      )}
      {prismaError && (
        <div className="bg-danger-soft border border-danger-line text-danger-ink text-sm p-4 rounded-xl leading-relaxed">
          {prismaError}
        </div>
      )}

      <form onSubmit={handlePrismaSubmit} className="space-y-4">
        <textarea
          required
          value={schemaText}
          onChange={(e) => setSchemaText(e.target.value)}
          placeholder={`model User {\n  id    Int    @id @default(autoincrement())\n  email String @unique\n}`}
          className="block w-full rounded-2xl border border-card-border bg-surface-subtle p-4 text-text-main font-mono text-sm h-96 leading-relaxed focus:bg-card-bg"
        />

        <div className="pt-2 border-t border-card-border">
          <button
            type="submit"
            disabled={uploadPrismaMutation.isPending}
            className="inline-flex items-center gap-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 px-5 py-3 text-sm font-bold text-on-accent shadow-lg hover:shadow-xl transition-all cursor-pointer disabled:opacity-50"
          >
            <FileUp className="h-4.5 w-4.5" />
            {uploadPrismaMutation.isPending ? 'Syncing...' : 'Parse & Sync Prisma Schema'}
          </button>
        </div>
      </form>
    </div>
  );
}
