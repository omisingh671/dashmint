'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import api from '@/lib/api';
import Link from 'next/link';
import { LogOut, ArrowLeft, LayoutDashboard } from 'lucide-react';

interface AdminUser {
  id: string;
  email: string;
  globalRole: 'SUPER_ADMIN' | 'ADMIN';
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AdminUser | null>(null);

  useEffect(() => {
    api.get('/auth/me')
      .then(res => {
        const currentUser = res.data.user;
        setUser(currentUser);
        setLoading(false);
      })
      .catch(() => {
        router.push('/login');
      });
  }, [router]);

  const handleLogout = async () => {
    try {
      await api.post('/auth/logout');
      router.push('/login');
    } catch (err) {
      console.error('Logout failed:', err);
      router.push('/login');
    }
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center bg-bg-main text-text-main min-h-screen">
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent mx-auto"></div>
          <p className="mt-4 text-text-muted">Verifying session...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-screen bg-bg-main text-text-main font-sans overflow-x-hidden">
      {/* Header bar */}
      <header className="min-h-16 py-2.5 border-b border-card-border bg-card-bg z-20 shadow-sm shrink-0">
        <div className="w-full flex items-center justify-between gap-2 px-4 sm:px-6 lg:px-10">
          <Link href="/admin" className="text-lg sm:text-2xl font-black text-text-main tracking-tight flex items-center gap-2 shrink-0">
            <div className="h-7 w-7 bg-gradient-to-tr from-indigo-600 to-indigo-400 rounded-lg flex items-center justify-center font-black text-sm text-white shadow-md shadow-indigo-500/15 shrink-0">D</div>
            <span>Dash<span className="text-indigo-600 font-extrabold">Mint</span></span>
            <span className="hidden md:inline-flex text-[10px] font-bold uppercase tracking-widest bg-indigo-500/10 text-indigo-600 px-2.5 py-0.5 rounded-md border border-indigo-500/10 font-mono ml-1 whitespace-nowrap">
              Admin Portal
            </span>
          </Link>
          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            {user?.globalRole === 'SUPER_ADMIN' && (
              <Link
                href="/super-admin"
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-xs transition-all whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                <LayoutDashboard className="h-3.5 w-3.5 text-indigo-300 hidden sm:inline shrink-0" />
                <span className="hidden sm:inline">Main Control Hub</span>
                <span className="sm:hidden">Main Hub</span>
              </Link>
            )}

            <div className="hidden md:block text-right max-w-[190px]">
              <p className="text-[11px] font-extrabold text-text-muted uppercase tracking-wider">Console User</p>
              <p className="text-xs font-bold text-text-main mt-0.5 truncate" title={user?.email}>{user?.email}</p>
            </div>
            
            <button
              onClick={handleLogout}
              className="p-2 sm:p-2.5 rounded-xl text-text-muted hover:text-text-main hover:bg-slate-100 border border-card-border transition-all cursor-pointer shadow-xs shrink-0"
              title="Sign Out"
              aria-label="Sign Out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main viewport */}
      <div className="flex-1 flex min-h-0 min-w-0 relative">
        <div className="absolute top-[-10%] left-[5%] w-[400px] h-[400px] rounded-full bg-indigo-500/5 blur-[120px] pointer-events-none"></div>
        <div className="flex-1 flex min-h-0 min-w-0 relative z-10">
          {children}
        </div>
      </div>
    </div>
  );
}
