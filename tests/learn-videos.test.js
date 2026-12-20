import { describe, it, expect } from 'vitest'
import {
  VIDEO_RULES,
  SEARCH_COST,
  searchQueries,
  searchLinks,
  seriesPart,
  decodeEntities,
  compactCount,
  rankCandidates,
  whyLine,
  findVideos,
  videoPanel,
  partsLine,
  panelMeta,
  recentLine,
} from '../src/lib/learn/videos.js'

const NOW = new Date('2026-12-20T10:00:00Z')

describe('searchQueries', () => {
  it('asks for playlists and for multi-part videos, three searches at most', () => {
    const q = searchQueries('kv cache')
    expect(q).toEqual([
      { type: 'playlist', q: 'kv cache tutorial' },
      { type: 'video', q: 'kv cache part 1' },
      { type: 'video', q: 'kv cache tutorial series' },
    ])
    expect(q.length * SEARCH_COST).toBeLessThanOrEqual(300)
  })
})

describe('searchLinks', () => {
  it('builds honest YouTube searches, labelled as searches', () => {
    const links = searchLinks('attention & transformers')
    expect(links).toEqual([
      { label: 'Search YouTube for "attention & transformers part 1"', url: 'https://www.youtube.com/results?search_query=attention%20%26%20transformers%20part%201' },
      { label: 'Search YouTube playlists for "attention & transformers"', url: 'https://www.youtube.com/results?search_query=attention%20%26%20transformers&sp=EgIQAw%253D%253D' },
    ])
    for (const l of links) expect(l.label).toMatch(/^Search YouTube/)
  })
})

describe('seriesPart', () => {
  it('finds the part number in the usual title forms', () => {
    expect(seriesPart('Neural networks, Part 2')).toEqual({ part: 2, of: null })
    expect(seriesPart('Backprop (part 1 of 4)')).toEqual({ part: 1, of: 4 })
    expect(seriesPart('Pt. 3: gradients')).toEqual({ part: 3, of: null })
    expect(seriesPart('Lesson 5 - attention')).toEqual({ part: 5, of: null })
    expect(seriesPart('Episode 1 | intro')).toEqual({ part: 1, of: null })
    expect(seriesPart('Transformers [1/6]')).toEqual({ part: 1, of: 6 })
  })
  it('answers null for a one-off video', () => {
    expect(seriesPart('Attention is all you need, explained')).toBeNull()
    expect(seriesPart('Top 10 tips for 2024')).toBeNull()
  })
})

describe('decodeEntities and compactCount', () => {
  it('decodes what the API escapes in titles', () => {
    expect(decodeEntities('Tom &amp; Jerry&#39;s &quot;guide&quot; &lt;3')).toBe('Tom & Jerry\'s "guide" <3')
  })
  it('shortens counts', () => {
    expect(compactCount(950)).toBe('950')
    expect(compactCount(230_400)).toBe('230K')
    expect(compactCount(1_250_000)).toBe('1.3M')
  })
})

const cand = (over) => ({
  kind: 'playlist',
  id: 'x',
  title: 't',
  channel: 'c',
  url: 'u',
  parts: 8,
  typicalSeconds: 900,
  views: 100_000,
  likes: 4000,
  publishedAt: '2025-01-01T00:00:00Z',
  ...over,
})

describe('rankCandidates', () => {
  it('drops single videos over an hour, playlists averaging over an hour, and the barely watched', () => {
    const out = rankCandidates(
      [
        cand({ id: 'long', kind: 'video', typicalSeconds: 3601, parts: null, channel: 'a' }),
        cand({ id: 'longlist', typicalSeconds: 4000, channel: 'b' }),
        cand({ id: 'quiet', views: VIDEO_RULES.minViews - 1, channel: 'c' }),
        cand({ id: 'short', kind: 'video', typicalSeconds: 60, parts: null, channel: 'd' }),
        cand({ id: 'ok', channel: 'e' }),
      ],
      { now: NOW },
    )
    expect(out.map((c) => c.id)).toEqual(['ok'])
  })

  it('puts series ahead of one-off videos, then the better like rate, then the newer', () => {
    const out = rankCandidates(
      [
        cand({ id: 'single-great', kind: 'video', parts: null, likes: 9000, channel: 'a' }),
        cand({ id: 'series-ok', kind: 'series', parts: null, likes: 3000, channel: 'b' }),
        cand({ id: 'list-good', likes: 5000, channel: 'c' }),
        cand({ id: 'list-good-newer', likes: 5001, publishedAt: '2026-06-01T00:00:00Z', channel: 'd' }),
      ],
      { now: NOW },
    )
    expect(out.map((c) => c.id)).toEqual(['list-good-newer', 'list-good', 'series-ok', 'single-great'])
  })

  it('keeps one pick per channel and five at most', () => {
    const many = Array.from({ length: 9 }, (_, i) => cand({ id: `p${i}`, channel: i < 3 ? 'same' : `ch${i}`, likes: 9000 - i }))
    const out = rankCandidates(many, { now: NOW })
    expect(out).toHaveLength(VIDEO_RULES.pick)
    expect(out.filter((c) => c.channel === 'same')).toHaveLength(1)
  })

  it('counts hidden likes as the weakest review signal, not as a failure', () => {
    const out = rankCandidates([cand({ id: 'hidden', likes: null, channel: 'a' }), cand({ id: 'shown', likes: 100, channel: 'b' })], { now: NOW })
    expect(out.map((c) => c.id)).toEqual(['shown', 'hidden'])
  })
})

