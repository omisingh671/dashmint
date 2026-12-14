'use client';

import React from 'react';
import AccessTab from '../components/AccessTab';
import { useDashboardConfig } from '../DashboardConfigContext';

export default function DashboardAccessPage() {
  const { dashboardId } = useDashboardConfig();
  return <AccessTab dashboardId={dashboardId} />;
}
