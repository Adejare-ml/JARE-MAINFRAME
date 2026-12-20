/**
 * Learn: video series found by Gemini with Google Search, then checked on
 * YouTube. Used only when there is no YOUTUBE_API_KEY but there is a
 * GEMINI_API_KEY (the owner's choice: Claude writes the explanation, Gemini
 * finds the videos).
 *
 * A model can invent a link, so no Gemini link reaches the page unchecked:
 *   1. one Gemini call (v1beta generateContent, the google_search tool)
 *      asking for 4 to 5 series or playlists in parts, as strict JSON;
 *   2. each link must be one of three YouTube forms (watch?v=, playlist?list=,
 *      youtu.be/), rebuilt from its id, so nothing else the model wrote is
 *      ever a link;
 *   3. each survivor is asked of YouTube's keyless oEmbed endpoint; only a
 *      200 with a title is kept, and the title and channel shown are
 *      YouTube's, not the model's;
 *   4. fewer than 2 checked links and the page falls back to plain searches.
 * At most 8 oEmbed checks per topic, run together.
 *
 * What is NOT checked: lengths, part counts and reviews. Those are the
 * model's notes (`estimated: true`), and the panel says so; nothing here
 * claims "best reviewed".
 *
 * fetch is passed in, so every branch is tested without a network. Pure
 * otherwise; loads under plain Node.
 */

import { formatDuration } from './duration.js'
import { searchLinks, seriesPart } from './videos.js'

/** Change the model here, or with the GEMINI_MODEL function secret. */
export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash'

export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta'
const OEMBED = 'https://www.youtube.com/oembed'

export const GEMINI_RULES = Object.freeze({
  maxChecks: 8,
  minKept: 2,
  enough: 4,
  pick: 5,
  perChannel: 1,
  maxPartMinutes: 60,
  whyChars: 160,
})

export const GEMINI_TIMEOUTS = Object.freeze({ gemini: 30_000, oembed: 5_000 })

export const GEMINI_SOURCE_NOTE = "Found with Gemini search, checked on YouTube. Part counts, lengths and the reasons are Gemini's notes, not measured."

const present = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '')

/** The model id: GEMINI_MODEL when set, else the default. */
export function geminiModel(env) {
  return present(env('GEMINI_MODEL')) || GEMINI_DEFAULT_MODEL
}

/** The topic as plain data: no newlines or angle brackets, so it cannot pose as an instruction block. */
const asData = (s) =>
  String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)

export function buildGeminiPrompt(query) {
  return [
    `Use Google Search to find 4 to 5 well-reviewed YouTube video SERIES or playlists, in parts, that teach this topic: ${asData(query)}`,
    '',
    'Rules:',
    '- Prefer playlists, or videos that are one part of a series, from channels known for teaching.',
    '- No single video over 60 minutes. Skip one long lecture or a 10-hour course in one video.',
    '- Only links you found in search results: https://www.youtube.com/playlist?list=..., https://www.youtube.com/watch?v=... or https://youtu.be/... Never guess a link.',
    '- One pick per channel.',
    '',
    'Answer with strict JSON only, no prose and no code fences, in exactly this shape:',
    '{"series": [{"title": "...", "channel": "...", "url": "...", "parts": 6, "typical_part_minutes": 15, "why": "one short line on why it is well reviewed"}]}',
    'Use null for "parts" or "typical_part_minutes" when you do not know.',
  ].join('\n')
}

/** The request for one grounded generateContent call. The key goes in a header, never the URL. */
export function geminiRequest({ query, apiKey, model = GEMINI_DEFAULT_MODEL }) {
  return {
    url: `${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: buildGeminiPrompt(query) }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.2 },
      }),
    },
  }
}

/** The answer's text, without thought parts, or why there is none. */
export function geminiText(data) {
  const blocked = data?.promptFeedback?.blockReason
  if (blocked) return { ok: false, reason: `Gemini blocked the request (${blocked})` }
  const cand = data?.candidates?.[0]
  const text = (cand?.content?.parts || [])
    .filter((p) => p && !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
  if (!text.trim()) return { ok: false, reason: `Gemini gave no text (${cand?.finishReason || 'no answer'})` }
  return { ok: true, text }
}

function jsonIn(text) {
  const s = String(text ?? '')
    .replace(/```(?:json)?/gi, '')
    .trim()
  if (!s) return null
  try {
    return JSON.parse(s)
  } catch {
    // Prose around the JSON: take the outermost object or array.
  }
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    const a = s.indexOf(open)
    const b = s.lastIndexOf(close)
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1))
      } catch {
        // try the next shape
      }
    }
  }
  return null
}

