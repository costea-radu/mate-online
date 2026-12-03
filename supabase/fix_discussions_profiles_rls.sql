-- ⛔ NU RULA ACEST FIȘIER (audit SB-10, 3 dec. 2026)
-- O parte din instrucțiunile de aici au fost înlocuite de remedierile din audit (supabase/audit_SB*.sql).
-- Rulat din nou, fișierul ar redeschide probleme închise: DB-02 (profilurile citibile de oricine).
-- Starea tuturor fișierelor SQL: supabase/STARE_SCRIPTURI.md. O bază nouă se reface din backup, nu din scripturi.
-- Prima instrucțiune oprește intenționat rularea fișierului întreg:
do $$ begin raise exception 'NU RULA: fix_discussions_profiles_rls.sql e înlocuit parțial de remedierile din audit (vezi supabase/STARE_SCRIPTURI.md)'; end $$;

-- Permite citirea profilurilor publice (nume, avatar) pentru discuții
-- Rulează în Supabase → SQL Editor → New Query

-- Verifică politicile existente pe profiles
-- Adaugă politică de citire publică pentru câmpurile non-sensibile
-- !!! ÎNLOCUIT de supabase/audit_SB03c_profiles_citire.sql (audit, 2 dec. 2026):
-- !!! profilurile nu mai sunt publice; fiecare își citește doar rândul propriu.
-- !!! NU rula politica de mai jos: ar face din nou publice profilurile, cu e-mailuri.
DROP POLICY IF EXISTS "Public profiles readable" ON public.profiles;

CREATE POLICY "Public profiles readable"
  ON public.profiles FOR SELECT
  USING (true);
