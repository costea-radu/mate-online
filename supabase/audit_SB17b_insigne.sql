-- =====================================================================
-- audit_SB17b_insigne.sql — Audit SB-17 (DB-10): insignele le acordă doar serverul
--
-- Aplicat pe 5 dec. 2026, ora 00:00, prin conectorul Supabase (migrația audit_sb17b_insigne), după
-- publicarea commitului 6b6177f (verificat pe site: niciun fișier JS publicat nu mai inserează în
-- user_badges). T-17.3: inserarea directă a elevului → 42501.
--
-- ⚠ NU se aplică înainte ca versiunea cu insignele pe server să fie publicată
--   (api/_lib/insigne.js, apelat din api/ai-score.js și api/ai-correct.js). Până atunci,
--   browserul vechi încă scrie singur în user_badges și ar primi eroare.
--
-- Înainte: politica „Users can insert own badges” lăsa orice elev autentificat să-și scrie
-- orice insignă (src/lib/badges.js făcea insert din browser). Acum scrie doar serverul, cu
-- rolul de serviciu: api/_lib/insigne.js (exercițiile) și api/_lib/pregatireZilnica.js
-- („Pregătește-mă de examen”). Citirea propriilor insigne rămâne neschimbată.
-- Idempotent.
-- =====================================================================
drop policy if exists "Users can insert own badges" on public.user_badges;
revoke insert on table public.user_badges from anon, authenticated;

-- Control T-17.3 — elevul autentificat (consolă): from('user_badges').insert(...) → refuzat (42501)

-- =====================================================================
-- ANULARE — doar la nevoie
-- =====================================================================
-- grant insert on table public.user_badges to authenticated;
-- create policy "Users can insert own badges" on public.user_badges for insert with check (auth.uid() = user_id);
