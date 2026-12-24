'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import AuthCard, { FormError, inputClass, buttonClass } from '@/components/AuthCard';

function SignInForm() {
  const searchParams = useSearchParams();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const target = searchParams.get('next') || '/';
  const nextPath = /^\/(accounts|positions|trades|snapshots)(\/[a-zA-Z0-9-]+)?$/.test(target) ? target : '/';
  const urlError = searchParams.get('error');

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('请输入邮箱和密码');
      return;
    }

    try {
      setLoading(true);
      const response = await fetch('/api/auth/signin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) {
        setError(result.error || '登录失败');
        return;
      }
      window.location.href = nextPath;
    } catch {
      setError('无法连接登录服务，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthCard
      title="登录您的账户"
      footer={
        <>
          还没有账户？{' '}
          <Link href="/signup" className="text-blue-600 hover:text-blue-700 font-medium">
            注册
          </Link>
        </>
      }
    >
      <form onSubmit={handleSignIn} className="space-y-4">
        <FormError message={error || urlError} />

        <div>
          <label className="block text-sm font-medium text-zinc-700 mb-1.5">邮箱</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            placeholder="your@email.com"
            autoComplete="email"
            className={inputClass}
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-sm font-medium text-zinc-700">密码</label>
            <Link href="/forgot-password" className="text-xs text-blue-600 hover:text-blue-700">
              忘记密码？
            </Link>
          </div>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            placeholder="••••••••"
            autoComplete="current-password"
            className={inputClass}
          />
        </div>

        <button type="submit" disabled={loading} className={buttonClass}>
          {loading ? '登录中...' : '登录'}
        </button>
      </form>
    </AuthCard>
  );
}

export default function SignInPage() {
  return (
    <div className="min-h-screen bg-zinc-50 flex items-center justify-center px-4">
      <Suspense
        fallback={
          <div className="w-full max-w-sm text-center text-sm text-zinc-500">加载中...</div>
        }
      >
        <SignInForm />
      </Suspense>
    </div>
  );
}
