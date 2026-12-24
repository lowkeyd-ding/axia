import { describe, it, expect } from 'vitest';
import { databaseUrl } from './databaseConfig.mjs';

describe('database configuration', () => {
  const integrated = { AXIA_POSTGRES_URL: 'primary', AXIA_SUPABASE_URL: 'integration' };
  it('recognizes one integration and honors an explicit database', () => {
    expect(databaseUrl(integrated)).toBe('primary');
    expect(databaseUrl({ ...integrated, DATABASE_URL: 'explicit' })).toBe('explicit');
  });
  it('rejects browser variables and ambiguous or unrelated integrations', () => {
    expect(databaseUrl({ OTHER_POSTGRES_URL: 'other' })).toBeUndefined();
    expect(databaseUrl({ NEXT_PUBLIC_X_POSTGRES_URL: 'public', NEXT_PUBLIC_X_SUPABASE_URL: 'public' })).toBeUndefined();
    expect(databaseUrl({ ...integrated, B_POSTGRES_URL: 'other', B_SUPABASE_URL: 'other' })).toBeUndefined();
  });
});
