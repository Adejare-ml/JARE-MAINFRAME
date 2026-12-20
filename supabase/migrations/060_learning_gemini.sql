-- ============================================================================
-- 060_learning_gemini.sql
--
-- Run after 059 (it changes learning_topics). Idempotent; safe to re-run.
--
-- Learn can now find its videos with Gemini: when there is no
-- YOUTUBE_API_KEY but there is a GEMINI_API_KEY, the learn function asks
-- Gemini (with Google Search) for video series and keeps only the links
-- YouTube's oEmbed endpoint confirms (src/lib/learn/gemini.js). Those rows
-- say so in video_source:
--
--   video_source      youtube (picked by rule from the YouTube Data API) |
--                     gemini  (found by Gemini search, checked on YouTube) |
--                     search  (plain YouTube searches: no key, or it failed)
--
-- The rest of learning_topics_ok is 059's, unchanged. Before this file runs
-- the function still answers: a refused 'gemini' row is stored as 'search'
-- with the same videos panel (src/lib/learn/cache.js rowBefore060).
-- ============================================================================

alter table learning_topics drop constraint if exists learning_topics_ok;
alter table learning_topics add  constraint learning_topics_ok check (
      char_length(topic) between 2 and 120
  and char_length(topic_key) between 1 and 120
  and jsonb_typeof(explanation) = 'object'
  and jsonb_typeof(videos) = 'object'
  and explanation_source in ('nvidia', 'claude')
  and video_source in ('youtube', 'gemini', 'search')
);


-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------

do $$
begin
  if (select count(*) from pg_constraint
       where conrelid = 'public.learning_topics'::regclass and conname = 'learning_topics_ok') <> 1 then
    raise exception 'learning_topics needs exactly one learning_topics_ok check';
  end if;

  -- A Gemini row is accepted. The probe is rolled back by the raise below,
  -- so nothing is left behind.
  begin
    begin
      insert into learning_topics (user_id, topic, topic_key, explanation, explanation_source, video_source)
      values ('00000000-0000-4000-8000-000000000060', 'probe 060', 'probe 060', '{}', 'claude', 'gemini');
    exception when check_violation then
      raise exception 'a gemini video_source was refused';
    end;
    raise exception using errcode = 'P0060', message = 'probe 060 rolled back';
  exception when sqlstate 'P0060' then null;
  end;

  -- An unknown source is still refused, and 059's other checks still hold.
  begin
    insert into learning_topics (user_id, topic, topic_key, explanation, explanation_source, video_source)
    values ('00000000-0000-4000-8000-000000000060', 'probe 060', 'probe 060', '{}', 'claude', 'a model that made it up');
    raise exception 'an unknown video_source was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into learning_topics (user_id, topic, topic_key, explanation, explanation_source, video_source)
    values ('00000000-0000-4000-8000-000000000060', 'x', 'x', '{}', 'claude', 'gemini');
    raise exception 'a one-character topic was accepted';
  exception when check_violation then null;
  end;

  if exists (select 1 from learning_topics where user_id = '00000000-0000-4000-8000-000000000060') then
    raise exception 'the 060 probe row was left behind';
  end if;

  raise notice 'learning gemini verified: video_source allows youtube, gemini, search';
end
$$;
