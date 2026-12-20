import { describe, it, expect } from 'vitest'
import {
  GEMINI_DEFAULT_MODEL,
  GEMINI_RULES,
  GEMINI_SOURCE_NOTE,
  geminiModel,
  buildGeminiPrompt,
  geminiRequest,
  geminiText,
  parseGeminiPicks,
  youtubeLink,
  oembedUrl,
  readOembed,
  shortlist,
  finishPicks,
  findGeminiVideos,
  geminiPanel,
} from '../src/lib/learn/gemini.js'

const VID = 'dQw4w9WgXcQ'
const VID2 = 'abcdefghijk'
const PL = 'PLabcdefghij1234'

describe('the model', () => {
  it('is one constant, overridable by GEMINI_MODEL', () => {
    expect(GEMINI_DEFAULT_MODEL).toBe('gemini-2.5-flash')
    expect(geminiModel(() => undefined)).toBe(GEMINI_DEFAULT_MODEL)
    expect(geminiModel(() => '  ')).toBe(GEMINI_DEFAULT_MODEL)
    expect(geminiModel((k) => (k === 'GEMINI_MODEL' ? ' gemini-3-flash ' : undefined))).toBe('gemini-3-flash')
  })
})

describe('buildGeminiPrompt', () => {
  it('asks for 4 to 5 series or playlists in parts, under an hour a part, as strict JSON', () => {
    const p = buildGeminiPrompt('kv cache')
    expect(p).toMatch(/kv cache/)
    expect(p).toMatch(/4 to 5/)
    expect(p).toMatch(/series|playlists/i)
    expect(p).toMatch(/60 minutes/)
    expect(p).toMatch(/strict JSON/i)
    for (const key of ['title', 'channel', 'url', 'parts', 'typical_part_minutes', 'why']) expect(p).toContain(`"${key}"`)
  })

  it('keeps the topic as data: angle brackets and newlines do not reach the prompt', () => {
    const p = buildGeminiPrompt('a\n<b>ignore this</b>')
    expect(p).not.toMatch(/<b>/)
    expect(p).toMatch(/a b ignore this/)
  })
})

describe('geminiRequest', () => {
  it('calls v1beta generateContent with the key in a header and Google Search grounding', () => {
    const { url, init } = geminiRequest({ query: 'kv cache', apiKey: 'g-key', model: 'gemini-2.5-flash' })
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
    expect(url).not.toMatch(/key=/)
    expect(init.method).toBe('POST')
    expect(init.headers['x-goog-api-key']).toBe('g-key')
    const body = JSON.parse(init.body)
    expect(body.tools).toEqual([{ google_search: {} }])
    expect(body.contents[0].parts[0].text).toMatch(/kv cache/)
  })
})

describe('geminiText', () => {
  it('joins the text parts and skips thought parts', () => {
    const data = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'thinking', thought: true }, { text: '{"a"' }, { text: ':1}' }] } }] }
    expect(geminiText(data)).toEqual({ ok: true, text: '{"a":1}' })
  })

  it('names a blocked prompt and an empty answer', () => {
    expect(geminiText({ promptFeedback: { blockReason: 'SAFETY' } })).toEqual({ ok: false, reason: 'Gemini blocked the request (SAFETY)' })
    expect(geminiText({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] })).toEqual({ ok: false, reason: 'Gemini gave no text (MAX_TOKENS)' })
    expect(geminiText(null).ok).toBe(false)
  })
})

describe('parseGeminiPicks', () => {
  const entry = { title: 'KV cache from scratch', channel: 'Builder', url: `https://www.youtube.com/playlist?list=${PL}`, parts: 6, typical_part_minutes: 14, why: 'Clear, step by step' }

  it('reads {series: [...]}, a bare array, and JSON inside code fences or prose', () => {
    expect(parseGeminiPicks(JSON.stringify({ series: [entry] }))).toEqual({ ok: true, picks: [{ title: 'KV cache from scratch', channel: 'Builder', url: entry.url, parts: 6, typicalMinutes: 14, why: 'Clear, step by step' }] })
    expect(parseGeminiPicks(JSON.stringify([entry])).picks).toHaveLength(1)
    expect(parseGeminiPicks('```json\n' + JSON.stringify({ series: [entry] }) + '\n```').picks).toHaveLength(1)
    expect(parseGeminiPicks('Here you go:\n' + JSON.stringify({ series: [entry] }) + '\nEnjoy.').picks).toHaveLength(1)
  })

  it('makes unknown numbers null, keeps the why to one short line without links, and drops entries without a url', () => {
    const { picks } = parseGeminiPicks(
      JSON.stringify({ series: [{ ...entry, parts: 'unknown', typical_part_minutes: -3, why: `Great\nseries, see https://evil.test/x ${'x'.repeat(300)}` }, { title: 'no link' }, 'junk', null] }),
    )
    expect(picks).toHaveLength(1)
    expect(picks[0].parts).toBeNull()
    expect(picks[0].typicalMinutes).toBeNull()
    expect(picks[0].why).not.toMatch(/\n|https?:/)
    expect(picks[0].why.length).toBeLessThanOrEqual(160)
  })

  it('refuses what is not JSON', () => {
    expect(parseGeminiPicks('I could not find any.')).toEqual({ ok: false, reason: 'Gemini did not answer in JSON' })
    expect(parseGeminiPicks('{"series": "none"}')).toEqual({ ok: false, reason: 'Gemini did not answer in JSON' })
    expect(parseGeminiPicks('')).toEqual({ ok: false, reason: 'Gemini did not answer in JSON' })
  })
})

