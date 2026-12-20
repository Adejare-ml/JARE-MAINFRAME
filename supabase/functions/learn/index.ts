// Deno, deployed as a Supabase Edge Function: `supabase functions deploy learn`.
//
// The Learn page: a topic in, an explanation and 4 to 5 well-reviewed video
// series out (README, "Learning"). All the logic is in ./handler.ts and
// src/lib/learn; this file only connects the real clients.
//
// Secrets (copied from GitHub by .github/workflows/deploy-diet-functions.yml):
//
//   ANTHROPIC_API_KEY    the first model (claude-haiku-5-5)
//   NVIDIA_API_KEY       the fallback model (nvidia/nemotron-3.5-lightning-30b-a3b); either key will do
//   YOUTUBE_API_KEY      optional; real picks from the YouTube Data API
//   GEMINI_API_KEY       optional; without a YouTube key, Gemini search finds the
//                        series and YouTube's oEmbed confirms each link. With
//                        neither key the page gets YouTube searches, not picks
//   GEMINI_MODEL         optional; default gemini-2.5-flash (src/lib/learn/gemini.js)
//   LEARN_NVIDIA_MODEL   optional model override
//   LEARN_CLAUDE_MODEL   optional model override
//   NVIDIA_BASE_URL      default https://integrate.api.nvidia.com/v1
//   ALLOWED_ORIGIN       default https://jare-mainframe.pages.dev
//
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided
// by the platform.
import { createClient } from '@supabase/supabase-js'
import { makeHandler } from './handler.ts'

const env = (name: string) => Deno.env.get(name)

Deno.serve(
  makeHandler({
    env,
    userClient: (authHeader) => createClient(env('SUPABASE_URL')!, env('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } }),
    adminClient: () => createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!),
    fetch: (input, init) => fetch(input, init),
  }),
)
