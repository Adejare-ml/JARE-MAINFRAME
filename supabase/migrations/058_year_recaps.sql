-- ============================================================================
-- 058_year_recaps.sql
--
-- Run after 057. Idempotent; safe to re-run.
--
-- Where the Year in review's prose lives: one row per owner per year,
-- replaced (not accumulated) each time scripts/year-recap.mjs runs, on 20
-- December or by hand. Its own table rather than week_recaps with a marker:
-- week_recaps is unique on week_start alone, and 20 December is a Monday in
-- some years (2027), so a year row would collide with that week's recap.
--
--   figures    the numbers the sentences were written from (src/lib/yearRecap.js
--              yearRecap, trimmed by scripts/year-recap.mjs): spent, income,
--              net, months, categories. Stored so the recap can always show
--              its working, and so a run with no model still leaves the year.
--   sentences  [{"sentence": "...", "cites": "spent"}, ...], only what
--              src/lib/recapReview.js accepted, or the computed sentences
--              themselves when no model answered (model is then null).
--
-- The browser only reads it (the Year in review panel); the scheduled
-- script writes with the service key, which RLS does not stop. Owner-only
-- from the first version, like 042 and 043.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------

create table if not exists year_recaps (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid(),
  year        integer not null,
  -- The last day the figures count (20 December on a scheduled run).
  through     date not null,
  figures     jsonb not null default '{}'::jsonb,
  sentences   jsonb not null default '[]'::jsonb,
  -- Which provider phrased it ('ollama' | 'nvidia' | 'claude'), or null for
  -- the computed sentences.
  model       text,
  drafted_at  timestamptz not null default now(),
  created_at  timestamptz not null default now()
);

alter table year_recaps add column if not exists user_id    uuid not null default auth.uid();
alter table year_recaps add column if not exists year       integer;
alter table year_recaps add column if not exists through    date;
alter table year_recaps add column if not exists figures    jsonb not null default '{}'::jsonb;
alter table year_recaps add column if not exists sentences  jsonb not null default '[]'::jsonb;
alter table year_recaps add column if not exists model      text;
alter table year_recaps add column if not exists drafted_at timestamptz not null default now();
alter table year_recaps add column if not exists created_at timestamptz not null default now();

alter table year_recaps drop constraint if exists year_recaps_year_range;
alter table year_recaps add  constraint year_recaps_year_range check (year between 2000 and 2100);

alter table year_recaps drop constraint if exists year_recaps_sentences_is_array;
alter table year_recaps add  constraint year_recaps_sentences_is_array check (jsonb_typeof(sentences) = 'array');

-- What the script's upsert names in onConflict: one row per owner per year.
create unique index if not exists year_recaps_owner_year_idx on year_recaps (user_id, year);

alter table year_recaps enable row level security;

drop policy if exists year_recaps_owner_select on year_recaps;
create policy year_recaps_owner_select on year_recaps
  for select to authenticated using (auth.uid() = user_id);

-- Nobody signed out reads it; the browser never writes it.
revoke all on table year_recaps from anon;
revoke insert, update, delete, truncate on table year_recaps from authenticated;


-- ---------------------------------------------------------------------------
-- 2. Verify
--
-- Raising, in the style of 055 and 057. The probe rows use year 2000 and a
-- made-up owner, and are removed before the block ends.
-- ---------------------------------------------------------------------------

do $$
declare
  probe_owner uuid := '00000000-0000-4000-8000-000000000058';
  n           integer;
  s           jsonb;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.year_recaps'::regclass) then
    raise exception 'year_recaps has row level security off';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'year_recaps'
                  and policyname = 'year_recaps_owner_select' and cmd = 'SELECT') then
    raise exception 'year_recaps_owner_select policy was not created';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'year_recaps'
              and (qual is null or qual not like '%auth.uid()%')) then
    raise exception 'year_recaps has a policy that is not owner-only';
  end if;
  if has_table_privilege('anon', 'public.year_recaps', 'select') then
    raise exception 'anon can read year_recaps';
  end if;
  if has_table_privilege('authenticated', 'public.year_recaps', 'insert') then
    raise exception 'the browser can write year_recaps';
  end if;

  -- The upsert must replace the year, not add a second copy of it.
  insert into year_recaps (user_id, year, through, sentences, model)
  values (probe_owner, 2000, date '2000-12-20', '[{"sentence": "stale", "cites": "spent"}]'::jsonb, 'nvidia');
  insert into year_recaps (user_id, year, through, sentences, model)
  values (probe_owner, 2000, date '2000-12-20', '[{"sentence": "fresh", "cites": "spent"}]'::jsonb, null)
  on conflict (user_id, year) do update
    set sentences = excluded.sentences, model = excluded.model, through = excluded.through, drafted_at = now();

  select count(*), max(sentences::text)::jsonb into n, s from year_recaps where user_id = probe_owner and year = 2000;
  if n <> 1 then
    raise exception 'year_recaps upsert made % rows for one year; the unique index is not arbitrating', n;
  end if;
  if s->0->>'sentence' <> 'fresh' then
    raise exception 'year_recaps upsert did not replace the year it re-drafted';
  end if;

  delete from year_recaps where user_id = probe_owner;

  raise notice 'year_recaps verified: owner-only, read-only to the browser, one row per owner per year';
end
$$;
