import { createClient } from '@supabase/supabase-js';

// Imported accounts stay with their existing identity provider. Never transfer a password
// or password hash between user tables. Only the original, verified user can sign in.
export const legacyProvider = '!supabase-auth';

export type LegacyResult = 'verified' | 'invalid' | 'mfa_required';

export async function verifyLegacyUser(id: string, email: string, password: string): Promise<LegacyResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url) || !key) {
    throw new Error('Legacy sign-in not configured');
  }
  const auth = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }).auth;
  const { data, error } = await auth.signInWithPassword({email, password});
  if (error || !data.user || !data.session) return 'invalid';
  try {
    if (data.user.id !== id || !data.user.email_confirmed_at) return 'invalid';
    return data.user.factors?.some(factor => factor.status === 'verified')
      ? 'mfa_required' : 'verified';
  } finally {
    // Cleanup is best-effort. Never log the provider payload, user or session.
    const warning = 'Legacy sign-in session cleanup failed';
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      if (error) console.warn(warning);
    } catch {
      console.warn(warning);
    }
  }
}
