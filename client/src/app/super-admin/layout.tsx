'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Database, LayoutDashboard, Pin, Server, Users } from 'lucide-react';
import WorkspaceShell, { SidebarGroupButton, SidebarLink, type WorkspaceUser } from '@/components/WorkspaceShell';
import api from '@/lib/api';
import { PinnedSourcesContext, usePinnedSourcePreference } from '@/lib/pinnedSources';
import type { DataSourceSummary } from '@/lib/types';

const platformLinks = [
  { label: 'Main Hub', href: '/super-admin', icon: LayoutDashboard },
  { label: 'Data Sources', href: '/super-admin/data-sources', icon: Server },
  { label: 'Dashboards', href: '/super-admin/dashboards', icon: Database },
  { label: 'Admin Users', href: '/super-admin/admins', icon: Users }
];

function SuperAdminWorkspace({ user, children, onLogout }: {
  user: WorkspaceUser;
  children: ReactNode;
  onLogout: () => void;
}) {
  const pathname = usePathname();
  const pins = usePinnedSourcePreference(user.id);
  const sources = useQuery<DataSourceSummary[]>({
    queryKey: ['data-sources'],
    queryFn: () => api.get<DataSourceSummary[]>('/data-sources').then(res => res.data),
    enabled: pins.ids.length > 0,
    staleTime: 30_000
  });
  const byId = new Map(sources.data?.map(source => [source.id, source]));
  const pinned = pins.ids.flatMap(id => {
    const source = byId.get(id);
    return source ? [source] : [];
  });

  return (
    <PinnedSourcesContext.Provider value={pins}>
      <WorkspaceShell
        user={user}
        homeHref="/super-admin"
        title="Platform Console"
        onLogout={onLogout}
        contentClassName="p-4 sm:p-6 lg:p-8"
        action={<span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success-ink"><span aria-hidden="true" className="size-1.5 rounded-full bg-success" />System Live</span>}
        navigation={({ collapsed, onNavigate, expand }) => (
          <>
            <div className="space-y-1">
              {!collapsed && <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-rail-muted">Platform</p>}
              {platformLinks.map(link => (
                <SidebarLink
                  key={link.href}
                  {...link}
                  active={pathname === link.href || (link.href !== '/super-admin' && pathname.startsWith(link.href + '/'))}
                  current={pathname === link.href}
                  collapsed={collapsed}
                  onNavigate={onNavigate}
                />
              ))}
            </div>
            {pinned.length > 0 && (
              <div data-sidebar-section="pins" className="space-y-1 border-t border-sidebar-border pt-3">
                {collapsed ? (
                  <SidebarGroupButton label="Pinned Sources" icon={Pin} onClick={() => expand('pins')} />
                ) : (
                  <>
                    <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-rail-muted">Pinned Sources</p>
                    {pinned.map(source => {
                      const href = `/super-admin/data-sources/${source.id}`;
                      return (
                        <SidebarLink
                          key={source.id}
                          href={href}
                          label={source.name}
                          icon={Pin}
                          active={pathname === href}
                          collapsed={false}
                          onNavigate={onNavigate}
                          detail={source._count && <span title="Tables" className="font-mono text-[11px]">{source._count.models}</span>}
                        />
                      );
                    })}
                  </>
                )}
              </div>
            )}
          </>
        )}
      >
        {children}
      </WorkspaceShell>
    </PinnedSourcesContext.Provider>
  );
}

export default function SuperAdminLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<WorkspaceUser | null>(null);

  useEffect(() => {
    api.get<{ user: WorkspaceUser }>('/auth/me')
      .then(({ data }) => {
        if (data.user.globalRole === 'SUPER_ADMIN') setUser(data.user);
        else router.push('/login');
      })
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

  return <SuperAdminWorkspace user={user} onLogout={handleLogout}>{children}</SuperAdminWorkspace>;
}
