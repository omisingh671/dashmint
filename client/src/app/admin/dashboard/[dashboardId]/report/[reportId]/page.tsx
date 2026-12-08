'use client';

import { useParams } from 'next/navigation';
import ReportViewer from '@/components/ReportViewer';

export default function DashboardReportPage() {
  const { reportId } = useParams<{ reportId: string }>();
  return <ReportViewer key={reportId} reportId={reportId} />;
}
