/**
 * Learn: how long a topic's answer is kept (learning_topics, migration 059).
 *
 * A YouTube search costs 100 of the 10,000 daily quota units, and an
 * explanation costs a model call, so the same topic asked again within 30
 * days is answered from the stored row.
 */

export const CACHE_DAYS = 30
const DAY_MS = 86_400_000

/** True when a row written at `createdAt` is still inside the cache window. */
export function isFresh(createdAt, now = new Date()) {
  if (!createdAt) return false
  const t = new Date(createdAt).getTime()
  if (!Number.isFinite(t)) return false
  return now.getTime() - t < CACHE_DAYS * DAY_MS
}

/** The columns the page and the function read (migration 059). */
export const LEARN_COLUMNS = 'id, topic, topic_key, explanation, videos, explanation_source, video_source, model, created_at'

/** learning_topics.video_source values: 059 allows youtube and search; 060 adds gemini. */
export const VIDEO_SOURCES = Object.freeze(['youtube', 'gemini', 'search'])

/** The learning_topics row for a result the function produced. */
export function rowFromResult(result, userId) {
  return {
    user_id: userId,
    topic: result.topic,
    topic_key: result.key,
    explanation: result.explanation,
    videos: result.videos,
    explanation_source: result.provider,
    video_source: VIDEO_SOURCES.includes(result.videos?.source) ? result.videos.source : 'search',
    model: result.model ?? null,
  }
}

/** A stored row as the result the page renders, or null when it cannot be shown. */
export function resultFromRow(row) {
  if (!row || !row.explanation || typeof row.explanation !== 'object') return null
  return {
    topic: row.topic,
    key: row.topic_key,
    explanation: row.explanation,
    videos: row.videos && typeof row.videos === 'object' ? row.videos : { source: 'search', items: [], searches: [], note: null },
    provider: row.explanation_source,
    model: row.model ?? null,
    cached: true,
    createdAt: row.created_at ?? null,
  }
}

/**
 * The row to try once more when a database behind migration 060 refuses a
 * Gemini row (check_violation, 23514: 059 allows only youtube and search):
 * the same row stored as 'search'. The videos panel itself is unchanged, so
 * a cached answer still says it was found with Gemini and checked on
 * YouTube. Null for any other error, which the caller logs and moves on.
 */
export function rowBefore060(row, error) {
  if (!error || error.code !== '23514' || row?.video_source !== 'gemini') return null
  return { ...row, video_source: 'search' }
}
