-- =====================================================================
-- Audit SB-13 — privilegii minime (DB-15)
-- (1) anon nu scrie nicăieri (nicio politică nu-i permitea oricum — verificat);
-- (2) anon nu citește cele 30 de tabele folosite doar de server (browserul nu
--     le citește — verificat cu grep în src/), nici vederea ai_usage_daily;
-- (3) tabelele și secvențele noi create de `postgres` nu mai primesc nimic
--     implicit pentru anon și authenticated: acordarea explicită din fiecare
--     fișier (regula din CLAUDE.md) e singura sursă de drepturi.
-- Rămân citibile fără cont: content, reviews, reviews_stats, discussions,
-- articole etc.; `anon` păstrează SELECT pe profiles (politica reviews_select).
-- Atenție la tabelele noi cu `serial`/`bigserial` scrise din browser: cer și
--   grant usage on sequence public.<tabela>_id_seq to authenticated;
-- (cu `uuid default gen_random_uuid()` sau `generated … as identity` nu e nevoie).
-- Aplicat pe 3 dec. 2026, ca migrația audit_sb13_privilegii.
-- Se poate rula de mai multe ori.
-- =====================================================================

revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

revoke select on table
  public.admin_model_files, public.ai_cost_alerts, public.ai_ingest_queue, public.ai_knowledge,
  public.ai_mastery_snapshots, public.ai_pregen, public.ai_topups, public.ai_usage,
  public.arena_feed, public.chat_messages, public.chat_reads, public.chat_threads,
  public.duels, public.exam_bot_index, public.exam_bot_items, public.exam_bot_pages,
  public.exam_bot_runs, public.fise_banca, public.group_test_history, public.league_seasons,
  public.league_standings, public.live_lesson_qa, public.mentor_groups, public.mentor_students,
  public.page_views, public.tournament_entries, public.tournament_items,
  public.tournament_places, public.tournament_scores, public.tournaments
from anon;

revoke all on public.ai_usage_daily from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;

-- ---------------------------------------------------------------------
-- ANULARE (privilegiile de dinainte):
-- grant insert, update, delete, truncate, references, trigger on all tables in schema public to anon;
-- grant usage, select, update on all sequences in schema public to anon;
-- grant select on table <cele 30 de tabele de mai sus> to anon;
-- grant select on public.ai_usage_daily to anon, authenticated;
-- alter default privileges for role postgres in schema public grant all on tables to anon, authenticated;
-- alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated;
-- ---------------------------------------------------------------------
