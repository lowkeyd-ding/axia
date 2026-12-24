import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const { Pool } = pg;
const required = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
for (const key of required) if (!process.env[key]) throw new Error(`${key} is required`);

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } });
const collections = ['accounts','positions','snapshots','trades','transfers','targetAllocations','lots','priceSnapshots','economicEvents','cashAdjustments'];

function unwrap(value) {
  return value && typeof value === 'object' && value.data && typeof value.data === 'object' ? value.data : value;
}

const { data: rows, error } = await supabase.from('axia_data').select('user_id,data,updated_at');
if (error) throw error;

for (const row of rows || []) {
  const { data: userResult, error: userError } = await supabase.auth.admin.getUserById(row.user_id);
  if (userError || !userResult.user?.email) {
    console.warn(`Skipping row without a matching account`);
    continue;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const unusablePassword = await bcrypt.hash(randomBytes(48).toString('hex'), 12);
    await client.query(
      `INSERT INTO app_users (id,email,password_hash) VALUES ($1,$2,$3)
       ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email`,
      [row.user_id, userResult.user.email.toLowerCase(), unusablePassword],
    );
    const payload = unwrap(row.data) || {};
    let count = 0;
    for (const type of collections) {
      for (const item of Array.isArray(payload[type]) ? payload[type] : []) {
        if (!item?.id) continue;
        await client.query(
          `INSERT INTO portfolio_records (user_id,entity_type,entity_id,payload,deleted_at)
           VALUES ($1,$2,$3,$4::jsonb,NULL)
           ON CONFLICT (user_id,entity_type,entity_id) DO UPDATE SET payload=EXCLUDED.payload,deleted_at=NULL,updated_at=NOW()`,
          [row.user_id, type, item.id, JSON.stringify(item)],
        );
        count += 1;
      }
    }
    await client.query(
      `INSERT INTO portfolio_revisions (user_id,revision,updated_at) VALUES ($1,1,COALESCE($2::timestamptz,NOW()))
       ON CONFLICT (user_id) DO UPDATE SET revision=GREATEST(portfolio_revisions.revision,1),updated_at=EXCLUDED.updated_at`,
      [row.user_id, row.updated_at],
    );
    await client.query(
      `INSERT INTO sync_audit_log (id,user_id,revision,action,previous_record_count,next_record_count,device_id)
       VALUES ($1,$2,1,'supabase_migration',0,$3,'migration')`,
      [randomUUID(), row.user_id, count],
    );
    await client.query('COMMIT');
    console.log(`Migrated account with ${count} records. Password reset required.`);
  } catch (migrationError) {
    await client.query('ROLLBACK');
    throw migrationError;
  } finally {
    client.release();
  }
}

await pool.end();
