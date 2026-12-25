// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/auth/signin/route';
import { legacyProvider } from '@/lib/server/legacyAuth';

const auth = vi.hoisted(() => ({ signInWithPassword: vi.fn(), signOut: vi.fn() }));
const db = vi.hoisted(() => ({ query: vi.fn(), withTransaction: vi.fn() }));
const session = vi.hoisted(() => ({ createSession: vi.fn(), setSessionCookie: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth }) }));
vi.mock('@/lib/server/db', () => db);
vi.mock('@/lib/server/auth', () => ({ ...session, normalizeEmail: (email: string) => email }));

const user = { id: 'legacy', email: 'legacy@example.test' };
const identity = { ...user, email_confirmed_at: '2026-01-01', factors: [{ status: 'verified' }] };
function signIn() {
  return POST(new Request('https://example.test/api/auth/signin', {
    method: 'POST', body: JSON.stringify({ email: user.email, password: 'fixture' }),
  }));
}

describe('legacy sign-in', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-only');
    db.query.mockResolvedValue({ rows: [{ ...user, password_hash: legacyProvider }] });
    db.withTransaction.mockImplementation(fn => fn({ query: async () => ({ rowCount: 1 }) }));
    session.createSession.mockResolvedValue({ token: 'test-session', expiresAt: new Date() });
    auth.signInWithPassword.mockResolvedValue({ data: { user: identity, session: {} } });
    auth.signOut.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it('explains MFA after verifying identity without issuing an AXIA session', async () => {
    const response = await signIn();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: 'legacy_mfa_required', error: expect.stringMatching(/MFA.*管理员/),
    });
    expect(db.withTransaction).not.toHaveBeenCalled();
    expect(session.setSessionCookie).not.toHaveBeenCalled();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it.each([
    { error: { message: 'invalid' }, data: {} },
    { data: { user: { ...identity, id: 'other' }, session: {} } },
    { data: { user: { ...identity, email_confirmed_at: null }, session: {} } },
    { data: { user: identity, session: null } },
  ])('does not reveal MFA before authentication (%#)', async result => {
    auth.signInWithPassword.mockResolvedValue(result);
    const response = await signIn();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: '邮箱或密码错误' });
    expect(session.createSession).not.toHaveBeenCalled();
  });

  it('allows a confirmed account with only an unverified factor', async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { user: { ...identity, factors: [{ status: 'unverified' }] }, session: {} },
    });
    expect((await signIn()).status).toBe(200);
    expect(session.setSessionCookie).toHaveBeenCalledOnce();
  });
  it.each(['throw', 'return'])('retains success on signOut %s without exposing provider details', async mode => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('sensitive provider detail');
    if (mode === 'throw') auth.signOut.mockRejectedValue(error);
    else auth.signOut.mockResolvedValue({ error });
    auth.signInWithPassword.mockResolvedValue({ data: { user: { ...identity, factors: [] }, session: {} } });
    const response = await signIn();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user });
    expect(session.setSessionCookie).toHaveBeenCalledOnce();
    expect(warn.mock.calls).toEqual([['Legacy sign-in session cleanup failed']]);
  });

  it('preserves MFA denial when cleanup throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    auth.signOut.mockRejectedValue(new Error('network outage'));
    expect((await signIn()).status).toBe(403);
    expect(session.createSession).not.toHaveBeenCalled();
  });
});
