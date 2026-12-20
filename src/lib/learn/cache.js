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
