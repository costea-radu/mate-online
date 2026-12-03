-- =====================================================================
-- Audit SB-15 — urme de audit (DB-16, PAY-05)
-- (1) profiles.updated_at se actualizează la fiecare schimbare;
-- (2) profiles_audit: orice schimbare a câmpurilor sensibile (is_admin,
--     subscription_status, stripe_customer_id, subscription_id, role, email),
--     cu rolul și id-ul celui care a făcut-o. Rândurile dispar odată cu profilul
--     (on delete cascade), pentru că rețin și e-mailuri — date personale (SB-14);
-- (3) stripe_events: registrul evenimentelor Stripe (cheie = id-ul evenimentului);
--     api/stripe-webhook.js îl folosește ca să nu proceseze de două ori același eveniment.
-- Tabelele noi respectă regula din CLAUDE.md: RLS + GRANT în același fișier,
-- fără anon; le citește și scrie doar serverul (politică doar pentru service_role).
-- Se poate rula de mai multe ori.
-- =====================================================================

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
revoke all on function public.set_updated_at() from public, anon, authenticated;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create table if not exists public.profiles_audit (
  id         bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  changed_at timestamptz not null default now(),
  actor_role text,
  actor_id   uuid,
  field      text not null,
  old_value  text,
  new_value  text
);
alter table public.profiles_audit enable row level security;
grant select, insert, update, delete on public.profiles_audit to authenticated;
grant select, insert, update, delete on public.profiles_audit to service_role;
revoke all on public.profiles_audit from anon;
drop policy if exists profiles_audit_service on public.profiles_audit;
create policy profiles_audit_service on public.profiles_audit
  for all to service_role using (true) with check (true);
create index if not exists profiles_audit_profile_idx on public.profiles_audit (profile_id, changed_at desc);

create or replace function public.profiles_audit_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare f text; jn jsonb := to_jsonb(new); jo jsonb := to_jsonb(old);
begin
  foreach f in array array['is_admin','subscription_status','stripe_customer_id','subscription_id','role','email'] loop
    if (jn ->> f) is distinct from (jo ->> f) then
      insert into public.profiles_audit (profile_id, actor_role, actor_id, field, old_value, new_value)
      values (new.id, auth.role(), auth.uid(), f, jo ->> f, jn ->> f);
    end if;
  end loop;
  return null;
end $$;
revoke all on function public.profiles_audit_write() from public, anon, authenticated;

drop trigger if exists trg_profiles_audit on public.profiles;
create trigger trg_profiles_audit
  after update on public.profiles
  for each row execute function public.profiles_audit_write();

create table if not exists public.stripe_events (
  id          text primary key,
  type        text not null,
  created     timestamptz,
  received_at timestamptz not null default now(),
  processed   boolean not null default false,
  note        text
);
alter table public.stripe_events enable row level security;
grant select, insert, update, delete on public.stripe_events to authenticated;
grant select, insert, update, delete on public.stripe_events to service_role;
revoke all on public.stripe_events from anon;
drop policy if exists stripe_events_service on public.stripe_events;
create policy stripe_events_service on public.stripe_events
  for all to service_role using (true) with check (true);

-- ---------------------------------------------------------------------
-- ANULARE:
-- drop trigger if exists trg_profiles_audit on public.profiles;
-- drop trigger if exists trg_profiles_updated_at on public.profiles;
-- drop function if exists public.profiles_audit_write();
-- drop function if exists public.set_updated_at();
-- drop table if exists public.profiles_audit;
-- drop table if exists public.stripe_events;
-- ---------------------------------------------------------------------
