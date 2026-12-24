import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { normalizeEmail } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const webhook = process.env.PASSWORD_RESET_WEBHOOK_URL;
    if (!webhook && process.env.NODE_ENV === 'production') {
      return Response.json({ error: '本站暂未开启密码重置邮件服务' }, { status: 503 });
    }
    const body = await request.json() as { email?: unknown };
    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    const user = await query<{ id: string }>('SELECT id FROM app_users WHERE email = $1 AND deleted_at IS NULL', [email]);
    let developmentResetUrl: string | undefined;

    if (user.rows[0]) {
      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      await query(
        `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '30 minutes')`,
        [randomUUID(), user.rows[0].id, tokenHash],
      );
      const resetUrl = `${new URL(request.url).origin}/reset-password?token=${encodeURIComponent(token)}`;
      if (webhook) {
        await fetch(webhook, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(process.env.PASSWORD_RESET_WEBHOOK_SECRET ? { Authorization: `Bearer ${process.env.PASSWORD_RESET_WEBHOOK_SECRET}` } : {}),
          },
          body: JSON.stringify({ to: email, template: 'axia-password-reset', resetUrl }),
        });
      } else if (process.env.NODE_ENV !== 'production') {
        developmentResetUrl = resetUrl;
      }
    }

    return Response.json({ ok: true, developmentResetUrl });
  } catch (error) {
    console.error('Password reset request failed:', error);
    return Response.json({ error: '密码重置服务暂时不可用' }, { status: 503 });
  }
}
