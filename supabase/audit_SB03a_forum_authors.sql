-- ============================================================================
-- audit_SB03a_forum_authors.sql — SB-03, pasul A, din auditul tehnic (AUDIT_TEHNIC/HANDOFF_OPUS.md)
-- APLICAT în producție pe 2 dec. 2026 prin conectorul Supabase (migrarea „audit_sb03a_forum_authors”).
--
-- Doar adaugă; nu restrânge nimic. Forumul primește numele afișat și poza autorilor, NUMAI
-- pentru utilizatorii care au postat, fără e-mail sau alte coloane. Înlocuiește citirea directă
-- a tabelei profiles din browser (Discussions.jsx), pe care pasul C o restrânge la rândul propriu.
--
-- Verificat: anon și authenticated o pot apela; întoarce cei 6 autori ai forumului, toți cu nume;
-- pentru utilizatori care n-au postat nu întoarce nimic.
-- Consilierul de securitate Supabase o semnalează (funcție SECURITY DEFINER apelabilă din
-- browser) — asumat: întoarce doar date deja publice în forum.
-- ============================================================================
create or replace function public.forum_authors(ids uuid[])
returns table (id uuid, full_name text, avatar_url text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id,
         coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.username), '')) as full_name,
         p.avatar_url
  from public.profiles p
  where cardinality(ids) <= 200
    and p.id = any (ids)
    and exists (select 1 from public.discussions d where d.user_id = p.id);
$$;

revoke execute on function public.forum_authors(uuid[]) from public;
grant  execute on function public.forum_authors(uuid[]) to anon, authenticated, service_role;

-- ANULARE: drop function if exists public.forum_authors(uuid[]);