describe('whyLine', () => {
  it('says the review signal in one short line', () => {
    expect(whyLine(cand({}))).toBe('4.0% like rate on 100K views')
    expect(whyLine(cand({ likes: null }))).toBe('100K views; likes hidden')
  })
})

// ── findVideos, against a fake YouTube ──

function fakeYouTube(over = {}) {
  const calls = []
  const pages = {
    'search:playlist': { items: [{ id: { playlistId: 'PL1' } }, { id: { playlistId: 'PL2' } }, { id: { playlistId: 'PLlong' } }] },
    'search:video:part 1': { items: [{ id: { videoId: 'v1' } }, { id: { videoId: 'vLong' } }, { id: { videoId: 'a1' } }] },
    'search:video:series': { items: [{ id: { videoId: 'v2' } }] },
    playlists: {
      items: [
        { id: 'PL1', snippet: { title: 'KV cache from scratch &amp; why', channelTitle: 'Builder', publishedAt: '2025-03-01T00:00:00Z' }, contentDetails: { itemCount: 6 } },
        { id: 'PL2', snippet: { title: 'Inference series', channelTitle: 'Other', publishedAt: '2024-01-01T00:00:00Z' }, contentDetails: { itemCount: 1 } },
        { id: 'PLlong', snippet: { title: 'Ten hour course', channelTitle: 'Long', publishedAt: '2024-01-01T00:00:00Z' }, contentDetails: { itemCount: 3 } },
      ],
    },
    'items:PL1': { items: [{ contentDetails: { videoId: 'a1' } }, { contentDetails: { videoId: 'a2' } }] },
    'items:PLlong': { items: [{ contentDetails: { videoId: 'b1' } }] },
    videos: {
      items: [
        { id: 'a1', snippet: { title: 'Part 1', channelTitle: 'Builder', publishedAt: '2025-03-01T00:00:00Z' }, contentDetails: { duration: 'PT12M' }, statistics: { viewCount: '200000', likeCount: '9000' } },
        { id: 'a2', snippet: { title: 'Part 2', channelTitle: 'Builder', publishedAt: '2025-03-02T00:00:00Z' }, contentDetails: { duration: 'PT18M' }, statistics: { viewCount: '100000', likeCount: '4000' } },
        { id: 'b1', snippet: { title: 'All of it', channelTitle: 'Long', publishedAt: '2024-01-01T00:00:00Z' }, contentDetails: { duration: 'PT10H' }, statistics: { viewCount: '900000', likeCount: '90000' } },
        { id: 'v1', snippet: { title: 'KV cache explained, part 1 of 3', channelTitle: 'Teacher', publishedAt: '2026-01-01T00:00:00Z' }, contentDetails: { duration: 'PT20M' }, statistics: { viewCount: '50000', likeCount: '2500' } },
        { id: 'vLong', snippet: { title: 'KV cache full course', channelTitle: 'Marathon', publishedAt: '2026-01-01T00:00:00Z' }, contentDetails: { duration: 'PT16H' }, statistics: { viewCount: '500000', likeCount: '40000' } },
        { id: 'v2', snippet: { title: 'Serving LLMs', channelTitle: 'Ops', publishedAt: '2025-06-01T00:00:00Z' }, contentDetails: { duration: 'PT25M' }, statistics: { viewCount: '30000', likeCount: '600' } },
      ],
    },
    ...over,
  }
  const fetchJson = async (url) => {
    const u = new URL(url)
    calls.push(u)
    expect(u.searchParams.get('key')).toBe('yt-key')
    const path = u.pathname.replace('/youtube/v3/', '')
    let key
    if (path === 'search') {
      const q = u.searchParams.get('q')
      key = u.searchParams.get('type') === 'playlist' ? 'search:playlist' : q.endsWith('part 1') ? 'search:video:part 1' : 'search:video:series'
    } else if (path === 'playlistItems') key = `items:${u.searchParams.get('playlistId')}`
    else key = path
    const page = pages[key]
    if (page instanceof Error) throw page
    return page ?? { items: [] }
  }
  return { fetchJson, calls }
}

