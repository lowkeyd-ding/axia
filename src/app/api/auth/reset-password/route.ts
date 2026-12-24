import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { withTransaction } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await request.json() as { token?: unknown; password?: unknown };
    const token = typeof body.token === 'string' ? body.token : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!token || password.length < 8) return Response.json({ error: '重置链接无效或密码不足 8 位' }, { status: 400 });
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(password, 12);

    const changed = await withTransaction(async (client) => {
      const found = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM password_reset_tokens
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() FOR UPDATE`,
        [tokenHash],
      );
      const row = found.rows[0];
      if (!row) return false;
      await client.query('UPDATE app_users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [row.user_id, passwordHash]);
      await client.query('UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1', [row.id]);
      await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [row.user_id]);
      return true;
    });
    if (!changed) return Response.json({ error: '重置链接无效或已过期' }, { status: 400 });
    return Response.json({ ok: true });
  } catch (error) {
    console.error('Password reset failed:', error);
    return Response.json({ error: '密码重置失败' }, { status: 503 });
  }
}
