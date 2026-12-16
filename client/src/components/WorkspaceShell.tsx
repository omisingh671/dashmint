'use client';

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import Link from 'next/link';
import { KeyRound, LogOut, Menu, PanelLeftClose, PanelLeftOpen, X, type LucideIcon } from 'lucide-react';
import ThemePicker from './ThemePicker';
import ChangePasswordModal from './ChangePasswordModal';

export interface WorkspaceUser {
  id: string;
  email: string;
  globalRole: 'SUPER_ADMIN' | 'ADMIN';
}

export interface SidebarNavigation {
  collapsed: boolean;
  onNavigate?: () => void;
  expand: (sectionId: string) => void;
}

export function SidebarLink({ href, label, icon: Icon, active, current = active, collapsed, onNavigate, detail }: {
  href: string;
  label: string;
  icon: LucideIcon;
  active?: boolean;
  current?: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
  detail?: ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={event => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) onNavigate?.();
      }}
      aria-current={current ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      title={label}
      className={`flex min-h-9 items-center gap-2.5 rounded-lg text-sm font-medium transition-colors ${collapsed ? 'justify-center' : 'px-3'} ${active ? 'bg-accent font-semibold text-on-accent' : 'text-rail-muted hover:bg-rail-surface hover:text-rail-ink'}`}
    >
      <Icon aria-hidden="true" className="size-4.5 shrink-0" />
      {!collapsed && <><span className="min-w-0 flex-1 truncate">{label}</span>{detail}</>}
    </Link>
  );
}

export function SidebarGroupButton({ label, icon: Icon, onClick }: { label: string; icon: LucideIcon; onClick: () => void }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className="flex min-h-9 w-full items-center justify-center rounded-lg text-rail-muted hover:bg-rail-surface hover:text-rail-ink">
      <Icon aria-hidden="true" className="size-4.5" />
    </button>
  );
}

