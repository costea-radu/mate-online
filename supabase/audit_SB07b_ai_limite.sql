-- =====================================================================
-- Audit SB-07b — fără PDF-uri în bază; payload de cel mult 256 KB (DB-14)
-- Se aplică DUPĂ mutarea PDF-urilor (scripts/migrate-base64-pdfs.mjs --aplica)
-- și după publicarea clientului care nu mai scrie base64 (src/lib/aiClient.js).
-- Apoi proprietarul rulează în Supabase → SQL Editor:
--   VACUUM FULL public.ai_personal_items;
-- (blochează tabela câteva secunde și eliberează efectiv cei ~32 MB).
-- Se poate rula de mai multe ori.
-- =====================================================================

alter table public.ai_personal_items drop constraint if exists ai_personal_items_no_base64;
alter table public.ai_personal_items drop constraint if exists ai_personal_items_payload_size;
alter table public.ai_personal_items
  add constraint ai_personal_items_no_base64 check (not (payload ? 'pdfBase64')),
  add constraint ai_personal_items_payload_size check (octet_length(payload::text) <= 262144);

-- ---------------------------------------------------------------------
-- ANULARE:
-- alter table public.ai_personal_items drop constraint if exists ai_personal_items_no_base64;
-- alter table public.ai_personal_items drop constraint if exists ai_personal_items_payload_size;
-- ---------------------------------------------------------------------
