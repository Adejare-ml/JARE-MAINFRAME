/**
 * Learn: ISO 8601 durations, as the YouTube Data API sends them
 * (contentDetails.duration, e.g. "PT15M33S"), and how they are shown.
 *
 * Pure; loads under plain Node.
 */

const ISO = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/

/** Seconds, or null for anything that is not a day-or-shorter duration. */
export function parseIsoDuration(value) {
  if (typeof value !== 'string' || value === 'P' || value.endsWith('T')) return null
  const m = ISO.exec(value)
  if (!m) return null
  const [, w, d, h, min, s] = m.map((x) => (x === undefined ? 0 : Number(x)))
  return Math.round(w * 604800 + d * 86400 + h * 3600 + min * 60 + s)
}

/** "16 min", "1 h 2 min", "2 h". Never under a minute: a part is a minute at least. */
export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null
  const total = Math.max(1, Math.round(seconds / 60))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (!h) return `${m} min`
  return m ? `${h} h ${m} min` : `${h} h`
}
