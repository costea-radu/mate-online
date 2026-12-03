-- =====================================================================
-- Audit SB-07a — tabelele Profesorului Virtual: scriere limitată (DB-06)
-- ai_conversations și ai_messages: browserul doar citește; le scrie serverul,
-- cu cheia de serviciu (în browser nu există scrieri — verificat pe 3 dec.).
-- ai_personal_items („Testele mele”): browserul scrie în continuare, dar cel
-- mult 500 de materiale pe cont (maximul de azi: 119).
-- Aplicat pe 3 dec. 2026, ca migrația audit_sb07a_ai_scriere.
-- Se poate rula de mai multe ori.
-- =====================================================================

drop policy if exists conv_own on public.ai_conversations;
drop policy if exists conv_own_read on public.ai_conversations;
create policy conv_own_read on public.ai_conversations
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists msg_own on public.ai_messages;
drop policy if exists msg_own_read on public.ai_messages;
create policy msg_own_read on public.ai_messages
  for select to authenticated
  using (exists (select 1 from public.ai_conversations c
                 where c.id = ai_messages.conversation_id
                   and c.user_id = (select auth.uid())));

revoke insert, update, delete, truncate
  on table public.ai_conversations, public.ai_messages from anon, authenticated;

create or replace function public.ai_personal_items_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if coalesce(auth.role(), '') = 'authenticated' then
    select count(*) into n from public.ai_personal_items where user_id = new.user_id;
    if n >= 500 then
      raise exception 'Ai atins numărul maxim de materiale personale (500).' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.ai_personal_items_cap() from public, anon, authenticated;

drop trigger if exists trg_ai_personal_items_cap on public.ai_personal_items;
create trigger trg_ai_personal_items_cap
  before insert on public.ai_personal_items
  for each row execute function public.ai_personal_items_cap();

-- ---------------------------------------------------------------------
-- ANULARE (politicile de dinainte, citite din pg_policies pe 3 dec.):
-- drop trigger if exists trg_ai_personal_items_cap on public.ai_personal_items;
-- drop function if exists public.ai_personal_items_cap();
-- grant insert, update, delete on table public.ai_conversations, public.ai_messages to authenticated;
-- drop policy if exists conv_own_read on public.ai_conversations;
-- drop policy if exists msg_own_read on public.ai_messages;
-- create policy conv_own on public.ai_conversations for all
--   using ((auth.uid() = user_id) or (auth.role() = 'service_role'))
--   with check ((auth.uid() = user_id) or (auth.role() = 'service_role'));
-- create policy msg_own on public.ai_messages for all
--   using ((auth.role() = 'service_role') or exists (select 1 from public.ai_conversations c where c.id = ai_messages.conversation_id and c.user_id = auth.uid()))
--   with check ((auth.role() = 'service_role') or exists (select 1 from public.ai_conversations c where c.id = ai_messages.conversation_id and c.user_id = auth.uid()));
-- ---------------------------------------------------------------------
