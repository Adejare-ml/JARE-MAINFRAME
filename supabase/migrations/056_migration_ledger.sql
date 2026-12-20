-- ============================================================================
-- 056_migration_ledger.sql
--
-- Run after 055. Idempotent; safe to re-run.
--
-- A database that can prove it is up to date. Until now nothing recorded
-- which files in supabase/migrations had been applied: the live database
-- was brought up to date by hand (046, 047, 050 and 055 pasted in the SQL
-- editor, 052's missing function as "052b_diet_replace_items"), and
-- Supabase's own supabase_migrations.schema_migrations only lists what went
-- through the CLI or MCP, under names that mix '001' and timestamps. The
-- app could only guess, from columns, and a migration that changes nothing
-- but a function was invisible to it.
--
-- jare_migrations is one row per repository file, written by
-- scripts/migrate.mjs: when it runs a file (applied_by 'migrate.mjs') or
-- marks one applied without running it (applied_by 'baseline'). The
-- checksum is the sha256 of the file's text, so a file edited after it was
-- applied shows as drift. This file seeds its own row (applied_by 'hand',
-- no checksum) so pasting it in the SQL editor also counts; migrate.mjs
-- fills the checksum in when it records it.
--
-- The browser never reads the table. It calls jare_schema_version(), which
-- answers only the list of applied filenames, and compares it with the
-- files the app was built with (src/lib/migrationFiles.js) so Settings and
-- the status rail can say "Database behind: 057_net_position".
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. The ledger
-- ---------------------------------------------------------------------------

create table if not exists jare_migrations (
  filename   text primary key check (filename ~ '^[0-9]{3}_.+\.sql$'),
  checksum   text check (checksum is null or checksum ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now(),
  applied_by text not null default 'hand'
);

comment on table jare_migrations is
  'One row per supabase/migrations file applied to this database (scripts/migrate.mjs). applied_by: migrate.mjs (run), baseline (marked, not run), hand (pasted).';

-- No policies: with RLS on, anon and authenticated see nothing even if a
-- grant slipped back. The default privileges Supabase gives every new
-- table in public are taken away as well. migrate.mjs connects as the
-- database owner and is unaffected by either.
alter table jare_migrations enable row level security;
revoke all on table jare_migrations from public, anon, authenticated;

insert into jare_migrations (filename, checksum, applied_by)
values ('056_migration_ledger.sql', null, 'hand')
on conflict (filename) do nothing;


-- ---------------------------------------------------------------------------
-- 2. What the app may ask
-- ---------------------------------------------------------------------------

-- Filenames only, sorted. They are the names of files in a repository, not
-- the owner's data, so any signed-in session may read them; anon may not.
create or replace function jare_schema_version() returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(filename order by filename), '{}'::text[]) from jare_migrations;
$$;

revoke execute on function jare_schema_version() from public, anon;
grant execute on function jare_schema_version() to authenticated;


-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------

do $$
declare
  v text[];
begin
  if not exists (select 1 from pg_class where oid = 'public.jare_migrations'::regclass and relrowsecurity) then
    raise exception 'jare_migrations has row level security off';
  end if;
  if has_table_privilege('anon', 'public.jare_migrations', 'select')
     or has_table_privilege('authenticated', 'public.jare_migrations', 'select')
     or has_table_privilege('authenticated', 'public.jare_migrations', 'insert') then
    raise exception 'the browser roles can reach jare_migrations directly';
  end if;
  if has_function_privilege('anon', 'jare_schema_version()', 'execute') then
    raise exception 'anon can execute jare_schema_version()';
  end if;
  if not has_function_privilege('authenticated', 'jare_schema_version()', 'execute') then
    raise exception 'authenticated cannot execute jare_schema_version()';
  end if;
  v := jare_schema_version();
  if not ('056_migration_ledger.sql' = any (v)) then
    raise exception 'the ledger does not record itself: %', v;
  end if;
  raise notice 'migration ledger verified: % file(s) recorded, browser reads filenames only', cardinality(v);
end
$$;
