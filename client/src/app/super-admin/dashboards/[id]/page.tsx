'use client';

import React, { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import ConnectionTab from './components/ConnectionTab';
import { useDashboardConfig } from './DashboardConfigContext';

function ConnectionPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { dashboardId, dashboard, refetch } = useDashboardConfig();

  const legacyTab = searchParams.get('tab');

  useEffect(() => {
    if (!legacyTab) return;
    const base = `/super-admin/dashboards/${dashboardId}`;
    if (legacyTab === 'reports') {
      router.replace(`${base}/reports`);
    } else if (legacyTab === 'prisma') {
      router.replace(`${base}/data-model?section=prisma`);
    } else if (legacyTab === 'schema') {
      router.replace(`${base}/data-model?section=tables`);
    } else if (legacyTab === 'relations') {
      router.replace(`${base}/data-model?section=relations`);
    }
  }, [legacyTab, dashboardId, router]);

  if (legacyTab && ['reports', 'prisma', 'schema', 'relations'].includes(legacyTab)) {
    return (
      <div className="flex items-center justify-center p-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
      </div>
    );
  }

  return <ConnectionTab dashboardId={dashboardId} dashboard={dashboard} refetch={refetch} />;
}

export default function DashboardConnectionPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" />
        </div>
      }
    >
      <ConnectionPageContent />
    </Suspense>
  );
}
