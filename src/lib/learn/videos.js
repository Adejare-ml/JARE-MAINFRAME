/**
 * Learn: real videos from the YouTube Data API v3, chosen by rule.
 *
 * With a YOUTUBE_API_KEY the learn function searches YouTube itself and
 * keeps what passes these rules; a model never supplies a video or a link
 * here. Without that key but with a GEMINI_API_KEY, gemini.js asks Gemini
 * and keeps only links YouTube confirms. With neither, the page gets plain
 * YouTube searches (searchLinks), labelled as searches.
 *
 * The rules, from the owner: segments, not one video of 10 or 16 hours.
 *   - Playlists first, then videos that say they are part of a series
 *     ("Part 1 of 3"), then short one-off videos.
 *   - A single video over 60 minutes is skipped; so is a playlist whose
 *     sampled parts average over 60 minutes, or with fewer than 2 or more
 *     than 100 parts. Videos under 3 minutes (shorts) are skipped too.
 *   - Below 5,000 views there is no review signal worth the name.
 *   - Within a tier: like-to-view ratio (in 0.2-point bands, so noise does
 *     not decide), then the newer upload. One pick per channel, five picks.
 *
 * Quota: search.list costs 100 units of the default 10,000 a day; every
 * other call here costs 1. Three searches and at most nine detail calls
 * keep a lookup near 310 units, and learning_topics caches the answer for
 * 30 days (src/lib/learn/cache.js).
 *
 * fetchJson is passed in (the edge function wraps fetch with a timeout), so
 * every branch is tested without a network. Pure otherwise.
 */

import { parseIsoDuration, formatDuration } from './duration.js'

export const VIDEO_RULES = Object.freeze({
  maxSeconds: 3600,
  minSeconds: 180,
  minViews: 5000,
  minParts: 2,
  maxParts: 100,
  pick: 5,
  enough: 4,
  perChannel: 1,
  searchResults: 10,
  maxPlaylists: 6,
  sampleItems: 8,
  maxUnits: 310,
})

/** search.list's quota cost; every other call used here costs 1. */
export const SEARCH_COST = 100

const API = 'https://www.googleapis.com/youtube/v3'
const TIER = { playlist: 0, series: 1, video: 2 }

export function searchQueries(query) {
  return [
    { type: 'playlist', q: `${query} tutorial` },
    { type: 'video', q: `${query} part 1` },
    { type: 'video', q: `${query} tutorial series` },
  ]
}

const ytSearch = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`

/** Plain YouTube searches, for when there is no key or YouTube fails. */
export function searchLinks(query) {
  return [
    { label: `Search YouTube for "${query} part 1"`, url: ytSearch(`${query} part 1`) },
    // sp=EgIQAw%3D%3D is YouTube's own "Type: Playlist" filter, encoded once more for the URL.
    { label: `Search YouTube playlists for "${query}"`, url: `${ytSearch(query)}&sp=EgIQAw%253D%253D` },
  ]
}

const PART_PATTERNS = [
  /\b(?:part|pt)\.?\s*(\d{1,3})(?:\s*(?:of|\/)\s*(\d{1,3}))?/i,
  /\b(?:lesson|episode|ep|lecture|chapter|module)\.?\s*(\d{1,3})(?:\s*(?:of|\/)\s*(\d{1,3}))?\b/i,
  /[[(](\d{1,3})\s*\/\s*(\d{1,3})[\])]/,
]

/** {part, of} when the title says it is one part of a series, else null. */
export function seriesPart(title) {
  if (typeof title !== 'string') return null
  for (const re of PART_PATTERNS) {
    const m = re.exec(title)
    if (m) {
      const part = Number(m[1])
      const of = m[2] ? Number(m[2]) : null
      if (part >= 1 && (of === null || of >= part)) return { part, of }
    }
  }
  return null
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#039;': "'", '&apos;': "'" }

/** The API HTML-escapes snippet text; the page shows it as text. */
export function decodeEntities(s) {
  if (typeof s !== 'string') return ''
  return s.replace(/&(?:amp|lt|gt|quot|apos|#0?39);/g, (e) => ENTITIES[e] ?? e)
}

export function compactCount(n) {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`
  return String(Math.round(n))
}

const likeRatio = (c) => (Number.isFinite(c.likes) && c.likes !== null && c.views > 0 ? c.likes / c.views : -1)

