import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createSession, normalizeEmail, setSessionCookie } from '@/lib/server/auth';
import { withTransaction } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await request.json() as { email?: unknown; password?: unknown };
    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!/^\S+@\S+\.\S+$/.test(email)) return Response.json({ error: '请输入有效邮箱' }, { status: 400 });
    if (password.length < 8) return Response.json({ error: '密码至少 8 个字符' }, { status: 400 });

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await withTransaction(async (client) => {
      const userId = randomUUID();
      await client.query('INSERT INTO app_users (id, email, password_hash) VALUES ($1, $2, $3)', [userId, email, passwordHash]);
      await client.query('INSERT INTO portfolio_revisions (user_id, revision) VALUES ($1, 0)', [userId]);
      const session = await createSession(client, userId);
      return { user: { id: userId, email }, ...session };
    });

    await setSessionCookie(result.token, result.expiresAt);
    return Response.json({ user: result.user, hasSession: true }, { status: 201 });
  } catch (error) {
    const pgError = error as { code?: string };
    if (pgError.code === '23505') return Response.json({ error: '该邮箱已经注册' }, { status: 409 });
    console.error('Sign up failed:', error);
    return Response.json({ error: '注册服务暂时不可用' }, { status: 503 });
  }
}
