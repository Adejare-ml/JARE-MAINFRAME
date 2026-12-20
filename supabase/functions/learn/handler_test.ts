// Tests for the learn handler, with fakes for Supabase, the models and YouTube.
// Run: cd supabase/functions/learn && deno test --allow-env   (CI runs it; see ci.yml).
// Named *_test.ts so Vitest leaves it to Deno. No network, no keys.
import { assertEquals, assert, assertMatch } from 'jsr:@std/assert@1.0.13'
import { makeHandler, type Deps } from './handler.ts'
import { GOOD } from '../../../tests/fixtures/learn.js'

const OWNER = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-20T10:00:00Z')

type Row = Record<string, unknown>

/** A tiny supabase-js stand-in: jare_owner, and learning_topics held in memory. */
function fakeClient(opts: { userId?: string | null; pinned?: string; rows?: Row[]; tableMissing?: boolean } = {}) {
  const { userId = OWNER, pinned = OWNER, rows = [], tableMissing = false } = opts
  const writes: Row[] = []
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = []
    let upsert: Row | null = null
    const result = () => {
      if (table === 'jare_owner') return { data: { user_id: pinned }, error: null }
      if (tableMissing) return { data: null, error: { code: '42P01', message: 'relation "learning_topics" does not exist' } }
      if (upsert) {
        writes.push(upsert)
        return { data: { created_at: NOW.toISOString() }, error: null }
      }
      return { data: rows.find((r) => filters.every(([c, v]) => r[c] === v)) ?? null, error: null }
    }
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'order', 'limit']) chain[m] = () => chain
    chain.eq = (c: string, v: unknown) => (filters.push([c, v]), chain)
    chain.upsert = (row: Row) => ((upsert = row), chain)
    chain.maybeSingle = () => Promise.resolve(result())
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok)
    return chain
  }
  return {
    writes,
    client: {
      from,
      auth: { getUser: () => Promise.resolve(userId ? { data: { user: { id: userId } }, error: null } : { data: null, error: { message: 'no' } }) },
    },
  }
}

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const nvidiaGood = () => reply(200, { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(GOOD) } }] })
const claudeGood = () => reply(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(GOOD) }] })

/** Routes a request to a scripted answer by host; records every URL. */
function fakeFetch(routes: { nvidia?: Array<() => Response>; claude?: Array<() => Response>; youtube?: (u: URL) => unknown }) {
  const calls: string[] = []
  const fn = (input: string | URL | Request, _init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(url.toString())
    if (url.host === 'integrate.api.nvidia.com') return Promise.resolve((routes.nvidia?.shift() ?? (() => reply(503, { error: 'busy' })))())
    if (url.host === 'api.anthropic.com') return Promise.resolve((routes.claude?.shift() ?? (() => reply(401, { error: { message: 'invalid x-api-key' } })))())
    if (url.host === 'www.googleapis.com') return Promise.resolve(reply(200, routes.youtube ? routes.youtube(url) : { items: [] }))
    return Promise.reject(new Error(`unexpected host ${url.host}`))
  }
  return { fn: fn as typeof fetch, calls }
}

function setup(over: { env?: Record<string, string>; user?: ReturnType<typeof fakeClient>; fetch?: ReturnType<typeof fakeFetch> } = {}) {
  const env: Record<string, string> = { NVIDIA_API_KEY: 'nv', ANTHROPIC_API_KEY: 'an', ALLOWED_ORIGIN: 'https://app.test', ...over.env }
  const user = over.user ?? fakeClient()
  const f = over.fetch ?? fakeFetch({ claude: [claudeGood] })
  const deps: Deps = {
    env: (n) => env[n],
    userClient: () => user.client,
    adminClient: () => fakeClient().client,
    fetch: f.fn,
    now: () => NOW,
  }
  return { handler: makeHandler(deps), user, fetch: f }
}

const post = (body: unknown, auth = 'Bearer jwt') =>
  new Request('https://fn.test/learn', { method: 'POST', headers: auth ? { Authorization: auth, 'Content-Type': 'application/json' } : {}, body: JSON.stringify(body) })

