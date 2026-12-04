-- =====================================================================
-- audit_SB17a_curatenie.sql — Audit SB-17 (DB-11, DB-12): politici și indexuri dublate
--
-- Aplicat pe 4 dec. 2026 prin conectorul Supabase, în două migrații:
--   audit_sb17a_curatenie          — pașii 1–4
--   audit_sb17a_politici_serviciu  — pasul 5
-- Idempotent (rulat din nou nu mai schimbă nimic). Insignele (DB-10): audit_SB17b_insigne.sql.
--
-- 1. Politici RLS dublate; rămâne câte o politică pentru fiecare operație:
--      content           content_select_public                        = „All content visible to everyone”
--      discussions       „Toți pot citi discuțiile”                   = discussions_select_public
--                        „Utilizatorii autentificați pot posta”       = discussions_insert_auth
--                        „Utilizatorii pot șterge propriile postări”  ⊂ discussions_delete_own_or_admin
--      discussion_likes  dislike_read                                 = likes_select_all
--                        dislike_own_write (ALL)                      = likes_insert_own + likes_delete_own
--      rezolvari         rezolvari_select_public                      = rezolvari_select
-- 2. discussions: „Utilizatorii pot edita propriile postări” era singura politică de UPDATE și îi lăsa
--    autorului orice coloană (author_name, created_at). Aplicația nu editează postări (Discussions.jsx:
--    doar inserare și ștergere), deci politica dispare și dreptul UPDATE se retrage. Niciun trigger nu
--    modifică discussions (verificat). Dacă editarea se va dori: grant update (body) on public.discussions
--    to authenticated + o politică de UPDATE pentru autor.
-- 3. 20 de indexuri dublate: fiecare e identic cu altul sau e prefixul unui index mai lung (trecut în dreptul lui).
-- 4. Index lipsă: ai_broadcast_reads(user_id); cheia primară (broadcast_id, user_id) nu ajută căutarea după elev.
-- 5. content și rezolvari aveau câte două politici identice pentru rolul de serviciu
--    (auth.role() = 'service_role'); rămâne una. Cele șterse veneau din supabase_grants.sql.
--
-- Verificat înainte, în rulări de probă anulate: vizitatorul citește content, discussions, aprecierile
-- și rezolvările; elevul apreciază o postare și își retrage aprecierea; editarea unei postări → 42501;
-- rolul de serviciu scrie în content și rezolvari; planurile pe progress și ai_knowledge folosesc
-- indexurile unice rămase. Controlul T-17.1 (mai jos) → 0 rânduri.
-- =====================================================================

-- 1 + 2. Politicile dublate și editarea postărilor
drop policy if exists content_select_public on public.content;
drop policy if exists "Toți pot citi discuțiile" on public.discussions;
drop policy if exists "Utilizatorii autentificați pot posta" on public.discussions;
drop policy if exists "Utilizatorii pot șterge propriile postări" on public.discussions;
drop policy if exists "Utilizatorii pot edita propriile postări" on public.discussions;
revoke update on table public.discussions from anon, authenticated;
drop policy if exists dislike_own_write on public.discussion_likes;
drop policy if exists dislike_read on public.discussion_likes;
drop policy if exists rezolvari_select_public on public.rezolvari;

-- 3. Indexurile dublate                                        -- acoperit de
drop index if exists public.idx_daily_exercises_user_day;      -- daily_exercises_user_id_day_key (user_id, day)
drop index if exists public.idx_daily_tests_user_day;          -- daily_tests_user_id_day_key (user_id, day)
drop index if exists public.idx_missions_user_day;             -- daily_missions_user_id_day_key (user_id, day)
drop index if exists public.idx_discussion_likes_discussion;   -- discussion_likes_discussion_id_user_id_key
drop index if exists public.idx_disclike_disc;                 -- discussion_likes_discussion_id_user_id_key
drop index if exists public.idx_aik_source;                    -- ai_knowledge_source_type_source_id_chunk_index_key
drop index if exists public.idx_mastery_user;                  -- ai_skill_mastery_user_id_category_topic_key
drop index if exists public.idx_aifb_message;                  -- ai_feedback_message_id_user_id_key
drop index if exists public.idx_disc_parent;                   -- idx_disc_parent_created (parent_id, created_at desc)
drop index if exists public.idx_mentor_students_mentor;        -- mentor_students_mentor_id_student_id_key
drop index if exists public.idx_aires_assignment;              -- ai_assignment_results_assignment_id_student_id_key
drop index if exists public.idx_user_badges_user;              -- user_badges_user_id_badge_id_key
drop index if exists public.idx_pubres_public;                 -- ai_public_results_public_id_student_id_key
drop index if exists public.idx_progress_user;                 -- progress_user_id_content_id_key
drop index if exists public.idx_ai_pdf_results_user;           -- ai_pdf_results_user_id_source_key_key
drop index if exists public.idx_reviews_user;                  -- reviews_one_per_target (user_id, target_type, target_id)
drop index if exists public.idx_gpicks_assign;                 -- group_assignment_picks_assignment_id_student_id_key
drop index if exists public.idx_hwprog_hw;                     -- homework_progress_homework_id_item_id_student_id_key
drop index if exists public.idx_chapter_state_user;            -- chapter_state_pkey (user_id, chapter_id)
drop index if exists public.idx_tscores_board;                 -- tournament_scores_tournament_id_user_id_content_id_key

