'use client';

import React from 'react';
import RecommendationsTab from '../components/RecommendationsTab';
import { useDashboardConfig } from '../DashboardConfigContext';

export default function DashboardRecommendationsPage() {
  const { dashboardId } = useDashboardConfig();
  return <RecommendationsTab dashboardId={dashboardId} />;
}