Deno.test('GET is a health probe naming which keys are set', async () => {
  const { handler } = setup({ env: { YOUTUBE_API_KEY: '' } })
  const res = await handler(new Request('https://fn.test/learn'))
  assertEquals(await res.json(), { ok: true, service: 'learn', providers: { nvidia: true, anthropic: true, youtube: false } })
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://app.test')
})

Deno.test('refuses a request with no Authorization header, or not signed in', async () => {
  assertEquals((await setup().handler(post({ topic: 'kv cache' }, ''))).status, 401)
  assertEquals((await setup({ user: fakeClient({ userId: null }) }).handler(post({ topic: 'kv cache' }))).status, 401)
})

Deno.test('answers the pinned owner only, before any model call', async () => {
  const { handler, fetch } = setup({ user: fakeClient({ userId: '22222222-2222-4222-8222-222222222222' }) })
  assertEquals((await handler(post({ topic: 'kv cache' }))).status, 403)
  assertEquals(fetch.calls.length, 0)
})

Deno.test('checks the topic: 2 to 120 characters', async () => {
  const { handler, fetch } = setup()
  assertMatch((await (await handler(post({ topic: 'a' }))).json()).reason, /at least 2/)
  assertMatch((await (await handler(post({ topic: 'x'.repeat(121) }))).json()).reason, /120 characters/)
  assertMatch((await (await handler(post({}))).json()).reason, /at least 2/)
  assertEquals(fetch.calls.length, 0)
})

Deno.test('without a YouTube key: the explanation, and honest searches instead of videos', async () => {
  const { handler, user, fetch } = setup()
  const body = await (await handler(post({ topic: '  Attention in Transformers ' }))).json()
  assertEquals(body.ok, true)
  assertEquals(body.cached, false)
  assertEquals(body.topic, 'Attention in Transformers')
  assertEquals(body.key, 'attention in transformers')
  assertEquals(body.provider, 'claude')
  assertEquals(body.explanation.title, GOOD.title)
  assertEquals(body.videos.source, 'search')
  assertEquals(body.videos.items, [])
  assertEquals(body.videos.searches.length, 2)
  assert(body.videos.searches.every((s: { url: string }) => s.url.startsWith('https://www.youtube.com/results?search_query=')))
  assert(!fetch.calls.some((u) => u.includes('googleapis')))
  // Saved for the recent list and the cache, as the owner.
  assertEquals(user.writes.length, 1)
  assertEquals(user.writes[0].user_id, OWNER)
  assertEquals(user.writes[0].topic_key, 'attention in transformers')
  assertEquals(body.saved, true)
})

Deno.test('asks Claude Haiku first, falls back to NVIDIA when Claude fails, and says why when both fail', async () => {
  const first = setup({ fetch: fakeFetch({ claude: [claudeGood], nvidia: [nvidiaGood] }) })
  const firstBody = await (await first.handler(post({ topic: 'kv cache' }))).json()
  assertEquals([firstBody.provider, firstBody.model], ['claude', 'claude-haiku-5-5'])
  assert(!first.fetch.calls.some((u) => u.includes('nvidia')))

  const one = setup({ fetch: fakeFetch({ nvidia: [nvidiaGood] }) })
  assertEquals((await (await one.handler(post({ topic: 'kv cache' }))).json()).provider, 'nvidia')
  assert(one.fetch.calls[0].startsWith('https://api.anthropic.com/'))

  const both = setup({ fetch: fakeFetch({ nvidia: [() => reply(503, { error: 'busy' })] }) })
  const body = await (await both.handler(post({ topic: 'kv cache' }))).json()
  assertEquals(body.ok, false)
  assertMatch(body.reason, /Claude 401: invalid x-api-key/)
  assertMatch(body.reason, /NVIDIA 503/)
  assertEquals(both.user.writes.length, 0)
})

