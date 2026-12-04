-- =====================================================================
-- audit_SB18_plafon_sistem.sql — Audit SB-18 (COST-04): plafonul pentru joburile AI automate
--
-- Aplicat pe 5 dec. 2026 prin conectorul Supabase (migrația audit_sb18_plafon_sistem).
-- Idempotent: funcția se recreează; rândul din app_settings nu se suprascrie dacă există.
--
-- 1. ai_cost_automat(): costul AI de azi și din luna curentă (ora României), în micro-lei:
--    automat_* = fără utilizator (joburile automate și generările comune), total_* = tot.
--    O citesc api/_lib/plafonSistem.js (plafonul) și raportul zilnic (api/_lib/costwatch.js).
--    Doar rolul de serviciu o poate apela.
-- 2. app_settings['ai_plafon_sistem'] = { zi_lei: 20, luna_lei: 200 } — decizia D17 (5 dec. 2026).
--    Se schimbă direct în tabelă, fără publicare (are efect în cel mult un minut); 0 = nimic automat.
--    Exemplu: update public.app_settings set value = '{"zi_lei": 30, "luna_lei": 250}' where key = 'ai_plafon_sistem';
--
-- Verificat înainte, cu o rulare de probă anulată: sumele funcției = calculul direct din ai_usage;
-- elevul și vizitatorul → 42501.
-- =====================================================================
create or replace function public.ai_cost_automat()
returns table (automat_zi bigint, automat_luna bigint, total_zi bigint, total_luna bigint)
language sql stable set search_path = public
as $$
  select coalesce(sum(u.cost_micro) filter (where u.user_id is null and u.created_at >= z.zi), 0)::bigint,
         coalesce(sum(u.cost_micro) filter (where u.user_id is null), 0)::bigint,
         coalesce(sum(u.cost_micro) filter (where u.created_at >= z.zi), 0)::bigint,
         coalesce(sum(u.cost_micro), 0)::bigint
  from (select date_trunc('day', now() at time zone 'Europe/Bucharest') at time zone 'Europe/Bucharest' as zi,
               date_trunc('month', now() at time zone 'Europe/Bucharest') at time zone 'Europe/Bucharest' as luna) z
  join public.ai_usage u on u.created_at >= z.luna
$$;
revoke all on function public.ai_cost_automat() from public, anon, authenticated;
grant execute on function public.ai_cost_automat() to service_role;

-- decizia D17 (5 dec. 2026): 20 lei pe zi, 200 lei pe lună
insert into public.app_settings (key, value) values ('ai_plafon_sistem', '{"zi_lei": 20, "luna_lei": 200}'::jsonb)
on conflict (key) do nothing;

-- =====================================================================
-- ANULARE — doar la nevoie (codul merge și fără ele: fără funcție, joburile rulează ca înainte)
-- =====================================================================
-- drop function if exists public.ai_cost_automat();
-- delete from public.app_settings where key = 'ai_plafon_sistem';
