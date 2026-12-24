BEGIN;

SET LOCAL search_path TO public;

CREATE TABLE IF NOT EXISTS app_users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS app_users_email_active_idx ON app_users (LOWER(email)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS auth_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS password_reset_expiry_idx ON password_reset_tokens(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS portfolio_revisions (
  user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS portfolio_records (
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('accounts','positions','snapshots','trades','transfers','targetAllocations','lots','priceSnapshots','economicEvents','cashAdjustments')),
  entity_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS portfolio_records_active_idx ON portfolio_records(user_id, entity_type) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS portfolio_records_deleted_idx ON portfolio_records(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS sync_audit_log (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL,
  action TEXT NOT NULL,
  previous_record_count INTEGER NOT NULL,
  next_record_count INTEGER NOT NULL,
  device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sync_audit_user_created_idx ON sync_audit_log(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS market_price_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('stock', 'fund')),
  date DATE NOT NULL,
  price NUMERIC(20, 8) NOT NULL CHECK (price > 0),
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  data_tier TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(symbol, date)
);
CREATE INDEX IF NOT EXISTS market_price_symbol_date_idx ON market_price_snapshots(symbol, date DESC);

CREATE TABLE IF NOT EXISTS hkex_rates (
  date DATE PRIMARY KEY,
  bid NUMERIC(10, 6) NOT NULL,
  ask NUMERIC(10, 6) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS axia_ai_usage (
  month_key TEXT PRIMARY KEY,
  micro BIGINT NOT NULL CHECK (micro >= 0)
);

-- Supabase may grant Data API roles access to new public tables by default.
-- AXIA uses server-side PostgreSQL sessions. Leave legacy hkex_rates grants intact.
DO $$
DECLARE
  relation text;
  api_role text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'app_users','auth_sessions','password_reset_tokens','portfolio_revisions',
    'portfolio_records','sync_audit_log','market_price_snapshots','axia_ai_usage'
  ] LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', relation);
    -- On Supabase the server connects as the table owner. The Data API gets no policies.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    END IF;
    FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', relation, api_role);
    END LOOP;
  END LOOP;
END $$;

COMMIT;