const count = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : null)
const line = (v, max) =>
  typeof v === 'string'
    ? v
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : ''

/**
 * The model's picks, as plain data. Entries without a url string are
 * dropped; the url is still unchecked here.
 */
export function parseGeminiPicks(text, { rules = GEMINI_RULES } = {}) {
  const data = jsonIn(text)
  const list = Array.isArray(data) ? data : data?.series ?? data?.playlists ?? data?.videos ?? data?.items
  if (!Array.isArray(list)) return { ok: false, reason: 'Gemini did not answer in JSON' }
  const picks = list
    .filter((e) => e && typeof e === 'object' && typeof e.url === 'string' && e.url.trim())
    .map((e) => ({
      title: line(e.title, 200),
      channel: line(e.channel, 120),
      url: e.url.trim(),
      parts: count(e.parts),
      typicalMinutes: count(e.typical_part_minutes ?? e.typical_minutes ?? e.part_minutes),
      why: line(e.why, rules.whyChars),
    }))
  return { ok: true, picks }
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const LIST_ID = /^[A-Za-z0-9_-]{10,64}$/
const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com'])

const playlist = (id) => ({ kind: 'playlist', id, url: `https://www.youtube.com/playlist?list=${id}` })
const video = (id) => ({ kind: 'video', id, url: `https://www.youtube.com/watch?v=${id}` })

/**
 * {kind, id, url} for youtube.com/watch?v=, youtube.com/playlist?list= and
 * youtu.be/ links, rebuilt from the id; null for anything else.
 */
export function youtubeLink(raw) {
  if (typeof raw !== 'string') return null
  let u
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password || u.port) return null
  const host = u.hostname.toLowerCase()
  if (host === 'youtu.be') {
    const id = u.pathname.slice(1)
    return VIDEO_ID.test(id) ? video(id) : null
  }
  if (!YT_HOSTS.has(host)) return null
  const list = u.searchParams.get('list')
  if (u.pathname === '/playlist') return list && LIST_ID.test(list) ? playlist(list) : null
  if (u.pathname === '/watch') {
    if (list && LIST_ID.test(list)) return playlist(list)
    const id = u.searchParams.get('v')
    return id && VIDEO_ID.test(id) ? video(id) : null
  }
  return null
}

export function oembedUrl(url) {
  return `${OEMBED}?url=${encodeURIComponent(url)}&format=json`
}

/** A 200 with a title, or not found. Title and channel come from here, not the model. */
export function readOembed(reply) {
  if (!reply || reply.status !== 200) return { ok: false }
  const title = line(reply.body?.title, 200)
  if (!title) return { ok: false }
  return { ok: true, title, channel: line(reply.body?.author_name, 120) }
}

const TIER = { playlist: 0, series: 1, video: 2 }

/**
 * The links worth checking: valid YouTube forms, no duplicates, no part
 * over an hour (by the model's own note), playlists first, then the model's
 * order; at most rules.maxChecks.
 */
export function shortlist(picks, { rules = GEMINI_RULES } = {}) {
  const seen = new Set()
  const out = []
  ;(picks || []).forEach((p, order) => {
    const link = youtubeLink(p?.url)
    if (!link || seen.has(link.url)) return
    if (p.typicalMinutes != null && p.typicalMinutes > rules.maxPartMinutes) return
    seen.add(link.url)
    const kind = link.kind === 'playlist' ? 'playlist' : (p.parts ?? 0) > 1 || seriesPart(p.title) ? 'series' : 'video'
    out.push({ ...p, kind, id: link.id, url: link.url, order })
  })
  out.sort((a, b) => TIER[a.kind] - TIER[b.kind] || a.order - b.order)
  return out.slice(0, rules.maxChecks).map(({ order: _order, ...c }) => c)
}

