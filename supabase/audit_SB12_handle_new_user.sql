-- =====================================================================
-- Audit SB-12 — rolul „parinte” la înregistrare (DB-09)
-- handle_new_user acceptă acum din metadatele înregistrării și 'parinte'
-- (înainte doar 'elev' și 'profesor'; părinții își primeau rolul abia din
-- browser). Restul corpului e identic; triggerul on_auth_user_created nu se
-- recreează. Rolul rămâne ales de utilizator (decizia D3).
-- Aplicat pe 3 dec. 2026, ca migrația audit_sb12_handle_new_user.
-- Se poate rula de mai multe ori.
-- =====================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, avatar_url, role)
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'full_name',  -- email/parolă
      NEW.raw_user_meta_data->>'name'         -- Google / Discord OAuth
    ),
    NEW.email,
    NEW.raw_user_meta_data->>'avatar_url',
    CASE
      WHEN NEW.raw_user_meta_data->>'account_type' IN ('elev', 'profesor', 'parinte')
        THEN NEW.raw_user_meta_data->>'account_type'
      ELSE NULL
    END
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name  = COALESCE(EXCLUDED.full_name, profiles.full_name),
    avatar_url = COALESCE(EXCLUDED.avatar_url, profiles.avatar_url),
    role       = COALESCE(profiles.role, EXCLUDED.role);
  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------
-- ANULARE: aceeași funcție, cu IN ('elev', 'profesor') în loc de
-- IN ('elev', 'profesor', 'parinte').
-- ---------------------------------------------------------------------
