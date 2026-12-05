-- =====================================================================
-- raport_storage.sql — Audit SB-08 (OPS-03): raportul fișierelor din Storage. DOAR CITIRE.
--
-- Rulat prima dată pe 5 dec. 2026 (rezultatele: AUDIT_TEHNIC/PROGRESS_AUDIT.md, pasul 20).
-- 1. Totaluri pe bucketuri (T-08.1, ca V7).
-- 2. Adrese rupte (T-08.4): rânduri care trimit la un fișier care nu mai există în Storage.
-- 3. Fișiere fără nicio referință în bază, pe bucketuri și foldere; lista lor (comentată la final).
--
-- Folosite prin convenție (nu apar în bază, NU sunt orfane):
--   content-files/_pagina2-originale/<id>/   originalele pentru „⬛ Original" (api/_lib/pagina2Run.js)
--   live-media/voce/                         memoria vocii, căutată după amprentă (api/live.js)
--   content-files/agent-formats/_cron-heartbeat.json   semnalul cronului de agenți (api/agent-cron.js)
--   content-files/_continut-generat/         fluxul de conținut generat (api/_lib/continutGenerat.js)
-- O tabelă nouă care ține adrese de fișiere se adaugă în lista `src` de mai jos.
-- Nu șterge nimic. Înainte de orice ștergere: lista la proprietar și o copie a fișierelor.
-- =====================================================================

-- 1. Totaluri pe bucketuri
select bucket_id, count(*) as obiecte, pg_size_pretty(sum(coalesce((metadata->>'size')::bigint, 0))) as marime
from storage.objects group by 1 order by 1;

-- 2 + 3. Adrese rupte și fișiere fără referință
with src(t) as (
  select coalesce(c.file_url, '') || ' ' || coalesce(c.manual_content, '') || ' ' || coalesce(c.interactive_data::text, '') from public.content c
  union all select r::text from public.rezolvari r
  union all select f::text from public.fise_banca f
  union all select b.file_url from public.barem_explicatii b where b.file_url is not null
  union all select d.file_url from public.discussions d where d.file_url is not null
  union all select m.audio_url from public.live_messages m where m.audio_url is not null
  union all select coalesce(l.progress::text, '') || ' ' || coalesce(l.script::text, '') from public.live_lessons l
  union all select coalesce(p.payload->>'pdfPath', '') || ' ' || p.payload::text from public.ai_personal_items p
  union all select coalesce(p.payload->>'pdfPath', '') || ' ' || p.payload::text from public.ai_public_library p
  union all select s.value::text from public.app_settings s
  union all select sp::text from public.social_posts sp
  union all select cm.attachment::text from public.chat_messages cm where cm.attachment is not null
  union all select a::text from public.agent_tasks a where a::text like '%agent-formats%' or a::text like '%videos/%'
  union all select e.file_url from public.exam_bot_index e where e.file_url is not null
  union all select x.file_url from public.ai_pdf_text x where x.file_url is not null
  union all select cc.file_url from public.content_checks cc where cc.file_url is not null
),
caile as (
  select distinct m[1] as enc from src,
    regexp_matches(src.t, '((?:pdf|interactive|_pagina2-alb|_pagina2-originale|agent-formats|_continut-generat|videos|rezolvari|lessons|voce|answers|public-library|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[^"'',?#\s<>\\)]+)', 'g') as m
),
decod as (   -- adresele din URL-uri pot avea %XX: se decodează înainte de comparare
  select distinct coalesce(dec.v, c.enc) as cale from caile c left join lateral (
    select convert_from(string_agg(case when z.tok ~ '^%[0-9A-Fa-f]{2}$' then decode(substr(z.tok, 2), 'hex') else convert_to(z.tok, 'UTF8') end, ''::bytea order by t.ord), 'UTF8') as v
    from regexp_matches(c.enc, '(%[0-9A-Fa-f]{2}|[^%]+|%)', 'g') with ordinality as t(a, ord), lateral (select t.a[1] as tok) z
    where c.enc ~ '%[0-9A-Fa-f]{2}') dec on true
),
obj as (
  select o.bucket_id, o.name, split_part(o.name, '/', 1) as pref, o.created_at, coalesce((o.metadata->>'size')::bigint, 0) as sz, (d.cale is not null) as folosit
  from storage.objects o left join decod d on d.cale = o.name
),
refurl as (
  select 'content' as sursa, c.file_url as u from public.content c where c.file_url like '%/storage/v1/object/%'
  union all select 'rezolvari', file_url from public.rezolvari where file_url like '%/storage/v1/object/%'
  union all select 'fise_banca', file_url from public.fise_banca where file_url like '%/storage/v1/object/%'
  union all select 'barem_explicatii', file_url from public.barem_explicatii where file_url like '%/storage/v1/object/%'
  union all select 'discussions', file_url from public.discussions where file_url like '%/storage/v1/object/%'
  union all select 'live_messages', audio_url from public.live_messages where audio_url like '%/storage/v1/object/%'
),
refp as (
  select r.sursa,
         substring(r.u from '/storage/v1/object/(?:public|sign|authenticated)/([^/]+)/') as b,
         substring(r.u from '/storage/v1/object/(?:public|sign|authenticated)/[^/]+/([^?#]+)') as penc
  from refurl r
),
refd as (    -- la fel: adresele cu %XX se decodează (pe 5 dec., 101 materiale le aveau)
  select p.sursa, p.b, coalesce(dec.v, p.penc) as cale from refp p left join lateral (
    select convert_from(string_agg(case when z.tok ~ '^%[0-9A-Fa-f]{2}$' then decode(substr(z.tok, 2), 'hex') else convert_to(z.tok, 'UTF8') end, ''::bytea order by t.ord), 'UTF8') as v
    from regexp_matches(p.penc, '(%[0-9A-Fa-f]{2}|[^%]+|%)', 'g') with ordinality as t(a, ord), lateral (select t.a[1] as tok) z
    where p.penc ~ '%[0-9A-Fa-f]{2}') dec on true
)
select 'rupte' as ce, sursa as unde,
       (count(*) filter (where not exists (select 1 from storage.objects o where o.bucket_id = refd.b and o.name = refd.cale)))::text || ' din ' || count(*) as cat
from refd group by sursa
union all
select 'fara referinta', bucket_id || '/' || case when pref ~ '^[0-9a-f]{8}-' then '<utilizator>' else pref end,
       count(*) filter (where not folosit) || ' din ' || count(*) || ' (' || pg_size_pretty(coalesce(sum(sz) filter (where not folosit), 0)) || ')'
from obj group by 1, 2
order by 1, 2;
-- Notă: adresele cu caractere codate (%XX) se decodează înainte de comparare; fără asta, 101 materiale ar părea rupte.

-- Lista fișierelor fără referință, fără cele folosite prin convenție — înlocuiește select-ul final de mai sus cu:
-- select bucket_id, name, pg_size_pretty(sz) as marime, created_at from obj
-- where not folosit
--   and not (bucket_id = 'content-files' and (pref in ('_pagina2-originale', '_continut-generat') or name = 'agent-formats/_cron-heartbeat.json'))
--   and not (bucket_id = 'live-media' and pref = 'voce')
-- order by bucket_id, created_at;
