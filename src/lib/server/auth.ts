import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import type { PoolClient } from 'pg';
import { query } from './db';

export const SESSION_COOKIE = 'axia_session';
const SESSION_DAYS = 30;

export interface AuthUser {
  id: string;
  email: string;
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export async function createSession(client: PoolClient, userId: string) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await client.query(
    'INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [randomUUID(), userId, hashToken(token), expiresAt],
  );
  return { token, expiresAt };
}

export async function setSessionCookie(token: string, expiresAt: Date) {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
    priority: 'high',
  });
}

export async function clearSessionCookie() {
  const store = await cookies();
  store.set(SESSION_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const result = await query<AuthUser>(
    `SELECT u.id, u.email
       FROM auth_sessions s
       JOIN app_users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.deleted_at IS NULL`,
    [hashToken(token)],
  );
  return result.rows[0] || null;
}

export async function deleteCurrentSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await query('DELETE FROM auth_sessions WHERE token_hash = $1', [hashToken(token)]);
  await clearSessionCookie();
}

export function unauthorized() {
  return Response.json({ error: '请先登录' }, { status: 401 });
}