/** One short line: the review signal the pick was ranked on. */
export function whyLine(c) {
  const r = likeRatio(c)
  const views = compactCount(c.views)
  return r < 0 ? `${views} views; likes hidden` : `${(r * 100).toFixed(1)}% like rate on ${views} views`
}

/**
 * Filter and order candidates by the rules above.
 *
 * @param {Array<object>} candidates - {kind, id, title, channel, url, parts, typicalSeconds, views, likes, publishedAt}
 */
export function rankCandidates(candidates, { rules = VIDEO_RULES } = {}) {
  const kept = candidates.filter((c) => {
    if (!c || !(c.kind in TIER)) return false
    if (!(c.views >= rules.minViews)) return false
    if (c.typicalSeconds != null && c.typicalSeconds > rules.maxSeconds) return false
    if (c.kind === 'playlist') return c.parts >= rules.minParts && c.parts <= rules.maxParts && c.typicalSeconds != null
    return c.typicalSeconds != null && c.typicalSeconds >= rules.minSeconds
  })
  const band = (c) => {
    const r = likeRatio(c)
    return r < 0 ? -1 : Math.round(r * 500)
  }
  const time = (c) => new Date(c.publishedAt || 0).getTime() || 0
  kept.sort((a, b) => TIER[a.kind] - TIER[b.kind] || band(b) - band(a) || time(b) - time(a))
  const perChannel = new Map()
  const out = []
  for (const c of kept) {
    const n = perChannel.get(c.channel) || 0
    if (n >= rules.perChannel) continue
    perChannel.set(c.channel, n + 1)
    out.push(c)
    if (out.length >= rules.pick) break
  }
  return out
}

const url = (path, params) => `${API}/${path}?${new URLSearchParams(params).toString()}`
const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v))

/**
 * Search, read the details, rank. Answers {ok: true, items, units} or
 * {ok: false, reason, units}; never throws.
 */
export async function findVideos({ query, apiKey, fetchJson, rules = VIDEO_RULES }) {
  let units = 0
  const call = async (path, params, cost = 1) => {
    units += cost
    return fetchJson(url(path, { ...params, key: apiKey }))
  }

  const plan = searchQueries(query)
  const searches = await Promise.allSettled(
    plan.map((s) =>
      call('search', { part: 'snippet', type: s.type, q: s.q, maxResults: String(rules.searchResults), relevanceLanguage: 'en', safeSearch: 'moderate' }, SEARCH_COST),
    ),
  )
  if (searches.every((s) => s.status === 'rejected')) {
    return { ok: false, reason: String(searches[0].reason?.message || searches[0].reason).slice(0, 200), units }
  }
  const playlistIds = []
  const videoIds = []
  searches.forEach((s, i) => {
    if (s.status !== 'fulfilled') return
    for (const item of s.value?.items || []) {
      const id = plan[i].type === 'playlist' ? item?.id?.playlistId : item?.id?.videoId
      const into = plan[i].type === 'playlist' ? playlistIds : videoIds
      if (typeof id === 'string' && !into.includes(id)) into.push(id)
    }
  })

  // Playlists: how many parts, then a sample of the parts for length and reviews.
  let playlists = []
  if (playlistIds.length) {
    try {
      const page = await call('playlists', { part: 'snippet,contentDetails', id: playlistIds.join(','), maxResults: '50' })
      playlists = (page?.items || []).filter((p) => {
        const n = num(p?.contentDetails?.itemCount)
        return n >= rules.minParts && n <= rules.maxParts
      })
    } catch {
      playlists = []
    }
  }
  playlists = playlists.slice(0, rules.maxPlaylists)
  const samples = new Map()
  await Promise.all(
    playlists.map(async (p) => {
      try {
        const page = await call('playlistItems', { part: 'contentDetails', playlistId: p.id, maxResults: String(rules.sampleItems) })
        samples.set(p.id, (page?.items || []).map((i) => i?.contentDetails?.videoId).filter((v) => typeof v === 'string'))
      } catch {
        samples.set(p.id, [])
      }
    }),
  )

  const inPlaylists = new Set([...samples.values()].flat())
  const wanted = [...new Set([...videoIds, ...inPlaylists])]
  const videos = new Map()
  for (let i = 0; i < wanted.length; i += 50) {
    try {
      const page = await call('videos', { part: 'snippet,contentDetails,statistics', id: wanted.slice(i, i + 50).join(','), maxResults: '50' })
      for (const v of page?.items || []) if (v?.id) videos.set(v.id, v)
    } catch {
      // Carry on with what came back.
    }
  }

  const candidates = []
  for (const p of playlists) {
    const parts = (samples.get(p.id) || []).map((id) => videos.get(id)).filter(Boolean)
    const secs = parts.map((v) => parseIsoDuration(v.contentDetails?.duration)).filter((s) => s !== null)
    const likes = parts.map((v) => num(v.statistics?.likeCount))
    candidates.push({
      kind: 'playlist',
      id: p.id,
      title: decodeEntities(p.snippet?.title),
      channel: decodeEntities(p.snippet?.channelTitle),
      url: `https://www.youtube.com/playlist?list=${encodeURIComponent(p.id)}`,
      parts: num(p.contentDetails?.itemCount),
      typicalSeconds: secs.length ? Math.round(secs.reduce((a, b) => a + b, 0) / secs.length) : null,
      views: parts.reduce((n, v) => n + (num(v.statistics?.viewCount) || 0), 0),
      likes: likes.some((l) => l === null) || !likes.length ? null : likes.reduce((a, b) => a + b, 0),
      publishedAt: p.snippet?.publishedAt || null,
    })
  }
  for (const id of videoIds) {
    const v = videos.get(id)
    if (!v || inPlaylists.has(id)) continue
    const title = decodeEntities(v.snippet?.title)
    const series = seriesPart(title)
    candidates.push({
      kind: series ? 'series' : 'video',
      id,
      title,
      channel: decodeEntities(v.snippet?.channelTitle),
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
      parts: series?.of ?? null,
      typicalSeconds: parseIsoDuration(v.contentDetails?.duration),
      views: num(v.statistics?.viewCount) || 0,
      likes: num(v.statistics?.likeCount),
      publishedAt: v.snippet?.publishedAt || null,
    })
  }

  const items = rankCandidates(candidates, { rules }).map((c) => ({
    kind: c.kind,
    id: c.id,
    title: c.title,
    channel: c.channel,
    url: c.url,
    parts: c.parts,
    typicalSeconds: c.typicalSeconds,
    typical: formatDuration(c.typicalSeconds),
    views: c.views,
    likes: c.likes,
    publishedAt: c.publishedAt,
    why: whyLine(c),
  }))
  return { ok: true, items, units }
}

