-- ⛔ NU RULA ACEST FIȘIER (audit SB-10, 3 dec. 2026)
-- Politicile de aici au fost înlocuite (fix_content_write_admin_only.sql: doar adminul scrie în content).
-- Rulat din nou, fișierul ar lăsa orice cont autentificat să adauge sau să șteargă materiale din content.
-- Starea tuturor fișierelor SQL: supabase/STARE_SCRIPTURI.md. O bază nouă se reface din backup, nu din scripturi.
-- Prima instrucțiune oprește intenționat rularea fișierului întreg:
do $$ begin raise exception 'NU RULA: fix_content_rls.sql e înlocuit (vezi supabase/STARE_SCRIPTURI.md)'; end $$;

-- =====================================================
-- Fix RLS: conținutul premium e vizibil tuturor (metadate)
-- dar fișierele rămân protejate prin signed URL
-- Rulează în Supabase → SQL Editor → New Query
-- =====================================================

-- Șterge politicile vechi pentru content
DROP POLICY IF EXISTS "Free content visible to everyone" ON public.content;
DROP POLICY IF EXISTS "Premium content visible to subscribers" ON public.content;
DROP POLICY IF EXISTS "Service role full access to content" ON public.content;
DROP POLICY IF EXISTS "Authenticated users can insert content" ON public.content;
DROP POLICY IF EXISTS "Authenticated users can delete content" ON public.content;

-- Politică nouă: TOT conținutul e vizibil tuturor (SELECT)
-- Protecția reală e la nivel de fișier (signed URL în Storage)
CREATE POLICY "All content visible to everyone"
  ON public.content FOR SELECT
  USING (true);

-- Insert/Delete doar pentru utilizatori autentificați
CREATE POLICY "Authenticated users can insert content"
  ON public.content FOR INSERT
  WITH CHECK (auth.role() = 'authenticated');

CREATE POLICY "Authenticated users can delete content"
  ON public.content FOR DELETE
  USING (auth.role() = 'authenticated');

-- Service role acces complet
CREATE POLICY "Service role full access to content"
  ON public.content FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
