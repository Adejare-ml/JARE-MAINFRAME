/**
 * Diet: the browser's calls to Supabase, in one place.
 *
 * Kept out of src/lib/diet/ on purpose: those modules are pure and load
 * under plain Node (CI checks it), and this one imports the Supabase
 * client. The screens call these; the arithmetic they show comes from
 * src/lib/diet/, and the database repeats it (migration 048) so what is
 * stored never depends on a screen being right.
 *
 * Added for the Diet module, Phase 1 (docs/diet-module.md).
 */

import { supabase } from '../../lib/supabase'
import { sumNutrition } from '../../lib/diet/nutrition'
// buildLibrary and priceItems moved to src/lib/diet/library.js in Phase 2,
// so the diet-parse edge function can use them too; re-exported here so the
// screens' imports are unchanged.
import { buildLibrary, priceItems } from '../../lib/diet/library'
import { mealVerdict } from '../../lib/diet/verdict'
import { localDay, addDays } from '../../lib/diet/totals'
import { withRetry } from '../../lib/diet/retry'
import { analyzeOutcome, settlePhotoAttempt, photoClientId, photoOwner, isAttemptMeal, rememberAttempt, forgetAttempt, verdictPatch } from '../../lib/diet/photoAttempt'

export { buildLibrary, priceItems }

export const MEAL_LOG_COLUMNS = 'id, client_id, eaten_at, eaten_on, meal_slot, source, status, kcal, protein_g, carbs_g, fat_g, verdict, reason, thumbnail, saved_meal_id, photo_path, raw_text, needs_review'
export const MEAL_ITEM_COLUMNS = 'id, meal_id, food_id, recipe_id, portions, position, name, grams, kcal, protein_g, carbs_g, fat_g, hidden, confidence, flagged, flag_reason, estimates'
// Phase 3: photo meals carry photo_path and may still be status 'auto'.

/**
 * Everything the screens look things up in: settings, foods, recipes with
 * their ingredients, saved meals. A few hundred rows at most, so one load.
 */
export async function loadLibrary() {
  const [settings, foods, recipes, ingredients, saved] = await Promise.all([
    supabase.from('diet_settings').select('*').maybeSingle(),
    supabase.from('foods').select('*').order('name'),
    supabase.from('recipes').select('*').order('name'),
    supabase.from('recipe_ingredients').select('*').order('position'),
    supabase.from('saved_meals').select('*').order('sort_order').order('name'),
  ])
  for (const res of [settings, foods, recipes, ingredients, saved]) if (res.error) throw res.error
  return buildLibrary({
    settings: settings.data || null,
    foods: foods.data || [],
    recipes: recipes.data || [],
    ingredients: ingredients.data || [],
    saved: saved.data || [],
  })
}

/**
 * Log a meal through log_diet_meal (migration 048). The verdict is worked
 * out here, in code, because the numbers are already known: no model call
 * (the coach, Phase 4, answers only for photo and text meals).
 *
 * @param {object} args
 * @param {Array} args.items - priced items (priceItems), or refs with figures
 * @param {string} args.slot
 * @param {string} args.source - 'manual' | 'saved'
 * @param {Date} [args.at]
 * @param {object|null} args.settings
 * @param {Array} args.todayLogs - meal_logs already logged that day
 * @param {string|null} [args.savedMealId]
 * @param {string} [args.clientId] - the attempt's id, held by the caller so a
 *   second try of the same meal reuses it (src/lib/diet/retry.js). Minted
 *   here only for a caller that holds none; even then every retry below
 *   uses that one id.
 * @param {Function} [args.onRetry] - ({attempt, of}) before each retry, for
 *   a visible "trying again" state
 *
 * Retries a dropped connection up to twice (withRetry). That is safe
 * because log_diet_meal is idempotent by client id: 048 puts a unique index
 * on meal_logs (user_id, client_id) and the function inserts with
 * `on conflict (user_id, client_id) do nothing`, then returns the existing
 * row with inserted: false (051 kept this). A retry after a reply that was
 * lost gets the first meal back, marked `duplicate`, and logs nothing.
 * Added Dec 2026; until then each call minted its own id.
 */
