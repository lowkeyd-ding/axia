'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import AuthCard, { FormError, inputClass, buttonClass } from '@/components/AuthCard';

function ResetPasswordForm() {
  const router = useRouter();
  const token = useSearchParams().get('token') || '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(token ? null : '重置链接缺少令牌');
  const [loading, setLoading] = useState(false);

  const handleReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < 8) return setError('密码至少 8 个字符');
    if (password !== confirm) return setError('两次输入的密码不一致');
    if (!token) return setError('重置链接无效');

    setLoading(true);
    try {
      const response = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) return setError(result.error || '更新密码失败');
      router.replace('/signin?message=密码已更新，请重新登录');
    } catch {
      setError('无法连接密码重置服务');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthCard title="设置新密码" subtitle="重置链接 30 分钟内有效且只能使用一次" footer={<Link href="/signin" className="text-blue-600 hover:text-blue-700 font-medium">返回登录</Link>}>
      <form onSubmit={handleReset} className="space-y-4">
        <FormError message={error} />
        <div><label className="block text-sm font-medium text-zinc-700 mb-1.5">新密码（至少 8 位）</label><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required autoComplete="new-password" className={inputClass} /></div>
        <div><label className="block text-sm font-medium text-zinc-700 mb-1.5">确认密码</label><input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required autoComplete="new-password" className={inputClass} /></div>
        <button type="submit" disabled={loading || !token} className={buttonClass}>{loading ? '更新中...' : '更新密码'}</button>
      </form>
    </AuthCard>
  );
}

export default function ResetPasswordPage() {
  return <div className="min-h-screen bg-zinc-50 flex items-center justify-center px-4"><Suspense fallback={<div>正在加载...</div>}><ResetPasswordForm /></Suspense></div>;
}