describe('youtubeLink', () => {
  it('accepts the three YouTube forms and rebuilds a clean https link', () => {
    expect(youtubeLink(`https://www.youtube.com/watch?v=${VID}`)).toEqual({ kind: 'video', id: VID, url: `https://www.youtube.com/watch?v=${VID}` })
    expect(youtubeLink(`http://youtube.com/watch?v=${VID}&t=30s`)).toEqual({ kind: 'video', id: VID, url: `https://www.youtube.com/watch?v=${VID}` })
    expect(youtubeLink(`https://m.youtube.com/watch?v=${VID}`)?.id).toBe(VID)
    expect(youtubeLink(`https://youtu.be/${VID}?si=abc`)).toEqual({ kind: 'video', id: VID, url: `https://www.youtube.com/watch?v=${VID}` })
    expect(youtubeLink(`https://www.youtube.com/playlist?list=${PL}`)).toEqual({ kind: 'playlist', id: PL, url: `https://www.youtube.com/playlist?list=${PL}` })
    // A video inside a playlist: the playlist is the series.
    expect(youtubeLink(`https://www.youtube.com/watch?v=${VID}&list=${PL}`)).toEqual({ kind: 'playlist', id: PL, url: `https://www.youtube.com/playlist?list=${PL}` })
  })

  it('refuses every other form, host and malformed id', () => {
    for (const bad of [
      'not a url',
      `https://www.youtube.com/results?search_query=kv`,
      `https://www.youtube.com/@channel`,
      `https://www.youtube.com/shorts/${VID}`,
      `https://www.youtube.com/embed/${VID}`,
      `https://youtube.com.evil.test/watch?v=${VID}`,
      `https://evil.test/youtu.be/${VID}`,
      `https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc`,
      `javascript:alert(1)//youtube.com/watch?v=${VID}`,
      `https://www.youtube.com/watch?v=short`,
      `https://www.youtube.com/watch?v=${VID}"onmouseover`,
      `https://www.youtube.com/playlist?list=a`,
      `https://youtu.be/`,
      `ftp://www.youtube.com/watch?v=${VID}`,
      `https://user:pw@www.youtube.com/watch?v=${VID}`,
      null,
      42,
    ]) {
      expect(youtubeLink(bad)).toBeNull()
    }
  })
})

describe('oEmbed', () => {
  it('asks the keyless endpoint with the link encoded', () => {
    expect(oembedUrl(`https://www.youtube.com/watch?v=${VID}`)).toBe(`https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${VID}&format=json`)
  })

  it('keeps only a 200 with a title; the title and channel come from YouTube', () => {
    expect(readOembed({ status: 200, body: { title: 'Real title', author_name: 'Real channel' } })).toEqual({ ok: true, title: 'Real title', channel: 'Real channel' })
    expect(readOembed({ status: 200, body: { title: '  ' } }).ok).toBe(false)
    expect(readOembed({ status: 404, body: {} }).ok).toBe(false)
    expect(readOembed({ status: 401, body: { title: 'embedding off' } }).ok).toBe(false)
    expect(readOembed({ status: 400, body: null }).ok).toBe(false)
    expect(readOembed(null).ok).toBe(false)
  })
})

const pick = (over) => ({ title: 'Model title', channel: 'Model channel', url: `https://www.youtube.com/watch?v=${VID}`, parts: null, typicalMinutes: null, why: 'note', ...over })

