import { legacyProvider, verifyLegacyUser } from '@/lib/server/legacyAuth';
import bcrypt from 'bcryptjs';
import { createSession, normalizeEmail, setSessionCookie } from '@/lib/server/auth';
import { query, withTransaction } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await request.json() as { email?: unknown; password?: unknown };
    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return Response.json({ error: '请输入邮箱和密码' }, { status: 400 });

    const found = await query<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM app_users WHERE email = $1 AND deleted_at IS NULL',
      [email],
    );
    const user = found.rows[0];
    const valid = user && (user.password_hash === legacyProvider
      ? await verifyLegacyUser(user.id, email, password)
      : await bcrypt.compare(password, user.password_hash));
    if (!valid) return Response.json({ error: '邮箱或密码错误' }, { status: 401 });

    const result = await withTransaction(async (client) => {
      const current = await client.query(
        'SELECT id FROM app_users WHERE id = $1 AND email = $2 AND password_hash = $3 AND deleted_at IS NULL FOR UPDATE',
        [user.id, email, user.password_hash],
      );
      if (!current.rowCount) return null;
      const session = await createSession(client, user.id);
      await client.query('UPDATE app_users SET last_login_at = NOW() WHERE id = $1', [user.id]);
      return { user: { id: user.id, email: user.email }, ...session };
    });

    if (!result) return Response.json({ error: '邮箱或密码错误' }, { status: 401 });
    await setSessionCookie(result.token, result.expiresAt);
    return Response.json({ user: result.user });
  } catch (error) {
    console.error('Sign in failed:', error);
    return Response.json({ error: '登录服务暂时不可用' }, { status: 503 });
  }
}
