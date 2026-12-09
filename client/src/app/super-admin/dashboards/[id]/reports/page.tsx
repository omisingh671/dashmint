'use client';

import React, { Suspense } from 'react';
import ReportsTab from '../components/ReportsTab';
import { useDashboardConfig } from '../DashboardConfigContext';

function ReportBuilderContent() {
  const { dashboardId, dashboard } = useDashboardConfig();
  return <ReportsTab dashboardId={dashboardId} dashboard={dashboard} />;
}

export default function DashboardReportBuilderPage() {
  return (
    <Suspense
      fallback={
        <div className="bg-card-bg border border-card-border rounded-2xl p-8 text-sm text-text-muted">
          Loading Report Builder…
        </div>
      }
    >
      <ReportBuilderContent />
    </Suspense>
  );
}
