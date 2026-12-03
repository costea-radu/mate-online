-- =====================================================================
-- Audit SB-06 — `progress` se scrie doar prin server (DB-04)
-- Se aplică DUPĂ publicarea clientului care nu mai scrie direct
-- (src/pages/InteractiveViewer.jsx, 3 dec. 2026). Serverul (api/ai-score.js
-- și celelalte) scrie cu rolul de serviciu, care nu trece prin RLS.
-- Citirea rămâne: progress_select_own (propriul progres) și
-- „Admins can view all progress”. Se poate rula de mai multe ori.
-- =====================================================================

drop policy if exists "Users can insert own progress" on public.progress;
drop policy if exists progress_insert_own             on public.progress;
drop policy if exists "Users can update own progress" on public.progress;
drop policy if exists progress_update_own             on public.progress;
drop policy if exists "Users can view own progress"   on public.progress;  -- dublura lui progress_select_own
revoke insert, update, delete, truncate on table public.progress from anon, authenticated;

-- ---------------------------------------------------------------------
-- ANULARE (redeschide scrierea directă din browser):
-- grant insert, update on table public.progress to authenticated;
-- create policy progress_insert_own on public.progress for insert to authenticated with check (auth.uid() = user_id);
-- create policy progress_update_own on public.progress for update to authenticated using (auth.uid() = user_id);
-- create policy "Users can view own progress" on public.progress for select using (auth.uid() = user_id);
-- ---------------------------------------------------------------------