/** Checked candidates in, the items the panel shows out. */
export function finishPicks(checked, { rules = GEMINI_RULES } = {}) {
  const perChannel = new Map()
  const out = []
  for (const { candidate: c, oembed } of checked || []) {
    if (!oembed?.ok) continue
    const channel = oembed.channel || 'YouTube'
    const n = perChannel.get(channel) || 0
    if (n >= rules.perChannel) continue
    perChannel.set(channel, n + 1)
    const typicalSeconds = c.typicalMinutes != null ? c.typicalMinutes * 60 : null
    out.push({
      kind: c.kind,
      id: c.id,
      title: oembed.title,
      channel,
      url: c.url,
      parts: c.parts,
      typicalSeconds,
      typical: formatDuration(typicalSeconds),
      estimated: true,
      why: c.why || null,
    })
    if (out.length >= rules.pick) break
  }
  return out
}

async function timed(fetchFn, timeoutMs, url, init = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetchFn(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One Gemini call, at most 8 oEmbed checks. Answers {ok: true, items, checks}
 * or {ok: false, reason, checks}; never throws.
 *
 * @param {object} args
 * @param {string} args.query
 * @param {string} args.apiKey
 * @param {string} [args.model]
 * @param {(url: string, init?: object) => Promise<any>} args.fetch
 * @param {number} [args.timeoutMs]
 * @param {number} [args.oembedTimeoutMs]
 * @param {typeof GEMINI_RULES} [args.rules]
 */
export async function findGeminiVideos({ query, apiKey, model = GEMINI_DEFAULT_MODEL, fetch: fetchFn, timeoutMs = GEMINI_TIMEOUTS.gemini, oembedTimeoutMs = GEMINI_TIMEOUTS.oembed, rules = GEMINI_RULES }) {
  let data
  try {
    const { url, init } = geminiRequest({ query, apiKey, model })
    const res = await timed(fetchFn, timeoutMs, url, init)
    data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, reason: `Gemini ${res.status}: ${line(data?.error?.message, 160) || 'no detail'}`, checks: 0 }
  } catch (err) {
    const reason = err?.name === 'AbortError' ? `Gemini timed out after ${Math.round(timeoutMs / 1000)}s` : `Gemini: ${line(String(err?.message || err), 160)}`
    return { ok: false, reason, checks: 0 }
  }
  const text = geminiText(data)
  if (!text.ok) return { ok: false, reason: text.reason, checks: 0 }
  const parsed = parseGeminiPicks(text.text, { rules })
  if (!parsed.ok) return { ok: false, reason: parsed.reason, checks: 0 }
  const candidates = shortlist(parsed.picks, { rules })
  if (!candidates.length) return { ok: false, reason: 'Gemini gave no YouTube links', checks: 0 }

  const checked = await Promise.all(
    candidates.map(async (candidate) => {
      try {
        const res = await timed(fetchFn, oembedTimeoutMs, oembedUrl(candidate.url), { headers: { Accept: 'application/json' } })
        const body = res.status === 200 ? await res.json().catch(() => null) : null
        return { candidate, oembed: readOembed({ status: res.status, body }) }
      } catch {
        return { candidate, oembed: { ok: false } }
      }
    }),
  )
  const items = finishPicks(checked, { rules })
  const passed = checked.filter((c) => c.oembed.ok).length
  if (items.length < rules.minKept) {
    return { ok: false, reason: `only ${passed} of ${candidates.length} Gemini links checked out on YouTube`, checks: candidates.length }
  }
  return { ok: true, items, checks: candidates.length }
}

/** The videos panel for the Gemini path. */
export function geminiPanel({ query, found, rules = GEMINI_RULES }) {
  const searches = searchLinks(query)
  if (!found?.ok) {
    return { source: 'search', items: [], searches, note: `Gemini search found nothing that checked out (${found?.reason || 'no answer'}). These are searches, not recommendations.` }
  }
  if (found.items.length >= rules.enough) return { source: 'gemini', items: found.items, searches: [], note: GEMINI_SOURCE_NOTE }
  return { source: 'gemini', items: found.items, searches, note: `${GEMINI_SOURCE_NOTE} The searches below find more.` }
}
