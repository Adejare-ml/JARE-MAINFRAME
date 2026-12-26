-- ============================================================================
-- 062_unified_push.sql
--
-- Run after 061. Idempotent; safe to re-run.
--
-- Extends push_subscriptions (031) to carry native mobile push tokens
-- alongside Web Push VAPID subscriptions:
--   channel = 'webpush' -> endpoint + p256dh + auth (existing behaviour)
--   channel = 'fcm'     -> Android Firebase Cloud Messaging device_token
--   channel = 'apns'    -> iOS Apple Push Notification Service device_token
-- ============================================================================

alter table push_subscriptions add column if not exists channel      text not null default 'webpush';
alter table push_subscriptions add column if not exists device_token text;
alter table push_subscriptions add column if not exists platform     text;
alter table push_subscriptions add column if not exists app_version  text;

-- Web push keeps endpoint/p256dh/auth; FCM/APNs rows store device_token instead.
alter table push_subscriptions alter column endpoint drop not null;
alter table push_subscriptions alter column p256dh   drop not null;
alter table push_subscriptions alter column auth     drop not null;

alter table push_subscriptions drop constraint if exists push_subscriptions_endpoint_not_blank;
alter table push_subscriptions drop constraint if exists push_subscriptions_keys_not_blank;
alter table push_subscriptions drop constraint if exists push_subscriptions_channel_check;
alter table push_subscriptions drop constraint if exists push_subscriptions_payload_check;

alter table push_subscriptions add constraint push_subscriptions_channel_check
  check (channel in ('webpush', 'fcm', 'apns'));

alter table push_subscriptions add constraint push_subscriptions_payload_check
  check (
    (channel = 'webpush'
      and length(trim(coalesce(endpoint, ''))) > 0
      and length(trim(coalesce(p256dh, ''))) > 0
      and length(trim(coalesce(auth, ''))) > 0)
    or
    (channel in ('fcm', 'apns')
      and length(trim(coalesce(device_token, ''))) > 0)
  );

-- Keep (user_id, endpoint) unique for existing webpush upserts, and enforce
-- uniqueness for native device tokens per channel.
create unique index if not exists push_subscriptions_user_token_idx
  on push_subscriptions (user_id, channel, device_token)
  where device_token is not null;


-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------

do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000000062';
begin
  begin
    -- Valid webpush row still works
    insert into push_subscriptions (user_id, channel, endpoint, p256dh, auth, platform)
    values (v_user, 'webpush', 'https://push.example/062', 'k', 'a', 'web');

    -- Valid FCM and APNs rows work without webpush columns
    insert into push_subscriptions (user_id, channel, device_token, platform, app_version)
    values
      (v_user, 'fcm', 'fcm-token-062', 'android', '1.0.0'),
      (v_user, 'apns', 'apns-token-062', 'ios', '1.0.0');

    -- Missing device_token on fcm is rejected
    begin
      insert into push_subscriptions (user_id, channel, device_token)
      values (v_user, 'fcm', '   ');
      raise exception 'blank fcm token was accepted';
    exception when check_violation then null;
    end;

    -- Missing keys on webpush is rejected
    begin
      insert into push_subscriptions (user_id, channel, endpoint)
      values (v_user, 'webpush', 'https://push.example/bad');
      raise exception 'webpush row without keys was accepted';
    exception when check_violation then null;
    end;

    raise exception using errcode = 'P0062', message = 'probe 062 rolled back';
  exception when sqlstate 'P0062' then null;
  end;

  raise notice 'unified push verified: webpush, fcm and apns channels validated';
end
$$;
