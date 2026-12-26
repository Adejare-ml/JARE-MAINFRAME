# Jare Mainframe Mobile (Expo / React Native)

Companion iOS & Android app for `JARE-MAINFRAME`, sharing the pure-ESM domain core under `../src/lib` (`@jare/core`) and persisting offline mutations through an encrypted local SQLite `sync_outbox`.

## Security Model

Only `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, and `EXPO_PUBLIC_BROKER_URL` belong in mobile config. All privileged operations (`GITHUB_TOKEN` workflow dispatch, iOS Shortcut HMAC webhooks, `ingest_alert_transaction`, LLM keys) stay behind Supabase Edge Functions (`ingest-mobile-alert`, `diet-*`, `learn`) and the Cloudflare Worker Broker (`../workers/mobile-broker`).

## Commands

```bash
cd mobile
npm install
npx tsc --noEmit
node --test tests/*.test.mjs
npx expo start --dev-client
```
