-- Optional same-project upgrade. Never truncate or rewrite legacy rows.
BEGIN;
SET LOCAL search_path TO public;
LOCK TABLE public.axia_data IN SHARE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.axia_data d
    CROSS JOIN LATERAL jsonb_each(COALESCE(d.data->'data', d.data)) AS field
    WHERE field.value <> '[]'::jsonb
  ) THEN
    RAISE EXCEPTION 'Legacy ledger has data. Review and migrate before cutover.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.axia_data d LEFT JOIN auth.users u ON u.id=d.user_id
    WHERE u.email IS NULL OR u.email_confirmed_at IS NULL OR u.deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Legacy identity needs review';
  END IF;
END $$;

INSERT INTO public.app_users (id, email, password_hash)
SELECT id, lower(email), '!supabase-auth' FROM auth.users
WHERE email_confirmed_at IS NOT NULL AND deleted_at IS NULL AND email IS NOT NULL
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.portfolio_revisions (user_id, revision)
SELECT id, 0 FROM public.app_users WHERE password_hash='!supabase-auth'
ON CONFLICT (user_id) DO NOTHING;
COMMIT;
