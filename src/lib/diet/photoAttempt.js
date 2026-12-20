/**
 * Diet: a photo meal that cannot be lost or logged twice.
 *
 * diet-photo logs a photo meal and seals it on the server (054: a sealed
 * photo meal cannot be edited or deleted by the owner). Until Dec 2026 the
 * app treated any error on the way back as "nothing was logged" and deleted
 * the photo, but the function may have logged and sealed the meal before
 * the connection dropped. That left a permanent meal with no photo, and a
 * retake logged a second one.
 *
 * The rule now: before anything is thrown away, the meal is looked up by
 * the client id diet-photo logs it under, `photo-<file name>`. The file name
 * is a fresh UUID per upload (api.js uploadPhoto), so the id belongs to this
 * attempt alone; the lookup is also pinned to the folder's owner and to a
 * photo meal of this photo (isAttemptMeal). A meal that is found is shown
 * as logged and its photo is never deleted. When nothing is found and the
 * answer proves nothing (a dropped connection, a gateway timeout), the
 * photo is kept until the function can no longer be running
 * (ATTEMPT_STALE_MS), and the attempt is settled again when the Diet page
 * or card is next opened.
 *
 * Pure: the lookup and the delete are passed in, so it loads under plain
 * Node (CI checks it) and the tests need no network.
 */

import { mealVerdict } from './verdict.js'

/**
 * How long a read can still be in flight. diet-photo gives each model 60 s
 * and one retry on an invalid answer (up to about 120 s, the two models in
 * parallel), and Supabase stops a function at its wall-clock limit (150 s on
 * the free plan, 400 s on paid). Ten minutes is well past all of that.
 */
export const ATTEMPT_STALE_MS = 10 * 60_000

/** At most this many unsettled photos are remembered on the phone. */
const MAX_ATTEMPTS = 10

const PATH = /^([0-9a-f-]{36})\/\d{4}\/\d{2}\/([0-9a-f-]{36}\.(?:jpg|webp))$/

/** The client id diet-photo logs this photo's meal under (handler.ts imports it). */
export function photoClientId(path) {
  if (typeof path !== 'string' || !path) return null
  const file = path.split('/').pop()
  return file ? `photo-${file}` : null
}

/** The user id that owns the photo's folder, or null for a path that is not one. */
export function photoOwner(path) {
  const m = typeof path === 'string' ? PATH.exec(path) : null
  return m ? m[1] : null
}

/**
 * Whether a meal_logs row is the meal of this photo: logged under this
 * photo's client id, a photo meal, and either holding this photo or none
 * yet (diet-photo stores the path just after logging).
 */
export function isAttemptMeal(row, path) {
  if (!row || typeof row !== 'object') return false
  const id = photoClientId(path)
  if (!id || row.client_id !== id) return false
  if (row.source !== 'photo') return false
  return row.photo_path == null || row.photo_path === path
}

/**
 * What diet-photo's answer proves, from supabase.functions.invoke's
 * {data, error}:
 *   logged   a meal id came back
 *   nofood   the models saw no food; nothing was logged
 *   failed   the function answered that it logged nothing (ok: false), or
 *            refused the request (a 4xx from the function itself)
 *   unknown  no answer at all: a dropped connection, a gateway timeout, the
 *            wall-clock limit (546). The meal may or may not exist.
 */
export function analyzeOutcome(res) {
  const data = res?.data
  const error = res?.error
  if (error) {
    const status = Number(error.context?.status)
    return status >= 400 && status < 500 ? 'failed' : 'unknown'
  }
  if (data?.ok === true && data.meal_id) return 'logged'
  if (data?.ok === true && data.no_food) return 'nofood'
  if (data?.ok === false) return 'failed'
  return 'unknown'
}

/**
 * Settle one photo attempt.
 *
 * @param {object} args
 * @param {string} args.path - the uploaded photo
 * @param {number} args.startedAt - when the read was sent (ms)
 * @param {'logged'|'nofood'|'failed'|'unknown'} args.outcome - analyzeOutcome
 * @param {string} [args.mealId] - the meal id, when logged
 * @param {string} [args.reason] - the function's reason, when it failed
 * @param {(path: string) => Promise<object|null>} args.find - the meal by client id; throws when it cannot ask
 * @param {(path: string) => Promise<void>} args.discardPhoto - deletes the stored photo
 * @param {() => number} [args.now]
 * @returns {Promise<{state: 'logged', mealId: string, meal?: object}
 *   | {state: 'nofood'} | {state: 'failed', reason?: string} | {state: 'unknown', reason?: string}>}
 */
export async function settlePhotoAttempt({ path, startedAt, outcome, mealId = null, reason = null, find, discardPhoto, now = Date.now }) {
  if (outcome === 'logged' && mealId) return { state: 'logged', mealId }
  let row
  try {
    row = await find(path)
  } catch (err) {
    // Cannot tell: keep the photo, try again later.
    return { state: 'unknown', reason: err?.message || reason || 'could not check' }
  }
  if (isAttemptMeal(row, path)) return { state: 'logged', mealId: row.id, meal: row }
  const stale = now() - (Number(startedAt) || 0) >= ATTEMPT_STALE_MS
  if (outcome === 'nofood' || outcome === 'failed' || stale) {
    await discardPhoto(path)
    if (outcome === 'nofood') return { state: 'nofood' }
    return { state: 'failed', reason: reason || (stale ? 'the reading never arrived' : null) }
  }
  return { state: 'unknown', reason }
}

const asList = (list) => (Array.isArray(list) ? list.filter((a) => a && typeof a.path === 'string') : [])

/** Remember a photo whose read is in flight (once per path, newest last, at most ten). */
export function rememberAttempt(list, path, startedAt) {
  const current = asList(list)
  if (current.some((a) => a.path === path)) return current
  return [...current, { path, startedAt }].slice(-MAX_ATTEMPTS)
}

/** Forget a settled photo. */
export function forgetAttempt(list, path) {
  return asList(list).filter((a) => a.path !== path)
}

/**
 * The verdict a found meal is missing, or null. diet-photo now writes the
 * verdict when it seals the meal; this covers a meal logged by a function
 * deployed before that change. `dayLogs` may include the meal itself.
 */
export function verdictPatch(meal, dayLogs, settings) {
  if (!meal || meal.verdict) return null
  const earlier = (dayLogs || []).filter((l) => l && l.id !== meal.id)
  const v = mealVerdict({ settings, slot: meal.meal_slot, meal, earlier })
  return v.verdict ? { verdict: v.verdict, reason: v.reason } : null
}