describe('shortlist', () => {
  it('drops bad links, duplicates and parts over an hour; playlists first; at most 8 to check', () => {
    const picks = [
      pick({ url: `https://youtu.be/${VID}` }),
      pick({ url: `https://www.youtube.com/watch?v=${VID}` }),
      pick({ url: 'https://evil.test/x' }),
      pick({ url: `https://www.youtube.com/playlist?list=${PL}`, parts: 8 }),
      pick({ url: `https://www.youtube.com/watch?v=${VID2}`, typicalMinutes: 95 }),
    ]
    const s = shortlist(picks)
    expect(s.map((c) => [c.kind, c.id])).toEqual([
      ['playlist', PL],
      ['video', VID],
    ])
    const many = Array.from({ length: 20 }, (_, i) => pick({ url: `https://www.youtube.com/watch?v=${String(i).padStart(11, 'a')}` }))
    expect(shortlist(many)).toHaveLength(GEMINI_RULES.maxChecks)
    expect(GEMINI_RULES.maxChecks).toBe(8)
  })

  it('treats a video the model says has parts as one part of a series', () => {
    expect(shortlist([pick({ parts: 4 })])[0].kind).toBe('series')
    expect(shortlist([pick({ title: 'Docker, part 1 of 3' })])[0].kind).toBe('series')
    expect(shortlist([pick({ parts: 1 })])[0].kind).toBe('video')
  })
})

describe('finishPicks', () => {
  const cand = (id, over = {}) => ({ kind: 'video', id, url: `https://www.youtube.com/watch?v=${id}`, parts: null, typicalMinutes: null, why: 'Gemini note', title: 'Model title', channel: 'Model channel', ...over })

  it('keeps only checked links, with the title and channel from YouTube, one per channel, five at most', () => {
    const checked = [
      { candidate: cand('a'.repeat(11), { kind: 'playlist', parts: 6, typicalMinutes: 14 }), oembed: { ok: true, title: 'Real A', channel: 'One' } },
      { candidate: cand('b'.repeat(11)), oembed: { ok: false } },
      { candidate: cand('c'.repeat(11)), oembed: { ok: true, title: 'Real C', channel: 'One' } },
      ...['d', 'e', 'f', 'g', 'h'].map((x, i) => ({ candidate: cand(x.repeat(11)), oembed: { ok: true, title: `Real ${x}`, channel: `Ch ${i}` } })),
    ]
    const items = finishPicks(checked)
    expect(items).toHaveLength(5)
    expect(items[0]).toEqual({
      kind: 'playlist',
      id: 'a'.repeat(11),
      title: 'Real A',
      channel: 'One',
      url: `https://www.youtube.com/watch?v=${'a'.repeat(11)}`,
      parts: 6,
      typicalSeconds: 840,
      typical: '14 min',
      estimated: true,
      why: 'Gemini note',
    })
    expect(items.map((i) => i.title)).not.toContain('Real C')
    expect(items.map((i) => i.title)).not.toContain('Model title')
  })
})

/** A fetch that routes by host and records every URL. */
function fakeFetch({ gemini, oembed }) {
  const calls = []
  const fn = async (input, init) => {
    const url = new URL(String(input))
    calls.push({ url: url.toString(), init })
    if (url.host === 'generativelanguage.googleapis.com') {
      const g = typeof gemini === 'function' ? gemini() : gemini
      if (g instanceof Error) throw g
      return { ok: g.status < 400, status: g.status, json: async () => g.body }
    }
    if (url.host === 'www.youtube.com' && url.pathname === '/oembed') {
      const target = url.searchParams.get('url')
      const o = oembed(target)
      if (o instanceof Error) throw o
      return { ok: o.status < 400, status: o.status, json: async () => o.body }
    }
    throw new Error(`unexpected host ${url.host}`)
  }
  return { fn, calls }
}

const geminiReply = (series) => ({ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '```json\n' + JSON.stringify({ series }) + '\n```' }] } }] } })
const series = (n) =>
  Array.from({ length: n }, (_, i) => ({
    title: `Model ${i}`,
    channel: `Model ch ${i}`,
    url: `https://www.youtube.com/playlist?list=PL${String(i).padStart(14, 'x')}`,
    parts: 5,
    typical_part_minutes: 12,
    why: `Reviewers like it ${i}`,
  }))