function SidebarContent({ user, homeHref, isCollapsed, mobile = false, controlRef, onControl, onNavigate, expand, navigation, onChangePassword, onLogout }: {
  user: WorkspaceUser;
  homeHref: string;
  isCollapsed: boolean;
  mobile?: boolean;
  controlRef: Ref<HTMLButtonElement>;
  onControl: () => void;
  onNavigate?: () => void;
  expand: SidebarNavigation['expand'];
  navigation: (options: SidebarNavigation) => ReactNode;
  onChangePassword: () => void;
  onLogout: () => void;
}) {
  return (
    <>
      <div className={`flex shrink-0 items-center gap-2 ${isCollapsed ? 'flex-col' : 'justify-between'}`}>
        <Link href={homeHref} onClick={onNavigate} aria-label="DashMint home" className="flex min-w-0 items-center gap-2.5 rounded-lg font-display text-lg font-bold tracking-tight text-rail-ink">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-rail-accent text-base text-sidebar-bg" aria-hidden="true">D</span>
          {!isCollapsed && <span>DashMint</span>}
        </Link>
        <button
          type="button"
          ref={controlRef}
          aria-label={mobile ? 'Close navigation' : isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={mobile ? undefined : isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={mobile ? undefined : !isCollapsed}
          onClick={onControl}
          className="grid size-8 shrink-0 place-items-center rounded-lg border border-rail-control bg-rail-surface text-rail-muted hover:text-rail-ink"
        >
          {mobile ? <X aria-hidden="true" className="size-4" /> : isCollapsed ? <PanelLeftOpen aria-hidden="true" className="size-4" /> : <PanelLeftClose aria-hidden="true" className="size-4" />}
        </button>
      </div>

      <nav aria-label="Workspace" className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-1 -m-1 scrollbar-thin">
        {navigation({ collapsed: isCollapsed, onNavigate, expand })}
      </nav>

      <div className="shrink-0 space-y-2 border-t border-sidebar-border pt-3">
        <ThemePicker collapsed={isCollapsed} />
        <div className={`flex items-center gap-2.5 rounded-lg border border-sidebar-border bg-rail-surface ${isCollapsed ? 'justify-center py-1.5' : 'p-2.5'}`} title={user.email}>
          <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-rail-accent text-xs font-bold text-sidebar-bg">{user.email[0]?.toUpperCase() || 'D'}</span>
          <div className={isCollapsed ? 'sr-only' : 'min-w-0'}>
            <p className="truncate text-xs font-semibold text-rail-ink">{user.email}</p>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-rail-accent">{user.globalRole === 'SUPER_ADMIN' ? 'Super Admin' : 'Viewer'}</p>
          </div>
        </div>
        <button type="button" title={isCollapsed ? 'Change Password' : undefined} aria-label="Change Password" onClick={onChangePassword} className={`flex min-h-9 w-full items-center gap-2 rounded-lg text-xs font-medium text-rail-muted hover:bg-rail-surface hover:text-rail-ink ${isCollapsed ? 'justify-center' : 'px-3'}`}>
          <KeyRound aria-hidden="true" className="size-4 shrink-0" />
          {!isCollapsed && 'Change Password'}
        </button>
        <button type="button" title={isCollapsed ? 'Sign Out' : undefined} aria-label="Sign Out" onClick={onLogout} className={`flex min-h-9 w-full items-center gap-2 rounded-lg text-xs font-medium text-rail-muted hover:bg-rail-surface hover:text-rail-ink ${isCollapsed ? 'justify-center' : 'px-3'}`}>
          <LogOut aria-hidden="true" className="size-4 shrink-0" />
          {!isCollapsed && 'Sign Out'}
        </button>
      </div>
    </>
  );
}

export default function WorkspaceShell({ user, homeHref, title, action, navigation, onLogout, children, contentClassName = '' }: {
  user: WorkspaceUser;
  homeHref: string;
  title: string;
  action?: ReactNode;
  navigation: (options: SidebarNavigation) => ReactNode;
  onLogout: () => void;
  children: ReactNode;
  contentClassName?: string;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [focusSection, setFocusSection] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const collapseTrigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const desktop = useRef<HTMLElement>(null);
  const id = useId();

  useEffect(() => {
    const breakpoint = window.matchMedia('(min-width: 64rem)');
    const closeOnDesktop = () => { if (breakpoint.matches) dialog.current?.close(); };
    breakpoint.addEventListener('change', closeOnDesktop);
    return () => breakpoint.removeEventListener('change', closeOnDesktop);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    drawerClose.current?.focus();
  }, [mobileOpen]);

  useEffect(() => {
    if (!focusSection || collapsed) return;
    const section = desktop.current?.querySelector(`[data-sidebar-section="${focusSection}"]`);
    section?.querySelector<HTMLElement>('a, button, input')?.focus();
  }, [collapsed, focusSection]);

  const closeDrawer = () => dialog.current?.close();
  const expand = (sectionId: string) => {
    setFocusSection(sectionId);
    setCollapsed(false);
  };

  return (
    <div className="flex min-h-dvh w-full min-w-0 bg-bg-main text-text-main">
      <a href={`#${id}-main`} className="sr-only z-50 rounded-lg bg-card-bg px-4 py-2 focus:not-sr-only focus:absolute focus:top-2 focus:left-2">Skip to content</a>
      <aside ref={desktop} className={`sidebar relative z-20 hidden shrink-0 flex-col gap-5 border-r border-sidebar-border bg-sidebar-bg text-rail-ink lg:sticky lg:top-0 lg:flex lg:h-dvh ${collapsed ? 'w-16 p-2' : 'w-64 p-4'}`}>
        <SidebarContent
          user={user}
          homeHref={homeHref}
          isCollapsed={collapsed}
          controlRef={collapseTrigger}
          onControl={() => { setFocusSection(null); setCollapsed(value => !value); }}
          expand={expand}
          navigation={navigation}
          onChangePassword={() => setPasswordModalOpen(true)}
          onLogout={onLogout}
        />
      </aside>
      <dialog
        id={`${id}-drawer`}
        aria-label="Workspace navigation"
        ref={dialog}
        onClick={event => { if (event.target === event.currentTarget) closeDrawer(); }}
        onClose={() => {
          setMobileOpen(false);
          if (drawerTrigger.current?.getClientRects().length) drawerTrigger.current.focus();
          else collapseTrigger.current?.focus();
        }}
        className="sidebar fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-64 max-w-[85vw] overflow-visible border-r border-sidebar-border bg-sidebar-bg text-rail-ink shadow-xl backdrop:bg-scrim/60"
      >
        <div className="flex h-full flex-col gap-5 p-4">
          {mobileOpen && (
            <SidebarContent
              user={user}
              homeHref={homeHref}
              isCollapsed={false}
              mobile
              controlRef={drawerClose}
              onControl={closeDrawer}
              onNavigate={closeDrawer}
              expand={expand}
              navigation={navigation}
              onChangePassword={() => { closeDrawer(); setPasswordModalOpen(true); }}
              onLogout={onLogout}
            />
          )}
        </div>
      </dialog>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-card-border bg-card-bg px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              ref={drawerTrigger}
              aria-label="Open navigation"
              aria-controls={`${id}-drawer`}
              aria-expanded={mobileOpen}
              onClick={() => { dialog.current?.showModal(); setMobileOpen(true); }}
              className="grid size-9 shrink-0 place-items-center rounded-lg border border-control hover:bg-surface-subtle lg:hidden"
            >
              <Menu aria-hidden="true" className="size-4" />
            </button>
            <p className="truncate text-xs font-semibold uppercase tracking-wider text-text-muted" title={title}>{title}</p>
          </div>
          {action}
        </header>
        <main id={`${id}-main`} tabIndex={-1} className="min-w-0 flex-1">
          <div className={`flex min-h-full min-w-0 flex-col ${contentClassName}`}>
            {children}
          </div>
        </main>
      </div>
      <ChangePasswordModal
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
        userEmail={user.email}
      />
    </div>
  );
}