export async function logMeal({ items, slot, source, at = new Date(), settings, todayLogs = [], savedMealId = null, rawText = null, clientId = null, onRetry, sleep }) {
  const id = clientId || crypto.randomUUID()
  const totals = sumNutrition(items)
  const v = mealVerdict({ settings, slot, meal: totals, earlier: todayLogs })
  // Phase 2: every item also carries what the parser said about it
  // (estimates, confidence, hidden, flagged), so the model's raw estimate is
  // stored beside the final numbers (051 stores the flags).
  const extra = (i) => ({
    hidden: i.hidden === true,
    confidence: i.confidence ?? null,
    estimates: i.estimates ?? undefined,
    flagged: i.flagged === true,
    flag_reason: i.flag_reason ?? null,
  })
  const payload = items.map((i) => {
    if (i.recipe_id) return { recipe_id: i.recipe_id, portions: i.portions ?? 1, name: i.name, ...extra(i) }
    if (i.food_id) return { food_id: i.food_id, grams: i.grams, name: i.name, ...extra(i) }
    return { name: i.name, grams: i.grams, kcal: i.kcal, protein_g: i.protein_g, carbs_g: i.carbs_g, fat_g: i.fat_g, ...extra(i) }
  })
  const call = async () => {
    const { data, error, status } = await supabase.rpc('log_diet_meal', {
      p_client_id: id,
      p_meal: {
        eaten_at: at.toISOString(),
        eaten_on: localDay(at),
        meal_slot: slot,
        source,
        status: 'confirmed',
        verdict: v.verdict,
        reason: v.reason,
        saved_meal_id: savedMealId,
        raw_text: rawText,
      },
      p_items: payload,
    })
    if (error) throw Object.assign(new Error(error.message || 'could not log the meal'), { code: error.code, status, details: error.details })
    return data
  }
  const data = await withRetry(call, { onRetry, sleep })
  return { ...data, verdict: v.verdict, reason: v.reason, clientId: id, duplicate: data?.inserted === false }
}

/** One day's meals with their items, oldest first. */
export async function loadDay(day) {
  const { data, error } = await supabase
    .from('meal_logs')
    .select(`${MEAL_LOG_COLUMNS}, meal_items(${MEAL_ITEM_COLUMNS})`)
    .eq('eaten_on', day)
    .order('eaten_at', { ascending: true })
  if (error) throw error
  return data || []
}

/** Daily totals for the seven days ending on `day`, for the 7-day average. */
export async function loadWeek(day) {
  const { data, error } = await supabase
    .from('diet_daily_totals')
    .select('eaten_on, meals, kcal, protein_g, carbs_g, fat_g')
    .gte('eaten_on', addDays(day, -6))
    .lte('eaten_on', day)
    .order('eaten_on')
  if (error) throw error
  return data || []
}

export async function deleteMeal(id) {
  const { error } = await supabase.from('meal_logs').delete().eq('id', id)
  if (error) throw error
}

/**
 * Send a typed or spoken note to the diet-parse edge function (Phase 2).
 * Returns the matched, priced entry to review; nothing is logged yet.
 *
 * @param {string} text
 * @returns {Promise<{ok: true, entry: object} | {ok: false, reason: string}>}
 */
export async function parseNote(text) {
  const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
  const { data, error } = await supabase.functions.invoke('diet-parse', { body: { text, localTime } })
  if (error) {
    // A function that was never deployed answers 404, which supabase-js
    // reports as a generic non-2xx error; say what it usually means.
    const status = error.context?.status
    return { ok: false, reason: status === 404 ? 'the diet-parse function is not deployed yet' : error.message || 'could not reach the parser' }
  }
  return data?.ok ? data : { ok: false, reason: data?.reason || 'the parser gave no answer' }
}

/**
 * Apply confirmed pantry updates through apply_pantry_updates (051),
 * idempotent on a client id minted here.
 */
export async function applyPantry(updates, rawText = null) {
  const { data, error } = await supabase.rpc('apply_pantry_updates', {
    p_client_id: crypto.randomUUID(),
    p_updates: updates,
    p_raw_text: rawText,
  })
  if (error) {
    if (/apply_pantry_updates/.test(error.message || '') && /not find|does not exist/i.test(error.message || '')) {
      throw new Error('run supabase/migrations/051_diet_pantry.sql to save pantry updates')
    }
    throw error
  }
  return data
}

// ── Phase 3: photos ──────────────────────────────────────────────────────

const PHOTO_BUCKET = 'meal-photos'

function base64ToBlob(b64, type) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}

/**
 * Put a prepared photo (imagePrep's prepareImage, 1024 px) in the private
 * bucket, in the owner's own folder: <uid>/<yyyy>/<mm>/<uuid>.jpg. The
 * storage policies (052) refuse any other folder.
 */
