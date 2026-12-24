import { describe, it, expect } from 'vitest';
import { databaseUrl, databaseOptions } from './databaseConfig.mjs';

describe('database configuration', () => {
  const integrated = { AXIA_POSTGRES_URL: 'primary', AXIA_SUPABASE_URL: 'integration' };
  it('recognizes one integration and honors an explicit database', () => {
    expect(databaseUrl(integrated)).toBe('primary');
    expect(databaseUrl({ ...integrated, DATABASE_URL: 'explicit' })).toBe('explicit');
  });
  it('keeps certificate verification on for Supabase pooled connections', () => {
    const options = databaseOptions({
      NODE_ENV: 'test', DATABASE_SSL: 'false',
      DATABASE_URL: 'postgresql://example.pooler.supabase.com:6543/postgres?sslmode=require&application_name=axia',
    });
    expect(options.connectionString).toBe('postgresql://example.pooler.supabase.com:6543/postgres?application_name=axia');
    expect(options.ssl).toEqual({ rejectUnauthorized: true, ca: expect.stringContaining('BEGIN CERTIFICATE') });
  });
  it('rejects browser variables and ambiguous or unrelated integrations', () => {
    expect(databaseUrl({ OTHER_POSTGRES_URL: 'other' })).toBeUndefined();
    expect(databaseUrl({ NEXT_PUBLIC_X_POSTGRES_URL: 'public', NEXT_PUBLIC_X_SUPABASE_URL: 'public' })).toBeUndefined();
    expect(databaseUrl({ ...integrated, B_POSTGRES_URL: 'other', B_SUPABASE_URL: 'other' })).toBeUndefined();
  });
});
