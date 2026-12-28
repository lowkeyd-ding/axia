'use client';

import Brand from './Brand';
import Icon from './Icon';

/**
 * Auth 页面共用的卡片壳：标题、可选副标题、模式切换链接。
 * 让每个页面只关心业务表单，重复的 UI 收敛到一处。
 */
export default function AuthCard({
  title,
  subtitle,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="auth-scene">
      <div className="auth-art" aria-hidden="true">
        <div className="tile ocean"><div><Icon name="wallet"/>我的账户
          <span className="tile-list">银行账户<i/>证券账户<i/></span>
        </div></div>
        <div className="tile sky"><div><Icon name="chart"/>资产走势
          <svg viewBox="0 0 130 48" width="100%" fill="none">
            <path d="M0 44 16 37 26 38 44 25 58 30 72 18 86 22 100 11 113 13 128 3V48H0Z" fill="#fff" opacity=".24"/>
            <path d="M0 44 16 37 26 38 44 25 58 30 72 18 86 22 100 11 113 13 128 3" stroke="white" strokeWidth="2"/>
          </svg>
        </div></div>
        <div className="tile sand"><div><Icon name="snapshot"/>月末快照
          <span className="tile-bars">{[43,61,52,72,85,100].map(h=><i key={h} style={{height:h+'%'}}/>)}</span>
        </div></div>
        <div className="tile lilac"><div><Icon name="fund"/>资产分布
          <span className="tile-list">股票<i/>基金<i/></span>
        </div></div>
      </div>
      <div className="auth-center">
        <Brand/>
        <h1>{title}</h1>
        {subtitle && <p className="mt-2 text-sm text-zinc-500">{subtitle}</p>}
        <div className="auth-form">{children}</div>
        {footer && <div className="mt-6 text-sm text-zinc-600">{footer}</div>}
      </div>
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">
      {message}
    </div>
  );
}

export const inputClass =
  'w-full px-3 py-2.5 border border-zinc-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';

export const buttonClass =
  'w-full py-2.5 bg-zinc-900 hover:bg-zinc-800 disabled:bg-zinc-400 text-white font-medium rounded-xl text-sm transition-colors';