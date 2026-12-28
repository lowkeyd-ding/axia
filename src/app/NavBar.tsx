'use client';

import Brand from '@/components/Brand';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/components/AuthProvider';
import { PrivacyButton } from '@/components/Privacy';
import Icon from '@/components/Icon';
import { useAppStore } from '@/lib/store';

const pages = [
  ['/', '总览', 'home'],
  ['/accounts', '账户', 'wallet'],
  ['/positions', '持仓', 'chart'],
  ['/trades', '交易', 'trade'],
  ['/agent', 'AI 研究', 'spark'],
] as const;

export default function NavBar() {
  const path = usePathname();
  const { user, localOnly, signOut } = useAuth();
  const { _syncStatus: status, _syncError, forceSyncNow, resolveSyncConflict } = useAppStore();
  if (!user && !localOnly) return null;
  const links = pages.map(([href, label, icon]) => (
    <Link key={href} href={href} aria-current={path === href || path.startsWith(href + '/') ? 'page' : undefined}>
      <Icon name={icon} />{label}
    </Link>
  ));
  return <>
    <div className="topbar">
      <div className="shell flex items-center justify-between gap-3">
        <Brand/>
        <nav aria-label="主导航" className="page-links hidden md:flex">{links}</nav>
        <div className="flex items-center gap-3 text-sm text-zinc-600">
          {path!=='/' && <PrivacyButton/>}
          {localOnly ? <span className="flex items-center gap-1.5 text-xs"><Icon name="shield" size={16}/>本地账本</span> :
            <><span className="max-w-24 truncate" title={user?.email}>{user?.email}</span><button className="sign-out" onClick={signOut}>退出</button></>}
        </div>
      </div>
    </div>
    <nav aria-label="移动导航" className="page-links mobile-links md:hidden">{links}</nav>
    {user && (status === 'conflict' || status === 'error') &&
      <div role="alert" className="flex flex-wrap justify-center gap-4 bg-amber-50 p-3 text-sm text-amber-900">
        {_syncError}
        {status === 'conflict' ? <>
          <button onClick={() => confirm('用云端数据覆盖本机记录？') && void resolveSyncConflict('cloud')}>使用云端</button>
          <button onClick={() => confirm('用本机记录覆盖云端数据？') && void resolveSyncConflict('local')}>保留本机并上传</button>
        </> : <button onClick={() => void forceSyncNow()}>重试</button>}
      </div>}
  </>;
}
