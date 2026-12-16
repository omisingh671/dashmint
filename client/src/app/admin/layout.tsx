'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, ChevronDown, ChevronRight, Layers, PanelsTopLeft, Search, Table } from 'lucide-react';
import WorkspaceShell, { SidebarGroupButton, SidebarLink, type SidebarNavigation, type WorkspaceUser } from '@/components/WorkspaceShell';
import { SuperAdminPlatformLinks } from '@/components/SuperAdminSidebarNav';
import api from '@/lib/api';
import { formatDisplayName } from '@/lib/utils';
import type { SchemaModelMeta } from '@/lib/types';
import { AdminViewerContext } from './AdminViewerContext';

interface DashboardLayoutData {
  id: string;
  name: string;
  canManageDashboard?: boolean;
  canReadDetail?: boolean;
  models?: SchemaModelMeta[];
}

interface ReportSummary {
  id: string;
  name: string;
}

interface TableSidebarState {
  dashboardId: string;
  open: boolean;
  filter: string;
}

function DashboardNavigation({ dashboard, reports, onNavigate, tableState, onTableStateChange }: {
  dashboard: DashboardLayoutData;
  reports?: ReportSummary[];
  onNavigate?: () => void;
  tableState: TableSidebarState | null;
  onTableStateChange: (state: TableSidebarState) => void;
}) {
  const pathname = usePathname();
  const { open, filter } = tableState?.dashboardId === dashboard.id ? tableState : { open: false, filter: '' };
  const root = `/admin/dashboard/${dashboard.id}`;
  const visibleModels = dashboard.models?.filter(model => model.isVisible) ?? [];
  const term = filter.trim().toLowerCase();
  const matching = visibleModels.filter(model => model.name.toLowerCase().includes(term) || model.displayName?.toLowerCase().includes(term));

  return (
    <div data-sidebar-section="dashboard" className="space-y-4 border-t border-sidebar-border pt-3">
      <div className="space-y-1">
        <p title={dashboard.name} className="truncate px-2 pb-1 text-xs font-semibold text-rail-ink">{dashboard.name}</p>
        <SidebarLink href={root} label="Overview" icon={BarChart3} active={pathname === root} collapsed={false} onNavigate={onNavigate} />
      </div>
      <div className="space-y-1">
        <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-rail-muted">Reports ({reports?.length ?? 0})</p>
        {reports?.map(report => {
          const href = `${root}/report/${report.id}`;
          return <SidebarLink key={report.id} href={href} label={report.name} icon={Layers} active={pathname === href} collapsed={false} onNavigate={onNavigate} />;
        })}
        {reports?.length === 0 && <p className="px-2 py-1 text-xs text-rail-muted">No assigned reports.</p>}
      </div>
      {(dashboard.canManageDashboard || dashboard.canReadDetail !== false) && (
        <div className="space-y-1">
          <button type="button" aria-expanded={open} onClick={() => onTableStateChange({ dashboardId: dashboard.id, open: !open, filter })} className="flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[11px] font-semibold uppercase tracking-wider text-rail-muted hover:text-rail-ink">
            Data Explorer ({visibleModels.length})
            {open ? <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />}
          </button>
          {open && (
            <>
              {visibleModels.length > 8 && (
                <div className="relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-rail-muted" />
                  <input type="search" aria-label="Filter database tables" placeholder="Filter tables..." value={filter} onChange={event => onTableStateChange({ dashboardId: dashboard.id, open, filter: event.target.value })} className="w-full rounded-lg border border-rail-control bg-rail-surface py-1.5 pl-8 pr-2 text-xs text-rail-ink placeholder:text-rail-muted" />
                </div>
              )}
              {matching.map(model => {
                const href = `${root}/${model.name}`;
                return <SidebarLink key={model.id ?? model.name} href={href} label={formatDisplayName(model.displayName || model.name)} icon={Table} active={pathname === href} collapsed={false} onNavigate={onNavigate} />;
              })}
              {term && !matching.length && <p className="px-2 py-1 text-xs text-rail-muted">No matching tables.</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function AdminWorkspace({ user, children, onLogout }: { user: WorkspaceUser; children: ReactNode; onLogout: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const { dashboardId } = useParams<{ dashboardId?: string }>();
  const [tableState, setTableState] = useState<TableSidebarState | null>(null);
  const dashboard = useQuery<DashboardLayoutData>({
    queryKey: ['dashboard', dashboardId],
    queryFn: () => api.get<DashboardLayoutData>(`/dashboards/${dashboardId}`).then(res => res.data),
    enabled: Boolean(dashboardId)
  });
  const reports = useQuery<ReportSummary[]>({
    queryKey: ['portal-reports', dashboardId],
    queryFn: () => api.get<ReportSummary[]>('/reports', { params: { dashboardId } }).then(res => res.data),
    enabled: Boolean(dashboardId && dashboard.data)
  });

  useEffect(() => {
    if (dashboardId && dashboard.isError) router.push('/admin');
  }, [dashboardId, dashboard.isError, router]);

  return (
    <WorkspaceShell
      user={user}
      homeHref="/admin"
      title={dashboard.data?.name || 'Analytics Portal'}
      onLogout={onLogout}
      navigation={({ collapsed, onNavigate, expand }: SidebarNavigation) => (
        <>
          {user.globalRole === 'SUPER_ADMIN' ? (
            <SuperAdminPlatformLinks pathname={pathname} collapsed={collapsed} onNavigate={onNavigate} />
          ) : (
            <div className="space-y-1">
              <SidebarLink href="/admin" label="Dashboards and Reports" icon={PanelsTopLeft} active={pathname === '/admin'} collapsed={collapsed} onNavigate={onNavigate} />
            </div>
          )}
          {dashboardId && dashboard.data && !dashboard.isError && (collapsed ? (
            <div className="border-t border-sidebar-border pt-3">
              <SidebarGroupButton label="Dashboard Reports and Tables" icon={BarChart3} onClick={() => expand('dashboard')} />
            </div>
          ) : (
            <DashboardNavigation dashboard={dashboard.data} reports={reports.data} onNavigate={onNavigate} tableState={tableState} onTableStateChange={setTableState} />
          ))}
        </>
      )}
    >
      {dashboardId && (!dashboard.data || dashboard.isError)
        ? <div role="status" className="grid flex-1 place-items-center p-12"><div className="size-8 animate-spin rounded-full border-4 border-accent border-t-transparent" /><span className="sr-only">Loading dashboard...</span></div>
        : children}
    </WorkspaceShell>
  );
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<WorkspaceUser | null>(null);

  useEffect(() => {
    api.get<{ user: WorkspaceUser }>('/auth/me')
      .then(({ data }) => setUser(data.user))
      .catch(() => router.push('/login'));
  }, [router]);

  async function handleLogout() {
    try {
      await api.post('/auth/logout');
    } catch (error) {
      console.error('Logout failed:', error);
    }
    router.push('/login');
  }

  if (!user) {
    return (
      <div role="status" className="flex min-h-screen flex-1 flex-col items-center justify-center gap-4">
        <div className="size-8 animate-spin rounded-full border-4 border-accent border-t-transparent" />
        <p className="text-text-muted">Verifying session...</p>
      </div>
    );
  }

  return (
    <AdminViewerContext.Provider value={user.id}>
      <AdminWorkspace user={user} onLogout={handleLogout}>{children}</AdminWorkspace>
    </AdminViewerContext.Provider>
  );
}
