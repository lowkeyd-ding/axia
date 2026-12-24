import pg from 'pg';
import { databaseOptions, databaseUrl } from '../src/lib/server/databaseConfig.mjs';

// Read-only preflight. Return deployment readiness without exposing hosts, credentials,
// user identities, portfolio details or the actual number of registered users.
async function check() {
  if (!databaseUrl()) return 'not-configured';
  const client = new pg.Client(databaseOptions());
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const tables = ['app_users','auth_sessions','password_reset_tokens','portfolio_revisions',
      'portfolio_records','sync_audit_log','market_price_snapshots','hkex_rates','axia_ai_usage'];
    const result = await client.query(
      "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = ANY($1)",
      [[...tables,'axia_data']]);
    const found = new Set(result.rows.map(row => row.tablename));
    if (found.has('axia_data')) {
      const legacy = await client.query('SELECT EXISTS (SELECT 1 FROM public.axia_data) AS populated');
      if (legacy.rows[0].populated) {
        if (!found.has('portfolio_revisions')) return 'legacy-migration-required';
        const missing = await client.query(
          'SELECT EXISTS (SELECT 1 FROM public.axia_data d LEFT JOIN public.portfolio_revisions r ON d.user_id = r.user_id WHERE r.user_id IS NULL) AS pending');
        if (missing.rows[0].pending) return 'legacy-migration-required';
      }
    }
    if (tables.some(name => !found.has(name))) return 'initialization-required';
    await client.query('SELECT id, email, password_hash FROM public.app_users LIMIT 0');
    await client.query('SELECT user_id, entity_type, entity_id, payload FROM public.portfolio_records LIMIT 0');
    return 'ready';
  } catch (err) {
    const code = String(err.code || '');
    return 'unavailable-' + (/^[A-Z0-9_]{3,48}$/.test(code) ? code : 'connection');
  } finally {
    await client.end().catch(() => {});
  }
}
const status = await check();
console.log('AXIA database preflight', status);
if (status !== 'ready') {
  console.error('AXIA database preflight failed:', status);
  process.exitCode = 1;
}
