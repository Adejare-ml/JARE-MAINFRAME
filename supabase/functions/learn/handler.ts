// The learn request handler, with its outside world passed in.
//
// index.ts wires the real Supabase clients and the real fetch; handler_test.ts
// passes fakes, so every branch (not signed in, not the owner, a bad topic,
// a cached answer, Claude failing over to NVIDIA, both failing, with and
// without a YouTube key, before migration 059) runs without a network.
//
// The shape follows diet-parse: CORS to one origin, a GET health probe, the
// caller's JWT for reads and writes (RLS), the service role only to check
// the pinned owner, and every failure after the auth checks returned as
// HTTP 200 with {ok: false, reason}, because supabase-js turns a non-2xx
// into an error the page cannot read.
//
// The logic is in src/lib/learn (vitest covers it):
//   topic.js        the topic check and its cache key
//   explain.js      Claude Haiku, then NVIDIA; one retry on an invalid answer
//   videos.js       YouTube picks by rule, or honest searches without a key
//   cache.js        30 days per topic in learning_topics (059)
//
// A model never supplies a video or a link: explanation.js refuses an
// answer containing one, and videos come only from the YouTube Data API.
import { checkTopic } from '../../../src/lib/learn/topic.js'
import { explainTopic } from '../../../src/lib/learn/explain.js'
import { learnProviders } from '../../../src/lib/learn/providers.js'
import { findVideos, videoPanel } from '../../../src/lib/learn/videos.js'
import { isFresh, resultFromRow, rowFromResult, LEARN_COLUMNS } from '../../../src/lib/learn/cache.js'

export const SERVICE = 'learn'

/** The whole request stays well inside the platform's limit. */
export const BUDGET_MS = { explain: 45_000, youtubeCall: 8_000 }

// deno-lint-ignore no-explicit-any
type Client = any

export type Deps = {
  env: (name: string) => string | undefined
  userClient: (authHeader: string) => Client
  adminClient: () => Client
  fetch: typeof fetch
  now?: () => Date
}

const present = (v: string | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : '')

const tableMissing = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|could not find the table/i.test(error.message || '')))

export function makeHandler(deps: Deps) {
  const origin = deps.env('ALLOWED_ORIGIN') || 'https://jare-mainframe.pages.dev'
  const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', Vary: 'Origin' }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  const now = deps.now ?? (() => new Date())

  /** One YouTube API call, with a timeout, as findVideos wants it. */
  const fetchJson = async (url: string) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), BUDGET_MS.youtubeCall)
    try {
      const res = await deps.fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`YouTube ${res.status}: ${body?.error?.errors?.[0]?.reason || body?.error?.message || 'no detail'}`)
      return body
    } finally {
      clearTimeout(timer)
    }
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
    if (req.method === 'GET') {
      return json({
        ok: true,
        service: SERVICE,
        providers: { nvidia: Boolean(present(deps.env('NVIDIA_API_KEY'))), anthropic: Boolean(present(deps.env('ANTHROPIC_API_KEY'))), youtube: Boolean(present(deps.env('YOUTUBE_API_KEY'))) },
      })
    }
    if (req.method !== 'POST') return json({ ok: false, reason: 'POST only' }, 405)

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ ok: false, reason: 'missing Authorization header' }, 401)

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return json({ ok: false, reason: 'malformed request body' })
    }

    const user = deps.userClient(authHeader)
    const { data: userData, error: userError } = await user.auth.getUser()
    if (userError || !userData?.user) return json({ ok: false, reason: 'not signed in' }, 401)
    // The owner only: RLS keeps a stray account's rows apart, but nothing in
    // RLS stops it spending the owner's model and YouTube quota.
    const { data: pinned } = await deps.adminClient().from('jare_owner').select('user_id').limit(1).maybeSingle()
    if (!pinned?.user_id || pinned.user_id !== userData.user.id) return json({ ok: false, reason: 'this service answers its owner only' }, 403)

    const checked = checkTopic(body?.topic)
    if (!checked.ok) return json({ ok: false, reason: checked.reason })
    const { topic, key } = checked
    const started = Date.now()

    // The cache. A database behind 059 has no table: no cache, no saving.
    let canSave = true
    if (body?.refresh !== true) {
      const { data: row, error } = await user.from('learning_topics').select(LEARN_COLUMNS).eq('topic_key', key).maybeSingle()
      if (tableMissing(error)) canSave = false
      else if (row && isFresh(row.created_at, now())) {
        const cached = resultFromRow(row)
        if (cached) return json({ ok: true, ...cached, saved: true })
      }
    }

    const providers = learnProviders(deps.env, deps.fetch)
    const explained = await explainTopic({ topic, providers, budgetMs: BUDGET_MS.explain })
    if (!explained.ok) {
      console.warn(`${SERVICE}: no explanation:`, explained.reason)
      return json({ ok: false, reason: explained.reason })
    }

    const explanation = explained.explanation as { search_query?: string } & Record<string, unknown>
    const query = explanation.search_query || topic
    const ytKey = present(deps.env('YOUTUBE_API_KEY'))
    const found = ytKey ? await findVideos({ query, apiKey: ytKey, fetchJson }) : null
    if (found && !found.ok) console.warn(`${SERVICE}: YouTube:`, found.reason)
    const videos = videoPanel({ query, found })

    const result = { topic, key, explanation, videos, provider: explained.provider, model: explained.model }
    let saved = false
    let createdAt = now().toISOString()
    if (canSave) {
      const { data: savedRow, error } = await user
        .from('learning_topics')
        .upsert({ ...rowFromResult(result, userData.user.id), created_at: createdAt }, { onConflict: 'user_id,topic_key' })
        .select('created_at')
        .maybeSingle()
      if (error) console.warn(`${SERVICE}: not saved:`, error.message)
      else {
        saved = true
        createdAt = savedRow?.created_at ?? createdAt
      }
    }

    return json({
      ok: true,
      ...result,
      cached: false,
      createdAt,
      saved,
      attempts: explained.attempts,
      youtubeUnits: found?.units ?? 0,
      elapsedMs: Date.now() - started,
    })
  }
}
