-- =====================================================================
-- Audit SB-16 — indexul vectorial nefolosit (DB-17), decizia D16 = varianta A
-- idx_aik_embedding (HNSW, 86 MB) avea 0 folosiri: funcțiile match_ai_knowledge*
-- rulează cu plan generic și parcurg oricum tabela (9.894 de fragmente pe 4 dec. 2026).
-- Înainte de ștergere: 10 căutări de control (vectorială și hibridă) au dat exact
-- aceleași rezultate cu și fără index.
-- Aplicat pe 4 dec. 2026, ca migrația audit_sb16_index_vectorial.
--
-- Când ai_knowledge trece de ~50.000 de fragmente: se recreează indexul (blocul de
-- mai jos) ȘI se rescrie căutarea în PL/pgSQL cu EXECUTE … USING și
-- hnsw.iterative_scan (varianta B din audit), altfel indexul tot nu e folosit.
-- =====================================================================

drop index if exists public.idx_aik_embedding;

-- ---------------------------------------------------------------------
-- ANULARE / RECREARE:
-- create index if not exists idx_aik_embedding on public.ai_knowledge using hnsw (embedding vector_cosine_ops);
-- ---------------------------------------------------------------------
