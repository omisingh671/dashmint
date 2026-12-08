'use client';

import { useParams } from 'next/navigation';
import Link from 'next/link';
import ReportViewer from '@/components/ReportViewer';

export default function AssignedReportPage() {
  const { reportId } = useParams<{ reportId: string }>();
  return (
    <div className="flex flex-1 min-w-0 flex-col">
      <Link href="/admin" className="self-start px-6 pt-5 text-sm font-semibold text-indigo-700 hover:underline lg:px-10">
        Back to dashboards and reports
      </Link>
      <ReportViewer key={reportId} reportId={reportId} />
    </div>
  );
}