/**
 * What the page's videos panel shows on the YouTube Data API path, and
 * with no key at all (the Gemini path is gemini.js geminiPanel).
 *
 * @param {{query: string, found: null | {ok: boolean, items?: Array, reason?: string}}} args
 *   found is null when neither a YouTube nor a Gemini key is set.
 */
export function videoPanel({ query, found, rules = VIDEO_RULES }) {
  const searches = searchLinks(query)
  if (!found) {
    return { source: 'search', items: [], searches, note: 'No YouTube or Gemini key is set, so these are searches, not recommendations.' }
  }
  if (!found.ok) {
    return { source: 'search', items: [], searches, note: `YouTube did not answer (${found.reason}). These are searches, not recommendations.` }
  }
  if (found.items.length >= rules.enough) return { source: 'youtube', items: found.items, searches: [], note: null }
  const n = found.items.length
  return {
    source: 'youtube',
    items: found.items,
    searches,
    note: n ? `Only ${n} series passed the checks. The searches below find more.` : 'Nothing passed the checks (series, under an hour a part, well reviewed). The searches below find more.',
  }
}

/** One row's length line. Gemini's figures are its own notes, so they say so. */
export function partsLine(v) {
  let text
  if (v.kind === 'playlist') text = v.parts ? `${v.parts} parts${v.typical ? `, about ${v.typical} each` : ''}` : 'Playlist'
  else if (v.kind === 'series') text = `${v.parts ? `Part 1 of ${v.parts}` : 'Part of a series'}${v.typical ? `, ${v.typical}` : ''}`
  else text = `One video${v.typical ? `, ${v.typical}` : ''}`
  return v.estimated && (v.parts || v.typical) ? `${text} (Gemini's estimate)` : text
}

/** The Watch panel's meta: where the picks came from. */
export function panelMeta(videos) {
  const n = videos?.items?.length || 0
  if (videos?.source === 'youtube') return `${n} from YouTube`
  if (videos?.source === 'gemini') return `${n} found with Gemini`
  return 'Searches only'
}

/** A Recent row's subtitle. */
export function recentLine(videos) {
  const n = videos?.items?.length || 0
  if (videos?.source === 'youtube') return `${n} series picked`
  if (videos?.source === 'gemini') return `${n} series found with Gemini`
  return 'Searches only'
}