-- 4. Indexul lipsă
create index if not exists idx_broadcast_reads_user on public.ai_broadcast_reads (user_id);

-- 5. Politicile de serviciu dublate
drop policy if exists content_modify_service on public.content;      -- rămâne „Service role full access to content”
drop policy if exists rezolvari_modify_service on public.rezolvari;  -- rămâne rezolvari_service

-- Control T-17.1 — politici permisive dublate pe tabelele atinse (trebuie: 0 rânduri)
-- select tablename, cmd, r as rol, count(*) from pg_policies, unnest(roles) r
--  where schemaname = 'public' and permissive = 'PERMISSIVE'
--    and tablename in ('content','discussions','discussion_likes','rezolvari','user_badges','ai_broadcast_reads')
--  group by 1, 2, 3 having count(*) > 1;

-- =====================================================================
-- ANULARE — doar la nevoie. Definițiile vin din fișierele din repo (supabase_grants.sql,
-- discussions_schema.sql, ai_tutor_v5.sql și cele cu indexurile); idx_discussion_likes_discussion
-- nu apare în repo — reconstituit pe discussion_id, ca idx_disclike_disc.
-- =====================================================================
-- begin;
-- create policy "content_select_public" on public.content for select using (true);
-- create policy "Toți pot citi discuțiile" on public.discussions for select using (true);
-- create policy "Utilizatorii autentificați pot posta" on public.discussions for insert with check (auth.uid() = user_id);
-- create policy "Utilizatorii pot șterge propriile postări" on public.discussions for delete using (auth.uid() = user_id);
-- create policy "Utilizatorii pot edita propriile postări" on public.discussions for update using (auth.uid() = user_id);
-- grant update on table public.discussions to authenticated;
-- create policy "dislike_own_write" on public.discussion_likes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- create policy "dislike_read" on public.discussion_likes for select using (true);
-- create policy "rezolvari_select_public" on public.rezolvari for select using (true);
-- create policy "content_modify_service" on public.content for all using (auth.role() = 'service_role');
-- create policy "rezolvari_modify_service" on public.rezolvari for all using (auth.role() = 'service_role');
-- create index if not exists idx_daily_exercises_user_day on public.daily_exercises (user_id, day desc);
-- create index if not exists idx_daily_tests_user_day on public.daily_tests (user_id, day desc);
-- create index if not exists idx_missions_user_day on public.daily_missions (user_id, day);
-- create index if not exists idx_discussion_likes_discussion on public.discussion_likes (discussion_id);
-- create index if not exists idx_disclike_disc on public.discussion_likes (discussion_id);
-- create index if not exists idx_aik_source on public.ai_knowledge (source_type, source_id);
-- create index if not exists idx_mastery_user on public.ai_skill_mastery (user_id);
-- create index if not exists idx_aifb_message on public.ai_feedback (message_id);
-- create index if not exists idx_disc_parent on public.discussions (parent_id);
-- create index if not exists idx_mentor_students_mentor on public.mentor_students (mentor_id);
-- create index if not exists idx_aires_assignment on public.ai_assignment_results (assignment_id);
-- create index if not exists idx_user_badges_user on public.user_badges (user_id);
-- create index if not exists idx_pubres_public on public.ai_public_results (public_id);
-- create index if not exists idx_progress_user on public.progress (user_id);
-- create index if not exists idx_ai_pdf_results_user on public.ai_pdf_results (user_id);
-- create index if not exists idx_reviews_user on public.reviews (user_id);
-- create index if not exists idx_gpicks_assign on public.group_assignment_picks (assignment_id);
-- create index if not exists idx_hwprog_hw on public.homework_progress (homework_id);
-- create index if not exists idx_chapter_state_user on public.chapter_state (user_id);
-- create index if not exists idx_tscores_board on public.tournament_scores (tournament_id, user_id);
-- drop index if exists public.idx_broadcast_reads_user;
-- commit;
