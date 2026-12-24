// An existing Marketplace integration can have a custom prefix. Never guess
// between multiple stores or import any browser-visible environment variable.
/** @param {Record<string, string | undefined>} [env] */
export function databaseUrl(env = process.env) {
  if (env.DATABASE_URL || env.POSTGRES_URL) return env.DATABASE_URL || env.POSTGRES_URL;
  const keys = Object.keys(env).filter(k => k.endsWith('_POSTGRES_URL')
    && !k.startsWith('NEXT_PUBLIC_') && env[k] && env[k.slice(0, -'POSTGRES_URL'.length) + 'SUPABASE_URL']);
  if (keys.length === 1) return env[keys[0]];
}

export function databaseOptions(env = process.env) {
  const connectionString = databaseUrl(env);
  if (!connectionString) throw new Error('Missing or ambiguous PostgreSQL configuration');
  return {
    connectionString,
    connectionTimeoutMillis: 10000,
    ssl: env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' },
  };
}
