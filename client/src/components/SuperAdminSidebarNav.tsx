'use client';

import { Database, LayoutDashboard, PanelsTopLeft, ScrollText, Server, Users } from 'lucide-react';
import { SidebarLink } from './WorkspaceShell';

const PLATFORM_LINKS = [
  { label: 'Main Hub', href: '/super-admin', icon: LayoutDashboard },
  { label: 'Data Sources', href: '/super-admin/data-sources', icon: Server },
  { label: 'Dashboards', href: '/super-admin/dashboards', icon: Database },
  { label: 'Admin Users', href: '/super-admin/admins', icon: Users },
  { label: 'Audit Logs', href: '/super-admin/audit-logs', icon: ScrollText }
];

export function SuperAdminPlatformLinks({
  pathname,
  collapsed,
  onNavigate
}: {
  pathname: string;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  return (
    <>
      <div className="space-y-1">
        {!collapsed && (
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-rail-muted">
            Platform
          </p>
        )}
        {PLATFORM_LINKS.map(link => {
          const active =
            pathname === link.href ||
            (link.href !== '/super-admin' && pathname.startsWith(`${link.href}/`));
          return (
            <SidebarLink
              key={link.href}
              {...link}
              active={active}
              current={pathname === link.href}
              collapsed={collapsed}
              onNavigate={onNavigate}
            />
          );
        })}
      </div>
      <div className="space-y-1 border-t border-sidebar-border pt-3">
        {!collapsed && (
          <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-rail-muted">
            Portal
          </p>
        )}
        <SidebarLink
          href="/admin"
          label="Dashboards and Reports"
          icon={PanelsTopLeft}
          active={pathname === '/admin'}
          current={pathname === '/admin'}
          collapsed={collapsed}
          onNavigate={onNavigate}
        />
      </div>
    </>
  );
}
