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
