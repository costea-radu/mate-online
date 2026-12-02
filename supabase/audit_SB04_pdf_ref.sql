-- =====================================================================
-- Audit SB-04 — referințe sigure către PDF-uri (API-01)
-- Constrângeri CHECK: bucketul e întotdeauna personal-pdfs; calea începe
-- cu id-ul proprietarului (ai_personal_items) sau cu public-library/
-- (ai_public_library); fără „..”, fără „\”, cel mult 300 de caractere.
-- Aceleași reguli le aplică serverul în api/_lib/pdfRef.js.
-- Se poate rula de mai multe ori. Dacă ADD CONSTRAINT e refuzat, a apărut
-- un rând neconform: se raportează (id și tip), nu se modifică datele.
-- =====================================================================

alter table public.ai_personal_items drop constraint if exists ai_personal_items_pdf_ref_own;
alter table public.ai_personal_items
  add constraint ai_personal_items_pdf_ref_own check (
    payload->>'pdfPath' is null
    or (coalesce(payload->>'bucket', 'personal-pdfs') = 'personal-pdfs'
        and split_part(payload->>'pdfPath', '/', 1) = user_id::text
        and length(payload->>'pdfPath') <= 300
        and position('..' in payload->>'pdfPath') = 0
        and strpos(payload->>'pdfPath', chr(92)) = 0)
  );

alter table public.ai_public_library drop constraint if exists ai_public_library_pdf_ref;
alter table public.ai_public_library
  add constraint ai_public_library_pdf_ref check (
    payload->>'pdfPath' is null
    or (coalesce(payload->>'bucket', 'personal-pdfs') = 'personal-pdfs'
        and payload->>'pdfPath' like 'public-library/%'
        and length(payload->>'pdfPath') <= 300
        and position('..' in payload->>'pdfPath') = 0
        and strpos(payload->>'pdfPath', chr(92)) = 0)
  );

-- ---------------------------------------------------------------------
-- ANULARE:
-- alter table public.ai_personal_items drop constraint if exists ai_personal_items_pdf_ref_own;
-- alter table public.ai_public_library drop constraint if exists ai_public_library_pdf_ref;
-- ---------------------------------------------------------------------