describe('findVideos', () => {
  it('finds series, drops the long ones, and stays inside the quota', async () => {
    const yt = fakeYouTube()
    const r = await findVideos({ query: 'kv cache', apiKey: 'yt-key', fetchJson: yt.fetchJson, now: NOW })
    expect(r.ok).toBe(true)
    expect(r.items.map((i) => i.id)).toEqual(['PL1', 'v1', 'v2'])
    const [pl, series, single] = r.items
    expect(pl).toMatchObject({
      kind: 'playlist',
      title: 'KV cache from scratch & why',
      channel: 'Builder',
      parts: 6,
      typicalSeconds: 900,
      typical: '15 min',
      url: 'https://www.youtube.com/playlist?list=PL1',
    })
    expect(pl.why).toMatch(/^4\.3% like rate on 300K views/)
    expect(series).toMatchObject({ kind: 'series', parts: 3, url: 'https://www.youtube.com/watch?v=v1' })
    expect(single).toMatchObject({ kind: 'video', parts: null })
    // a1 is inside PL1, so it is not offered again as a video of its own.
    expect(r.items.some((i) => i.id === 'a1')).toBe(false)
    const searches = yt.calls.filter((u) => u.pathname.endsWith('/search')).length
    expect(searches).toBe(3)
    expect(r.units).toBe(3 * SEARCH_COST + (yt.calls.length - searches))
    expect(r.units).toBeLessThanOrEqual(VIDEO_RULES.maxUnits)
  })

  it('reports a quota or key error when every search fails', async () => {
    const err = new Error('YouTube 403: quotaExceeded')
    const yt = fakeYouTube({ 'search:playlist': err, 'search:video:part 1': err, 'search:video:series': err })
    const r = await findVideos({ query: 'kv cache', apiKey: 'yt-key', fetchJson: yt.fetchJson, now: NOW })
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/quotaExceeded/) })
  })

  it('carries on with what it has when a detail call fails', async () => {
    const yt = fakeYouTube({ playlists: new Error('YouTube 500') })
    const r = await findVideos({ query: 'kv cache', apiKey: 'yt-key', fetchJson: yt.fetchJson, now: NOW })
    expect(r.ok).toBe(true)
    // a1 was only hidden as part of PL1; with no playlist data it stands alone.
    expect(r.items.map((i) => i.id)).toEqual(['v1', 'a1', 'v2'])
  })
})

describe('videoPanel', () => {
  const item = { id: 'PL1' }
  it('without a key: searches only, and says they are searches', () => {
    const p = videoPanel({ query: 'kv cache', found: null })
    expect(p).toMatchObject({ source: 'search', items: [] })
    expect(p.searches).toHaveLength(2)
    expect(p.note).toMatch(/searches, not recommendations/)
    expect(p.note).toMatch(/No YouTube or Gemini key/)
  })
  it('with enough picks: the picks and nothing else', () => {
    const items = [item, item, item, item]
    expect(videoPanel({ query: 'q', found: { ok: true, items } })).toEqual({ source: 'youtube', items, searches: [], note: null })
  })
  it('with too few picks: the picks, then the searches', () => {
    const p = videoPanel({ query: 'q', found: { ok: true, items: [item] } })
    expect(p.items).toHaveLength(1)
    expect(p.searches).toHaveLength(2)
    expect(p.note).toMatch(/Only 1 series/)
  })
  it('when YouTube fails: searches, with the reason', () => {
    const p = videoPanel({ query: 'q', found: { ok: false, reason: 'YouTube 403: quotaExceeded' } })
    expect(p.source).toBe('search')
    expect(p.note).toMatch(/quotaExceeded/)
  })
})

describe('the words on the Watch panel', () => {
  it('describes the parts, and marks Gemini figures as estimates', () => {
    expect(partsLine({ kind: 'playlist', parts: 6, typical: '14 min' })).toBe('6 parts, about 14 min each')
    expect(partsLine({ kind: 'playlist', parts: null, typical: null })).toBe('Playlist')
    expect(partsLine({ kind: 'series', parts: 3, typical: '22 min' })).toBe('Part 1 of 3, 22 min')
    expect(partsLine({ kind: 'series', parts: null, typical: null })).toBe('Part of a series')
    expect(partsLine({ kind: 'video', parts: null, typical: '9 min' })).toBe('One video, 9 min')
    expect(partsLine({ kind: 'playlist', parts: 6, typical: '14 min', estimated: true })).toBe("6 parts, about 14 min each (Gemini's estimate)")
    expect(partsLine({ kind: 'playlist', parts: null, typical: null, estimated: true })).toBe('Playlist')
  })

  it('names where the picks came from', () => {
    const items = [{}, {}, {}]
    expect(panelMeta({ source: 'youtube', items })).toBe('3 from YouTube')
    expect(panelMeta({ source: 'gemini', items })).toBe('3 found with Gemini')
    expect(panelMeta({ source: 'search', items: [] })).toBe('Searches only')
    expect(panelMeta(null)).toBe('Searches only')
    expect(recentLine({ source: 'youtube', items })).toBe('3 series picked')
    expect(recentLine({ source: 'gemini', items })).toBe('3 series found with Gemini')
    expect(recentLine({ source: 'search' })).toBe('Searches only')
  })
})