Deno.test('says plainly when no model key is set', async () => {
  const { handler, fetch } = setup({ env: { NVIDIA_API_KEY: '', ANTHROPIC_API_KEY: '' } })
  const body = await (await handler(post({ topic: 'kv cache' }))).json()
  assertEquals(body.ok, false)
  assertMatch(body.reason, /ANTHROPIC_API_KEY/)
  assertEquals(fetch.calls.length, 0)
})

Deno.test('a fresh cached row is answered without a model call; refresh asks again', async () => {
  const row = {
    id: 'r1',
    user_id: OWNER,
    topic: 'KV cache',
    topic_key: 'kv cache',
    explanation: GOOD,
    videos: { source: 'search', items: [], searches: [], note: null },
    explanation_source: 'claude',
    video_source: 'search',
    model: 'claude-haiku-5-5',
    created_at: '2026-12-10T00:00:00Z',
  }
  const cached = setup({ user: fakeClient({ rows: [row] }) })
  const body = await (await cached.handler(post({ topic: 'kv   CACHE' }))).json()
  assertEquals(body.ok, true)
  assertEquals(body.cached, true)
  assertEquals(body.provider, 'claude')
  assertEquals(cached.fetch.calls.length, 0)

  const stale = setup({ user: fakeClient({ rows: [{ ...row, created_at: '2026-10-01T00:00:00Z' }] }) })
  assertEquals((await (await stale.handler(post({ topic: 'kv cache' }))).json()).cached, false)

  const refresh = setup({ user: fakeClient({ rows: [row] }) })
  assertEquals((await (await refresh.handler(post({ topic: 'kv cache', refresh: true }))).json()).cached, false)
})

Deno.test('works before migration 059: no cache, nothing saved, still an answer', async () => {
  const { handler, user } = setup({ user: fakeClient({ tableMissing: true }) })
  const body = await (await handler(post({ topic: 'kv cache' }))).json()
  assertEquals(body.ok, true)
  assertEquals(body.saved, false)
  assertEquals(user.writes.length, 0)
})

Deno.test('with a YouTube key: real picks from the API, searched with the model query', async () => {
  const youtube = (u: URL) => {
    const path = u.pathname.split('/').pop()
    assertEquals(u.searchParams.get('key'), 'yt')
    if (path === 'search') {
      assertMatch(u.searchParams.get('q')!, /^attention mechanism transformers/)
      return u.searchParams.get('type') === 'playlist' ? { items: [{ id: { playlistId: 'PL1' } }] } : { items: [{ id: { videoId: 'v1' } }] }
    }
    if (path === 'playlists') return { items: [{ id: 'PL1', snippet: { title: 'Attention, step by step', channelTitle: 'Builder', publishedAt: '2025-01-01T00:00:00Z' }, contentDetails: { itemCount: 5 } }] }
    if (path === 'playlistItems') return { items: [{ contentDetails: { videoId: 'a1' } }] }
    if (path === 'videos') {
      return {
        items: [
          { id: 'a1', snippet: { title: 'Part 1', channelTitle: 'Builder' }, contentDetails: { duration: 'PT14M' }, statistics: { viewCount: '120000', likeCount: '6000' } },
          { id: 'v1', snippet: { title: 'Attention part 1 of 2', channelTitle: 'Teacher' }, contentDetails: { duration: 'PT22M' }, statistics: { viewCount: '40000', likeCount: '1600' } },
        ],
      }
    }
    return { items: [] }
  }
  const { handler, user } = setup({ env: { YOUTUBE_API_KEY: 'yt' }, fetch: fakeFetch({ claude: [claudeGood], youtube }) })
  const body = await (await handler(post({ topic: 'attention' }))).json()
  assertEquals(body.ok, true)
  assertEquals(body.videos.source, 'youtube')
  assertEquals(body.videos.items.map((i: { id: string }) => i.id), ['PL1', 'v1'])
  assertEquals(body.videos.items[0].typical, '14 min')
  // Two picks is fewer than four, so the searches come too.
  assertEquals(body.videos.searches.length, 2)
  assertEquals(user.writes[0].video_source, 'youtube')
})