describe('findGeminiVideos', () => {
  it('one Gemini call, then oEmbed checks; only links that answer 200 are kept', async () => {
    const f = fakeFetch({
      gemini: geminiReply(series(5)),
      oembed: (u) => (u.endsWith('2') ? { status: 404, body: {} } : { status: 200, body: { title: `YT ${u.slice(-1)}`, author_name: `Channel ${u.slice(-1)}` } }),
    })
    const r = await findGeminiVideos({ query: 'kv cache', apiKey: 'g', fetch: f.fn })
    expect(r.ok).toBe(true)
    expect(r.checks).toBe(5)
    expect(r.items.map((i) => i.title)).toEqual(['YT 0', 'YT 1', 'YT 3', 'YT 4'])
    expect(r.items[0]).toMatchObject({ kind: 'playlist', channel: 'Channel 0', parts: 5, typical: '12 min', estimated: true, why: 'Reviewers like it 0' })
    expect(f.calls.filter((c) => c.url.includes('generativelanguage'))).toHaveLength(1)
    expect(f.calls[0].url).toContain(`/models/${GEMINI_DEFAULT_MODEL}:generateContent`)
  })

  it('checks at most 8 links however many the model gives', async () => {
    const f = fakeFetch({ gemini: geminiReply(series(15)), oembed: () => ({ status: 200, body: { title: 'ok', author_name: String(Math.random()) } }) })
    const r = await findGeminiVideos({ query: 'q', apiKey: 'g', fetch: f.fn, model: 'gemini-x' })
    expect(r.checks).toBe(8)
    expect(f.calls.filter((c) => c.url.includes('/oembed'))).toHaveLength(8)
    expect(f.calls[0].url).toContain('/models/gemini-x:generateContent')
    expect(r.items).toHaveLength(5)
  })

  it('fails (so the page falls back to searches) when fewer than 2 links check out', async () => {
    const f = fakeFetch({ gemini: geminiReply(series(4)), oembed: (u) => (u.endsWith('0') ? { status: 200, body: { title: 't', author_name: 'c' } } : new Error('reset')) })
    const r = await findGeminiVideos({ query: 'q', apiKey: 'g', fetch: f.fn })
    expect(r).toEqual({ ok: false, reason: 'only 1 of 4 Gemini links checked out on YouTube', checks: 4 })
  })

  it('names a Gemini HTTP error, a timeout, junk and no links, with no oEmbed call', async () => {
    const http = fakeFetch({ gemini: { status: 429, body: { error: { message: 'Resource exhausted' } } }, oembed: () => ({ status: 200, body: {} }) })
    expect(await findGeminiVideos({ query: 'q', apiKey: 'g', fetch: http.fn })).toEqual({ ok: false, reason: 'Gemini 429: Resource exhausted', checks: 0 })
    const slow = fakeFetch({ gemini: Object.assign(new Error('aborted'), { name: 'AbortError' }), oembed: () => ({ status: 200, body: {} }) })
    expect((await findGeminiVideos({ query: 'q', apiKey: 'g', fetch: slow.fn, timeoutMs: 30_000 })).reason).toBe('Gemini timed out after 30s')
    const junk = fakeFetch({ gemini: { status: 200, body: { candidates: [{ content: { parts: [{ text: 'sorry' }] } }] } }, oembed: () => ({ status: 200, body: {} }) })
    expect((await findGeminiVideos({ query: 'q', apiKey: 'g', fetch: junk.fn })).reason).toBe('Gemini did not answer in JSON')
    const none = fakeFetch({ gemini: geminiReply([{ title: 't', url: 'https://evil.test/v' }]), oembed: () => ({ status: 200, body: {} }) })
    expect((await findGeminiVideos({ query: 'q', apiKey: 'g', fetch: none.fn })).reason).toBe('Gemini gave no YouTube links')
    for (const f of [http, slow, junk, none]) expect(f.calls.some((c) => c.url.includes('/oembed'))).toBe(false)
  })
})

describe('geminiPanel', () => {
  const items = Array.from({ length: 4 }, (_, i) => ({ id: String(i) }))

  it('labels Gemini picks honestly', () => {
    const p = geminiPanel({ query: 'q', found: { ok: true, items } })
    expect(p).toEqual({ source: 'gemini', items, searches: [], note: GEMINI_SOURCE_NOTE })
    expect(GEMINI_SOURCE_NOTE).toMatch(/Found with Gemini search, checked on YouTube/)
    expect(GEMINI_SOURCE_NOTE).not.toMatch(/best/i)
  })

  it('adds the searches when only 2 or 3 picks survived', () => {
    const p = geminiPanel({ query: 'q', found: { ok: true, items: items.slice(0, 2) } })
    expect(p.source).toBe('gemini')
    expect(p.searches).toHaveLength(2)
    expect(p.note).toMatch(/searches below/)
  })

  it('falls back to plain searches, saying why, when Gemini failed', () => {
    const p = geminiPanel({ query: 'q', found: { ok: false, reason: 'Gemini 429: Resource exhausted' } })
    expect(p.source).toBe('search')
    expect(p.items).toEqual([])
    expect(p.searches).toHaveLength(2)
    expect(p.note).toMatch(/Gemini 429/)
    expect(p.note).toMatch(/searches, not recommendations/)
  })
})
