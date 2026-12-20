-- ============================================================================
-- 059_learning.sql
--
-- Run after 057 (058 is reserved for another branch; this file does not
-- depend on it). Idempotent; safe to re-run.
--
-- Learn (the /learn page and the learn edge function): one row per topic
-- the owner has asked about, holding what came back, so
--   - the page lists recent topics and reopens one without a model call;
--   - the same topic asked again within 30 days is answered from here
--     (src/lib/learn/cache.js), which keeps YouTube's daily quota (a search
--     costs 100 of 10,000 units) and the model calls sane.
--
--   topic             what was typed, cleaned (2 to 120 characters)
--   topic_key         src/lib/learn/topic.js topicKey: lower case, punctuation
--                     dropped; unique per owner, so a topic is one row
--   explanation       the validated explanation (src/lib/learn/explanation.js)
--   videos            the videos panel: {source, items, searches, note}
--                     (src/lib/learn/videos.js videoPanel)
--   explanation_source  which model wrote it: nvidia | claude
--   video_source      youtube (picked by rule from the YouTube Data API) |
--                     search (plain YouTube searches: no key, or YouTube failed)
--   model             the exact model id
--   created_at        when this answer was made; a refresh rewrites it, and the
--                     30-day cache counts from it
--
-- The function writes with the caller's own token, so RLS applies: the owner
-- reads and writes only their rows. The function checks the pinned owner
-- itself before it spends a model call (jare_owner, 035).
-- ============================================================================

create table if not exists learning_topics (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid(),
  topic              text not null,
  topic_key          text not null,
  explanation        jsonb not null,
  videos             jsonb not null default '{}'::jsonb,
  explanation_source text not null,
  video_source       text not null,
  model              text,
  created_at         timestamptz not null default now()
);

alter table learning_topics add column if not exists user_id            uuid not null default auth.uid();
alter table learning_topics add column if not exists videos             jsonb not null default '{}'::jsonb;
alter table learning_topics add column if not exists model              text;
alter table learning_topics add column if not exists created_at         timestamptz not null default now();

alter table learning_topics drop constraint if exists learning_topics_ok;
alter table learning_topics add  constraint learning_topics_ok check (
      char_length(topic) between 2 and 120
  and char_length(topic_key) between 1 and 120
  and jsonb_typeof(explanation) = 'object'
  and jsonb_typeof(videos) = 'object'
  and explanation_source in ('nvidia', 'claude')
  and video_source in ('youtube', 'search')
);

create unique index if not exists learning_topics_user_key_idx on learning_topics (user_id, topic_key);
create index if not exists learning_topics_user_recent_idx on learning_topics (user_id, created_at desc);

alter table learning_topics enable row level security;
drop policy if exists learning_topics_all_authenticated on learning_topics;
create policy learning_topics_all_authenticated on learning_topics
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);


-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------

do $$
declare
  n integer;
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'learning_topics'
         and column_name in ('user_id', 'topic', 'topic_key', 'explanation', 'videos', 'explanation_source', 'video_source', 'model', 'created_at')) <> 9 then
    raise exception 'learning_topics is missing a column';
  end if;
  if not exists (select 1 from pg_class where relname = 'learning_topics' and relrowsecurity) then
    raise exception 'learning_topics must have row level security on';
  end if;
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'learning_topics' and qual like '%user_id%' and with_check like '%user_id%';
  if n <> 1 then
    raise exception 'expected exactly one owner-scoped policy on learning_topics, found %', n;
  end if;
  if not exists (select 1 from pg_indexes where tablename = 'learning_topics' and indexname = 'learning_topics_user_key_idx' and indexdef like '%UNIQUE%') then
    raise exception 'learning_topics needs a unique (user_id, topic_key) index for the cache';
  end if;

  -- The checks refuse what the function must never write.
  begin
    insert into learning_topics (user_id, topic, topic_key, explanation, explanation_source, video_source)
    values ('00000000-0000-4000-8000-000000000059', 'x', 'x', '{}', 'nvidia', 'search');
    raise exception 'a one-character topic was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into learning_topics (user_id, topic, topic_key, explanation, explanation_source, video_source)
    values ('00000000-0000-4000-8000-000000000059', 'probe 059', 'probe 059', '{}', 'a model that made it up', 'search');
    raise exception 'an unknown explanation_source was accepted';
  exception when check_violation then null;
  end;

  raise notice 'learning verified: learning_topics owned, unique per topic, checked';
end
$$;
