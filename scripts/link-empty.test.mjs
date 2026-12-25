import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';

// This suite needs an empty, disposable, local PostgreSQL database.
const connectionString = process.env.AXIA_TEST_DATABASE_URL;
const url = new URL(connectionString);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/axia_link_test');
assert.equal(url.search, '');
const sql = name => readFileSync(new URL('../database/' + name, import.meta.url), 'utf8');
const link = sql('optional/link_empty_supabase_ledgers.sql');

test('legacy account linking is atomic, repeatable and preserves credentials', async () => {
  const db = new pg.Client({ connectionString });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, deleted_at timestamptz);
      CREATE TABLE public.axia_data(user_id uuid, data jsonb);`);
    await db.query(sql('migrations/001_initial.sql'));
    const first = '00000000-0000-4000-8000-000000000001';
    const second = '00000000-0000-4000-8000-000000000002';
    await db.query(`INSERT INTO auth.users VALUES
      ($1, 'First@example.test', now(), null), ($2, 'Other@example.test', now(), null)`, [first, second]);
    await db.query("INSERT INTO axia_data VALUES ($1, '{}'), ($2, '{}')", [first, second]);
    await db.query("INSERT INTO app_users(id,email,password_hash) VALUES ($1,'local@example.test','local-only')", [second]);

    async function expectRollback(message) {
      await assert.rejects(db.query(link), message);
      await db.query('ROLLBACK');
      assert.equal((await db.query('SELECT id FROM app_users WHERE id=$1', [first])).rowCount, 0);
      assert.equal((await db.query('SELECT * FROM portfolio_revisions')).rowCount, 0);
    }
    await expectRollback(/same user ID has a different email/);
    assert.deepEqual((await db.query('SELECT email, password_hash FROM app_users')).rows,
      [{ email: 'local@example.test', password_hash: 'local-only' }]);
    await db.query("UPDATE app_users SET email='other@example.test', deleted_at=now()");
    await expectRollback(/matching account is deleted/);
    await db.query('UPDATE app_users SET deleted_at=null');

    await db.query(link);
    await db.query('UPDATE portfolio_revisions SET revision=7 WHERE user_id=$1', [first]);
    await db.query(link);
    assert.deepEqual((await db.query('SELECT email, password_hash FROM app_users ORDER BY id')).rows, [
      { email: 'first@example.test', password_hash: '!supabase-auth' },
      { email: 'other@example.test', password_hash: 'local-only' },
    ]);
    assert.deepEqual((await db.query('SELECT user_id,revision FROM portfolio_revisions')).rows,
      [{ user_id: first, revision: '7' }]);
  } finally {
    await db.end();
  }
});