export async function uploadPhoto(prepared) {
  const { data } = await supabase.auth.getSession()
  const uid = data?.session?.user?.id
  if (!uid) throw new Error('not signed in')
  const d = new Date()
  const path = `${uid}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, base64ToBlob(prepared.base64, 'image/jpeg'), { contentType: 'image/jpeg', upsert: false })
  if (error) throw new Error(/bucket not found/i.test(error.message) ? 'run supabase/migrations/052_diet_photos.sql to store photos' : error.message)
  return path
}

/**
 * Ask diet-photo to read the photo; it logs and seals the meal on success.
 * Never throws. `outcome` (src/lib/diet/photoAttempt.js analyzeOutcome)
 * says what the answer proves: a dropped connection is 'unknown', not
 * "nothing was logged", because the function may have finished anyway.
 */
export async function analyzePhoto({ path, small, note = '' }) {
  const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
  let res
  try {
    res = await supabase.functions.invoke('diet-photo', { body: { action: 'analyze', photo_path: path, small_image: small, note, localTime } })
  } catch (err) {
    res = { data: null, error: err }
  }
  const { data, error } = res
  const outcome = analyzeOutcome({ data, error })
  if (error) {
    const status = error.context?.status
    return { ok: false, outcome, reason: status === 404 ? 'the diet-photo function is not deployed yet' : error.message || 'could not reach the photo service' }
  }
  return data?.ok ? { ...data, outcome } : { ok: false, outcome, reason: data?.reason || 'the photo service gave no answer', models: data?.models }
}

/**
 * The meal diet-photo logged for this photo, or null: looked up by the
 * client id it logs under (photo-<file name>), in the folder owner's rows
 * only, and checked to be this photo's meal (isAttemptMeal), so another
 * attempt's meal is never taken for this one. Throws when it cannot ask.
 */
export async function findPhotoMeal(path) {
  const owner = photoOwner(path)
  const clientId = photoClientId(path)
  if (!owner || !clientId) return null
  const { data, error } = await supabase
    .from('meal_logs')
    .select(`${MEAL_LOG_COLUMNS}, meal_items(${MEAL_ITEM_COLUMNS})`)
    .eq('user_id', owner)
    .eq('client_id', clientId)
    .eq('source', 'photo')
    .maybeSingle()
  if (error) throw new Error(error.message || 'could not check the log')
  return isAttemptMeal(data, path) ? data : null
}

// Photos whose read was sent and not yet settled, kept on this phone so a
// read the sheet never saw finish (closed with the X, app killed, signal
// lost) is settled the next time Diet opens. Not a queue: nothing here is
// ever sent again; it only says which meals to look up. Storage can be
// missing or refuse (private window), so every access is guarded.
const ATTEMPTS_KEY = 'jare.diet.photoReads'
const inFlight = new Set()

function readAttempts() {
  try {
    return JSON.parse(localStorage.getItem(ATTEMPTS_KEY) || '[]')
  } catch {
    return []
  }
}

function writeAttempts(list) {
  try {
    if (list.length) localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(list))
    else localStorage.removeItem(ATTEMPTS_KEY)
  } catch {
    // Without storage, a read that is abandoned is settled only by its own sheet.
  }
}

/** Mark a photo as being read, before diet-photo is asked. */
export function beginPhotoRead(path, startedAt = Date.now()) {
  inFlight.add(path)
  writeAttempts(rememberAttempt(readAttempts(), path, startedAt))
}

/**
 * Settle a photo after its read (or on a later open): look the meal up
 * before anything is deleted, never delete the photo of a logged meal, and
 * keep an unsettled photo until the function cannot still be running.
 */
export async function settlePhoto({ path, startedAt, outcome, mealId = null, reason = null }) {
  const settled = await settlePhotoAttempt({
    path,
    startedAt,
    outcome,
    mealId,
    reason,
    find: findPhotoMeal,
    discardPhoto: (p) => discardPhotoMeal({ photo_path: p }).catch(() => {}),
  })
  inFlight.delete(path)
  if (settled.state !== 'unknown') writeAttempts(forgetAttempt(readAttempts(), path))
  return settled
}

/**
 * What a logged photo meal may still be missing when the sheet never saw
 * the answer: the photo path (diet-photo stores it just after logging) and
 * the verdict (written by diet-photo since Dec 2026; a meal logged by an
 * older deploy has none). Both change no calorie, so 054 lets the owner's
 * role write them. Then the coach, in the background.
 */
export async function afterPhotoLogged({ path, meal = null, settings, coach = false }) {
  const row = meal ?? (await findPhotoMeal(path).catch(() => null))
  if (!row) return null
  const patch = {}
  if (!row.photo_path) patch.photo_path = path
  if (!row.verdict) {
    const day = await loadDay(row.eaten_on).catch(() => [])
    Object.assign(patch, verdictPatch(row, day, settings) || {})
  }
  if (Object.keys(patch).length) await supabase.from('meal_logs').update(patch).eq('id', row.id)
  if (coach) coachMeal(row.id)
  return { ...row, ...patch }
}

/**
 * Settle every photo read this phone sent and never saw the end of (not one
 * still in flight on this page). Returns the meals that turned out to be
 * logged, each finished with afterPhotoLogged.
 */
let recovering = null
export function recoverPhotoReads(opts = {}) {
  // One pass at a time: the Diet page, the Daily HQ card and a return to the
  // app can all ask at once, and each found meal must be finished once.
  if (!recovering) recovering = recoverOnce(opts).finally(() => (recovering = null))
  return recovering
}

async function recoverOnce({ settings, coach = false }) {
  const found = []
  for (const a of readAttempts()) {
    if (inFlight.has(a.path)) continue
    const settled = await settlePhoto({ path: a.path, startedAt: a.startedAt, outcome: 'unknown' })
    if (settled.state === 'logged') found.push(await afterPhotoLogged({ path: a.path, meal: settled.meal, settings, coach }))
  }
  return found.filter(Boolean)
}

/**
 * Accept a photo meal as the model read it. Since 054 a photo meal is final:
 * diet-photo seals it itself, and this is only for a meal the old flow left
 * at 'auto'. It changes the status and nothing else; the items stay exactly
 * as the model read them (the database refuses anything more).
 */
export async function acceptPhotoMeal(mealId) {
  const { data, error } = await supabase
    .from('meal_logs')
    .update({ status: 'confirmed', needs_review: false })
    .eq('id', mealId)
    .select('id, status, kcal, protein_g')
    .maybeSingle()
  if (error) throw error
  return data
}

/** Whether the owner may still delete or change this meal (054: not a sealed photo meal). */
export function isSealedPhotoMeal(meal) {
  return meal?.source === 'photo' && meal?.status !== 'auto'
}

/**
 * Throw away the photo of a reading that logged nothing (no food, or no
 * model answered). A logged photo meal cannot be deleted (054); the id
 * path is kept for a meal the old flow left at 'auto'. Since Dec 2026 the
 * photo flow calls this only through settlePhoto, after the meal was looked
 * up and not found.
 */
export async function discardPhotoMeal({ id, photo_path }) {
  if (id) {
    const { error } = await supabase.from('meal_logs').delete().eq('id', id)
    if (error) throw error
  }
  if (photo_path) await supabase.storage.from(PHOTO_BUCKET).remove([photo_path])
}

/**
 * A stored photo as a blob: URL for an <img>. Downloaded through the
 * authenticated Storage API rather than a signed URL, because the CSP's
 * img-src allows blob: but not the Supabase host; connect-src already
 * allows it.
 */
export async function photoUrl(path) {
  const { data, error } = await supabase.storage.from(PHOTO_BUCKET).download(path)
  if (error || !data) return null
  return URL.createObjectURL(data)
}

/** Each model's answer for a photo meal, without the answers themselves. */
export async function loadEstimates(mealId) {
  const { data } = await supabase.from('meal_estimates').select('model_key, model_id, status, reason, latency_ms, attempts').eq('meal_id', mealId)
  return data || []
}

// ── Phase 4: the coach and the target review ─────────────────────────────

/**
 * Ask the coach for a meal's verdict (diet-coach, action verdict). Called
 * after a meal from a note, a voice note or a photo is confirmed, and not
 * awaited: the meal is already logged with the verdict computed in code,
 * and the coach's reason replaces it when it arrives (realtime refreshes
 * the screen). A failure leaves the code verdict, which is the point.
 */
export async function coachMeal(mealId) {
  try {
    const { data } = await supabase.functions.invoke('diet-coach', { body: { action: 'verdict', meal_id: mealId } })
    return data ?? null
  } catch {
    return null
  }
}

/** "What should I eat next?" (diet-coach, action next). */
export async function askWhatNext() {
  const { data, error } = await supabase.functions.invoke('diet-coach', { body: { action: 'next' } })
  if (error) {
    const status = error.context?.status
    return { ok: false, reason: status === 404 ? 'the diet-coach function is not deployed yet' : error.message || 'could not reach the coach' }
  }
  return data?.ok ? data : { ok: false, reason: data?.reason || 'the coach gave no answer' }
}

/** The newest weigh-in, for the 14-day target review. */
export async function loadLatestWeight() {
  const { data } = await supabase.from('weight_logs').select('weight_kg, logged_at').order('logged_at', { ascending: false }).limit(1).maybeSingle()
  return data ?? null
}

/**
 * The owner's answer to a target review. Accepting moves the target and
 * the weight it was set at (target.js measures the next gap from it);
 * keeping the current target only records that the review happened, so
 * the next one is in 14 days.
 */
export async function decideTarget(proposal, accept) {
  const row = accept
    ? { kcal_target: proposal.kcal_target, weight_kg: proposal.weight_kg, target_reviewed_at: new Date().toISOString(), pending_target: null }
    : { target_reviewed_at: new Date().toISOString(), pending_target: null }
  const { error } = await supabase.from('diet_settings').update({ ...row, updated_at: new Date().toISOString() }).not('id', 'is', null)
  if (error) throw error
}
