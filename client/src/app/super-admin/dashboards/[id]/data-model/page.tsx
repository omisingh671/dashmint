'use client';

import React, { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Calculator, FileCode2, GitFork, Table } from 'lucide-react';
import PrismaTab from '../components/PrismaTab';
import SchemaTab from '../components/SchemaTab';
import RelationsTab from '../components/RelationsTab';
import MeasuresTab from '../components/MeasuresTab';
import { useDashboardConfig } from '../DashboardConfigContext';

type DataModelSection = 'tables' | 'relations' | 'prisma' | 'measures';

function DataModelContent() {
  const searchParams = useSearchParams();
  const { dashboardId, dashboard, refetch, hasUnsavedChanges, navigateWithDraftGuard } = useDashboardConfig();

  const sectionParam = searchParams.get('section');
  const activeSection: DataModelSection =
    sectionParam === 'prisma' || sectionParam === 'relations' || sectionParam === 'measures' ? sectionParam : 'tables';

  const baseHref = `/super-admin/dashboards/${dashboardId}/data-model`;
  const subSections: Array<{ id: DataModelSection; label: string; href: string; icon: React.ReactNode }> = [
    {
      id: 'tables',
      label: `Visible Tables (${dashboard?.models?.length || 0})`,
      href: `${baseHref}?section=tables`,
      icon: <Table className="h-3.5 w-3.5" />
    },
    {
      id: 'relations',
      label: `Table Links (${dashboard?.dataSource?.relations?.length || 0})`,
      href: `${baseHref}?section=relations`,
      icon: <GitFork className="h-3.5 w-3.5" />
    },
    {
      id: 'measures',
      label: 'Data Cleaning & KPIs',
      href: `${baseHref}?section=measures`,
      icon: <Calculator className="h-3.5 w-3.5" />
    },
    {
      id: 'prisma',
      label: 'Import Schema (Prisma)',
      href: `${baseHref}?section=prisma`,
      icon: <FileCode2 className="h-3.5 w-3.5" />
    }
  ];

  const handleSubLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, href: string, isCurrent: boolean) => {
    if (isCurrent) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (hasUnsavedChanges) {
      e.preventDefault();
      navigateWithDraftGuard(href);
    }
  };

  return (
    <div className="space-y-6">
      <div
        role="navigation"
        aria-label="Data model sections"
        className="inline-flex flex-wrap items-center gap-1.5 rounded-2xl border border-card-border bg-card-bg p-1.5 shadow-xs"
      >
        {subSections.map((sec) => {
          const isCurrent = activeSection === sec.id;
          return (
            <Link
              key={sec.id}
              href={sec.href}
              onClick={(e) => handleSubLinkClick(e, sec.href, isCurrent)}
              aria-current={isCurrent ? 'page' : undefined}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
                isCurrent
                  ? 'bg-accent text-on-accent shadow-xs'
                  : 'text-text-muted hover:bg-surface-subtle hover:text-text-main'
              }`}
            >
              {sec.icon}
              {sec.label}
            </Link>
          );
        })}
      </div>

      {activeSection === 'tables' && (
        <SchemaTab dashboardId={dashboardId} dashboard={dashboard} refetch={refetch} />
      )}
      {activeSection === 'relations' && (
        <RelationsTab dashboardId={dashboardId} dashboard={dashboard} />
      )}
      {activeSection === 'prisma' && (
        <PrismaTab dashboardId={dashboardId} refetch={refetch} />
      )}
      {activeSection === 'measures' && <MeasuresTab key={dashboardId} dashboardId={dashboardId} models={dashboard?.models ?? []} />}
    </div>
  );
}

export default function DashboardDataModelPage() {
  return (
    <Suspense
      fallback={
        <div className="bg-card-bg border border-card-border rounded-2xl p-8 text-sm text-text-muted">
          Loading Data Model…
        </div>
      }
    >
      <DataModelContent />
    </Suspense>
  );
}
