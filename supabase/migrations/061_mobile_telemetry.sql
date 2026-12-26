-- ============================================================================
-- 061_mobile_telemetry.sql
--
-- Run after 060. Idempotent; safe to re-run.
--
-- Operational telemetry from the JARE-MAINFRAME mobile app (outbox flush depth,
-- RPC latency, Edge Function cold starts, Realtime reconnects, crash
-- breadcrumbs). Strictly scrubbed of PII, bank narrations, payees, naira
-- amounts, and auth tokens; rows auto-prune after 30 days.
-- ============================================================================

create table if not exists mobile_telemetry_events (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid(),
  client_event_id text not null,
  kind            text not null,
  duration_ms     integer,
  status          text not null default 'ok',
  meta            jsonb not null default '{}'::jsonb,
  app_version     text,
  platform        text,
  created_at      timestamptz not null default now()
);

alter table mobile_telemetry_events add column if not exists user_id         uuid not null default auth.uid();
alter table mobile_telemetry_events add column if not exists client_event_id text;
alter table mobile_telemetry_events add column if not exists kind            text;
alter table mobile_telemetry_events add column if not exists duration_ms     integer;
alter table mobile_telemetry_events add column if not exists status          text not null default 'ok';
alter table mobile_telemetry_events add column if not exists meta            jsonb not null default '{}'::jsonb;
alter table mobile_telemetry_events add column if not exists app_version     text;
alter table mobile_telemetry_events add column if not exists platform        text;
alter table mobile_telemetry_events add column if not exists created_at      timestamptz not null default now();

alter table mobile_telemetry_events drop constraint if exists mobile_telemetry_events_ok;
alter table mobile_telemetry_events add  constraint mobile_telemetry_events_ok check (
      length(trim(client_event_id)) between 1 and 120
  and length(trim(kind)) between 1 and 80
  and (duration_ms is null or duration_ms >= 0)
  and status in ('ok', 'warn', 'error')
  and jsonb_typeof(meta) = 'object'
);

create unique index if not exists mobile_telemetry_owner_client_idx
  on mobile_telemetry_events (user_id, client_event_id);

create index if not exists mobile_telemetry_owner_created_idx
  on mobile_telemetry_events (user_id, created_at desc);

alter table mobile_telemetry_events enable row level security;

drop policy if exists mobile_telemetry_events_owner_all on mobile_telemetry_events;
create policy mobile_telemetry_events_owner_all on mobile_telemetry_events
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function prune_mobile_telemetry_events(p_days integer default 30)
returns integer
language plpgsql
security invoker
as $$
declare
  v_deleted integer;
  v_days    integer := greatest(1, least(coalesce(p_days, 30), 365));
begin
  delete from mobile_telemetry_events
   where created_at < now() - make_interval(days => v_days);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end
$$;

revoke execute on function prune_mobile_telemetry_events(integer) from public, anon;
grant  execute on function prune_mobile_telemetry_events(integer) to authenticated;


-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------

do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000000061';
begin
  if not exists (select 1 from pg_class where oid = 'public.mobile_telemetry_events'::regclass and relrowsecurity) then
    raise exception 'mobile_telemetry_events must have row level security enabled';
  end if;

  begin
    insert into mobile_telemetry_events (user_id, client_event_id, kind, duration_ms, status, meta, platform)
    values (v_user, 'evt-061-probe', 'outbox_flush', 42, 'ok', '{"count":1}'::jsonb, 'android');

    begin
      insert into mobile_telemetry_events (user_id, client_event_id, kind, status)
      values (v_user, 'evt-061-probe', 'outbox_flush', 'ok');
      raise exception 'duplicate client_event_id was accepted';
    exception when unique_violation then null;
    end;

    raise exception using errcode = 'P0061', message = 'probe 061 rolled back';
  exception when sqlstate 'P0061' then null;
  end;

  raise notice 'mobile telemetry verified: owner-scoped RLS and idempotent client_event_id active';
end
$$;
