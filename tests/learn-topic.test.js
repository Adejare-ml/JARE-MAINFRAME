import { describe, it, expect } from 'vitest'
import { TOPIC_LIMITS, cleanTopic, topicKey, checkTopic } from '../src/lib/learn/topic.js'
import { parseIsoDuration, formatDuration } from '../src/lib/learn/duration.js'
import { CACHE_DAYS, isFresh, resultFromRow, rowFromResult, rowBefore060, LEARN_COLUMNS } from '../src/lib/learn/cache.js'

describe('cleanTopic', () => {
  it('collapses whitespace and trims', () => {
    expect(cleanTopic('  attention \n  in   transformers ')).toBe('attention in transformers')
  })
  it('drops control characters and angle brackets', () => {
    expect(cleanTopic('kv\u0000 cache <script>')).toBe('kv cache script')
  })
  it('answers an empty string for anything that is not text', () => {
    expect(cleanTopic(null)).toBe('')
    expect(cleanTopic(42)).toBe('')
  })
})

describe('topicKey', () => {
  it('is the same for the same topic typed differently', () => {
    expect(topicKey('Attention in Transformers?')).toBe(topicKey('  attention   in transformers '))
  })
  it('keeps the symbols that change a topic', () => {
    expect(topicKey('C++')).not.toBe(topicKey('C'))
    expect(topicKey('C#')).toBe('c#')
  })
  it('keeps letters outside ASCII', () => {
    expect(topicKey('Théorie des graphes')).toBe('théorie des graphes')
  })
})

describe('checkTopic', () => {
  it('accepts 2 to 120 characters and returns the key', () => {
    expect(TOPIC_LIMITS).toEqual({ min: 2, max: 120 })
    expect(checkTopic(' LoRA fine-tuning ')).toEqual({ ok: true, topic: 'LoRA fine-tuning', key: 'lora fine-tuning' })
  })
  it('refuses too short, too long and empty, saying what to do', () => {
    expect(checkTopic('a')).toEqual({ ok: false, reason: expect.stringMatching(/at least 2/) })
    expect(checkTopic('x'.repeat(121))).toEqual({ ok: false, reason: expect.stringMatching(/120 characters or fewer/) })
    expect(checkTopic('   ').ok).toBe(false)
    expect(checkTopic('?!').ok).toBe(false)
  })
})

describe('parseIsoDuration', () => {
  it('reads the forms YouTube sends', () => {
    expect(parseIsoDuration('PT15M33S')).toBe(933)
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723)
    expect(parseIsoDuration('PT45S')).toBe(45)
    expect(parseIsoDuration('PT2H')).toBe(7200)
    expect(parseIsoDuration('P1DT2H')).toBe(93600)
    expect(parseIsoDuration('P0D')).toBe(0)
  })
  it('answers null for anything else', () => {
    expect(parseIsoDuration('')).toBeNull()
    expect(parseIsoDuration('15:33')).toBeNull()
    expect(parseIsoDuration('PT')).toBeNull()
    expect(parseIsoDuration(null)).toBeNull()
    expect(parseIsoDuration('P1Y')).toBeNull()
  })
})

describe('formatDuration', () => {
  it('rounds to whole minutes and says hours when there are some', () => {
    expect(formatDuration(933)).toBe('16 min')
    expect(formatDuration(45)).toBe('1 min')
    expect(formatDuration(3723)).toBe('1 h 2 min')
    expect(formatDuration(7200)).toBe('2 h')
    expect(formatDuration(null)).toBeNull()
  })
})

describe('isFresh', () => {
  const now = new Date('2026-12-20T10:00:00Z')
  it('keeps a result for 30 days', () => {
    expect(CACHE_DAYS).toBe(30)
    expect(isFresh('2026-11-21T10:00:01Z', now)).toBe(true)
    expect(isFresh('2026-11-20T09:59:59Z', now)).toBe(false)
  })
  it('treats a missing or broken date as stale', () => {
    expect(isFresh(null, now)).toBe(false)
    expect(isFresh('not a date', now)).toBe(false)
  })
})

describe('rowFromResult and resultFromRow', () => {
  const result = {
    topic: 'KV cache',
    key: 'kv cache',
    explanation: { title: 'KV cache' },
    videos: { source: 'search', items: [], searches: [], note: 'n' },
    provider: 'nvidia',
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  }
  it('stores what the function answered, under the column names of 059', () => {
    expect(rowFromResult(result, 'owner-id')).toEqual({
      user_id: 'owner-id',
      topic: 'KV cache',
      topic_key: 'kv cache',
      explanation: { title: 'KV cache' },
      videos: result.videos,
      explanation_source: 'nvidia',
      video_source: 'search',
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    })
  })
  it('reads a stored row back as the same result, marked cached', () => {
    const row = { ...rowFromResult(result, 'owner-id'), id: 'r1', created_at: '2026-12-01T00:00:00Z' }
    expect(resultFromRow(row)).toEqual({ ...result, cached: true, createdAt: '2026-12-01T00:00:00Z' })
    for (const col of LEARN_COLUMNS.split(', ')) expect(Object.keys(row)).toContain(col)
  })
  it('answers null for a row that cannot be shown', () => {
    expect(resultFromRow(null)).toBeNull()
    expect(resultFromRow({ topic: 'x', explanation: null })).toBeNull()
  })
  it('names the video source: youtube, gemini (060), or search for anything else', () => {
    const source = (s) => rowFromResult({ ...result, videos: { ...result.videos, source: s } }, 'o').video_source
    expect(source('youtube')).toBe('youtube')
    expect(source('gemini')).toBe('gemini')
    expect(source('search')).toBe('search')
    expect(source('made up')).toBe('search')
    expect(rowFromResult({ ...result, videos: null }, 'o').video_source).toBe('search')
  })
})

describe('rowBefore060', () => {
  const row = { topic_key: 'kv cache', video_source: 'gemini', videos: { source: 'gemini', items: [{ id: 'PL1' }], note: 'Found with Gemini search, checked on YouTube.' } }
  const refused = { code: '23514', message: 'new row for relation "learning_topics" violates check constraint "learning_topics_ok"' }

  it('stores a Gemini row as search when a database behind 060 refuses it, keeping the panel as it was', () => {
    expect(rowBefore060(row, refused)).toEqual({ ...row, video_source: 'search' })
    expect(rowBefore060(row, refused).videos).toBe(row.videos)
  })

  it('answers null (no second try) for any other error or row', () => {
    expect(rowBefore060(row, { code: '42501', message: 'permission denied' })).toBeNull()
    expect(rowBefore060(row, null)).toBeNull()
    expect(rowBefore060({ ...row, video_source: 'youtube' }, refused)).toBeNull()
    expect(rowBefore060({ ...row, video_source: 'search' }, refused)).toBeNull()
  })
})
