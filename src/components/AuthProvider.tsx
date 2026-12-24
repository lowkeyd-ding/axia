'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { openLedger, clearSyncTimer, useAppStore } from '@/lib/store';

const AUTH_PATHS = new Set(['/signin', '/signup', '/forgot-password', '/reset-password']);

export interface AppUser {
  id: string;
  email: string;
}

interface Session {
  user: AppUser | null;
  localOnly: boolean;
}

const AuthContext = createContext<Session & { signOut: () => Promise<void> }>({
  user: null, localOnly: false, signOut: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const authPage = AUTH_PATHS.has(pathname);

  useEffect(() => {
    const controller = new AbortController();
    const onStorageError = () => setStorageError(true);
    window.addEventListener('axia-storage-error', onStorageError);
    async function start() {
      const response = await fetch('/api/auth/session', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error();
      const result: Session = await response.json();
      if (controller.signal.aborted) return;
      if (result.user || result.localOnly) {
        await openLedger(result.localOnly, result.user?.id);
        if (result.user && !result.localOnly) await useAppStore.getState().loadFromCloud();
      }
      if (!controller.signal.aborted) setSession(result);
    }
    start().catch((reason) => {
      if (!controller.signal.aborted) setError(reason.message?.startsWith('无法读取') ? reason.message : '暂时无法连接服务，请检查连接后重试。');
    });
    return () => {
      controller.abort();
      window.removeEventListener('axia-storage-error', onStorageError);
    };
  }, []);

  const ready = session && Boolean(session.user || session.localOnly);
  useEffect(() => {
    if (!session) return;
    if (!ready && !authPage) router.replace('/signin?next=' + encodeURIComponent(pathname));
    if (ready && authPage) router.replace('/');
  }, [session, ready, pathname, authPage, router]);

  async function signOut() {
    const state = useAppStore.getState();
    if (state._hasUnsyncedChanges && (state._syncStatus === 'conflict' || !(await state.forceSyncNow()))) {
      window.alert('仍有未同步的记录，请先处理同步问题并备份。');
      return;
    }
    const response = await fetch('/api/auth/signout', { method: 'POST' }).catch(() => null);
    if (!response?.ok) return window.alert('退出失败，请重试。');
    clearSyncTimer();
    state.resetAll();
    window.location.replace('/signin');
  }

  if (error) return <main className="m-auto p-6 text-center">{error}<button className="primary ml-3" onClick={() => location.reload()}>重试</button></main>;
  if (!session || ready === authPage) return <div role="status" className="m-auto p-8 text-zinc-500">正在打开账本…</div>;

  return (
    <AuthContext.Provider value={{ ...session, signOut }}>
      {storageError && <div role="alert" className="sticky top-0 z-50 bg-red-50 p-3 text-center text-red-800">浏览器保存失败，请勿刷新或关闭页面。请立即在账户页导出 JSON 备份。</div>}
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
