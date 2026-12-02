-- ============================================================================
-- audit_SB01_profiles_scriere.sql — SB-01 din auditul tehnic (AUDIT_TEHNIC/HANDOFF_OPUS.md)
-- APLICAT în producție pe 2 dec. 2026 prin conectorul Supabase
-- (migrarea „audit_sb01_profiles_scriere”, vizibilă în supabase_migrations.schema_migrations).
--
-- Închide DB-01 și jumătatea de scriere din PAY-01: înainte, orice cont își putea scrie
-- singur is_admin, subscription_status, stripe_customer_id, subscription_id în profiles.
-- Acum clientul (anon/authenticated) scrie doar coloanele din lista albă; câmpurile de
-- autorizare le schimbă doar serverul (cheia de serviciu) sau SQL Editor.
--
-- Lista albă = coloanele scrise azi din browser (AccountSettings.jsx, AuthContext.jsx,
-- Profile.jsx, teacherCode.js) + preferințele. O coloană nouă scrisă din browser trebuie
-- adăugată în GRANT UPDATE de mai jos, altfel cererea primește 42501.
--
-- Verificat înainte (simulare anulată) și după aplicare: câmpurile protejate refuzate
-- (42501), scrierile aplicației reușesc, rândul altui utilizator nu se modifică, INSERT și
-- DELETE din client refuzate, triggerul blochează chiar dacă se redă dreptul pe is_admin,
-- serverul și SQL Editor pot modifica orice. Idempotent: se poate rula din nou.
-- ============================================================================

-- (1) trigger de gardă: al doilea strat, rezistă și dacă cineva redă din greșeală drepturi pe coloane
create or replace function public.profiles_guard_sensitive()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- cererile serverului (service_role) și SQL Editor (fără JWT) trec
  if coalesce(auth.role(), '') in ('anon', 'authenticated') then
    if new.id                      is distinct from old.id
    or new.email                   is distinct from old.email
    or new.is_admin                is distinct from old.is_admin
    or new.subscription_status     is distinct from old.subscription_status
    or new.stripe_customer_id      is distinct from old.stripe_customer_id
    or new.subscription_id         is distinct from old.subscription_id
    or new.subscription_started_at is distinct from old.subscription_started_at
    or new.created_at              is distinct from old.created_at
    or new.teacher_id              is distinct from old.teacher_id
    or new.teacher_name            is distinct from old.teacher_name
    or new.review_invite_sent_at   is distinct from old.review_invite_sent_at
    then
      raise exception 'profiles: câmp protejat, se modifică doar de pe server'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.profiles_guard_sensitive() from public, anon, authenticated;

drop trigger if exists trg_profiles_guard_sensitive on public.profiles;
create trigger trg_profiles_guard_sensitive
  before update on public.profiles
  for each row execute function public.profiles_guard_sensitive();

-- (2) privilegii: fără INSERT/DELETE din client; UPDATE doar pe lista albă
revoke insert, update, delete, truncate, references, trigger
  on table public.profiles from anon, authenticated;

grant update (
  full_name, username, avatar_url, role,
  notifications_enabled, email_alerts, newsletter_opt_in, colegi_discoverable,
  teacher_code, last_active_at,
  deletion_warned_at, deletion_reminded_at, deletion_scheduled_at
) on table public.profiles to authenticated;

-- (3) o singură politică de scriere, cu WITH CHECK explicit
drop policy if exists "Users can update own profile" on public.profiles;
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- profilul îl creează triggerul handle_new_user; clientul nu inserează
drop policy if exists profiles_insert_own on public.profiles;

-- SELECT pe profiles NU se revocă (îl folosesc politicile altor tabele); citirea o restrânge SB-03.

-- Verificare (doar citire):
--   select a.attname, has_column_privilege('authenticated','public.profiles',a.attname,'update') as auth_upd
--   from pg_attribute a where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped;
--   → adevărat doar pentru cele 13 coloane de mai sus.

-- ANULARE (redeschide DB-01; doar în urgență):
--   drop trigger if exists trg_profiles_guard_sensitive on public.profiles;
--   grant insert, update on table public.profiles to authenticated;
--   create policy profiles_insert_own on public.profiles for insert to authenticated with check (auth.uid() = id);
