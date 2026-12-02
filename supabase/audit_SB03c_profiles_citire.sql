-- =====================================================================
-- Audit SB-03, partea C — profiles se citește doar pe rândul propriu
-- Aplicat pe 2 dec. 2026, ca migrația audit_sb03c_profiles_citire.
-- Închide DB-02 și partea de citire din PAY-01.
--
-- Înainte: trei politici de citire, dintre care două deschise tuturor
-- (using (true)): "Public profiles readable", profiles_select_all,
-- plus "Users can view own profile".
-- După: o singură politică — rândul propriu, doar pentru utilizatorii logați.
-- Forumul ia numele și poza autorilor prin forum_authors
-- (supabase/audit_SB03a_forum_authors.sql).
--
-- Privilegiul SELECT rămâne pentru anon/authenticated: politicile altor
-- tabele (de ex. verificarea is_admin) citesc din profiles rândul propriu.
-- Se poate rula de mai multe ori.
-- =====================================================================

drop policy if exists "Public profiles readable" on public.profiles;
drop policy if exists profiles_select_all on public.profiles;
drop policy if exists "Users can view own profile" on public.profiles;
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

-- Verificat pe 2 dec.: anon vede 0 profiluri; un utilizator logat doar
-- rândul lui; forum_authors întoarce toți autorii; adminul trece în
-- continuare de verificarea is_admin din politicile altor tabele.

-- ---------------------------------------------------------------------
-- ANULARE (doar dacă trebuie revenit; redeschide citirea publică!):
-- drop policy if exists profiles_select_own on public.profiles;
-- create policy "Public profiles readable" on public.profiles for select using (true);
-- create policy profiles_select_all on public.profiles for select using (true);
-- create policy "Users can view own profile" on public.profiles for select using (auth.uid() = id);
-- ---------------------------------------------------------------------
