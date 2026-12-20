import { describe, it, expect, vi } from 'vitest'
import {
  photoClientId,
  photoOwner,
  isAttemptMeal,
  analyzeOutcome,
  settlePhotoAttempt,
  rememberAttempt,
  forgetAttempt,
  verdictPatch,
  ATTEMPT_STALE_MS,
} from '../src/lib/diet/photoAttempt.js'

/**
 * A photo meal that cannot be lost or logged twice.
 *
 * diet-photo logs and seals the meal on the server (054), so whatever the
 * phone saw (a dropped connection, the sheet closed with the X, the app
 * killed) the meal may already exist. These tests pin the rule: look the
 * meal up by its client id before throwing anything away, and never delete
 * the photo of a logged meal.
 */

const OWNER = '11111111-1111-4111-8111-111111111111'
const FILE = '0b6c2d8e-6a5d-4c3e-9a8b-1f2e3d4c5b6a.jpg'
const PATH = `${OWNER}/2026/12/${FILE}`
const OTHER = `${OWNER}/2026/12/9f9f9f9f-6a5d-4c3e-9a8b-1f2e3d4c5b6a.jpg`

const logged = (over = {}) => ({ id: 'meal-1', client_id: `photo-${FILE}`, source: 'photo', status: 'confirmed', photo_path: PATH, kcal: 640, verdict: 'fits', ...over })

describe('the client id of a photo', () => {
  it('is photo-<file name>, the id diet-photo logs the meal under', () => {
    expect(photoClientId(PATH)).toBe(`photo-${FILE}`)
  })
  it('belongs to the folder owner', () => {
    expect(photoOwner(PATH)).toBe(OWNER)
    expect(photoOwner('not a path')).toBe(null)
  })
  it('has no id without a path', () => {
    expect(photoClientId('')).toBe(null)
    expect(photoClientId(null)).toBe(null)
  })
})

describe('isAttemptMeal: only this attempt\'s meal counts', () => {
  it('accepts the meal logged under this photo', () => {
    expect(isAttemptMeal(logged(), PATH)).toBe(true)
  })
  it('accepts it before diet-photo stored the photo path', () => {
    expect(isAttemptMeal(logged({ photo_path: null }), PATH)).toBe(true)
  })
  it('refuses another attempt\'s meal', () => {
    expect(isAttemptMeal(logged({ client_id: `photo-${OTHER.split('/').pop()}`, photo_path: OTHER }), PATH)).toBe(false)
  })
  it('refuses a row whose photo is another photo', () => {
    expect(isAttemptMeal(logged({ photo_path: OTHER }), PATH)).toBe(false)
  })
  it('refuses a meal that is not a photo meal, and nothing', () => {
    expect(isAttemptMeal(logged({ source: 'saved' }), PATH)).toBe(false)
    expect(isAttemptMeal(null, PATH)).toBe(false)
  })
})

describe('analyzeOutcome: what the answer from diet-photo proves', () => {
  it('a meal id means logged', () => {
    expect(analyzeOutcome({ data: { ok: true, meal_id: 'm', entry: {} }, error: null })).toBe('logged')
  })
  it('no food is a definite answer', () => {
    expect(analyzeOutcome({ data: { ok: true, no_food: true }, error: null })).toBe('nofood')
  })
  it('the function saying no is a definite failure', () => {
    expect(analyzeOutcome({ data: { ok: false, reason: 'no model could read the photo' }, error: null })).toBe('failed')
    expect(analyzeOutcome({ data: null, error: { message: 'x', context: { status: 403 } } })).toBe('failed')
    expect(analyzeOutcome({ data: null, error: { message: 'x', context: { status: 404 } } })).toBe('failed')
  })
  it('a dropped connection, a gateway timeout or the wall-clock limit proves nothing', () => {
    expect(analyzeOutcome({ data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send a request' } })).toBe('unknown')
    expect(analyzeOutcome({ data: null, error: { message: 'x', context: { status: 504 } } })).toBe('unknown')
    expect(analyzeOutcome({ data: null, error: { message: 'x', context: { status: 546 } } })).toBe('unknown')
    expect(analyzeOutcome({ data: null, error: null })).toBe('unknown')
    expect(analyzeOutcome(null)).toBe('unknown')
  })
})

describe('settlePhotoAttempt', () => {
  const T0 = Date.parse('2026-12-20T12:00:00Z')
  const deps = (over = {}) => ({
    path: PATH,
    startedAt: T0,
    now: () => T0 + 30_000,
    find: vi.fn(async () => null),
    discardPhoto: vi.fn(async () => {}),
    ...over,
  })

  it('a meal id from diet-photo is logged, with no lookup and nothing discarded', async () => {
    const d = deps({ outcome: 'logged', mealId: 'meal-1' })
    const r = await settlePhotoAttempt(d)
    expect(r).toMatchObject({ state: 'logged', mealId: 'meal-1' })
    expect(d.find).not.toHaveBeenCalled()
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('dropped connection after the meal was logged: found by its client id, shown as logged, the photo kept', async () => {
    const d = deps({ outcome: 'unknown', find: vi.fn(async () => logged()) })
    const r = await settlePhotoAttempt(d)
    expect(r).toMatchObject({ state: 'logged', mealId: 'meal-1' })
    expect(r.meal.id).toBe('meal-1')
    expect(d.find).toHaveBeenCalledWith(PATH)
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('dropped connection while the function may still be reading: the photo is kept and the answer is "not known yet"', async () => {
    const d = deps({ outcome: 'unknown' })
    const r = await settlePhotoAttempt(d)
    expect(r.state).toBe('unknown')
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('the lookup itself failing keeps the photo', async () => {
    const d = deps({ outcome: 'failed', find: vi.fn(async () => { throw new Error('TypeError: Failed to fetch') }) })
    const r = await settlePhotoAttempt(d)
    expect(r.state).toBe('unknown')
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('a definite failure is still checked before the photo is deleted', async () => {
    const d = deps({ outcome: 'failed', reason: 'no model could read the photo' })
    const r = await settlePhotoAttempt(d)
    expect(r).toMatchObject({ state: 'failed', reason: 'no model could read the photo' })
    expect(d.find).toHaveBeenCalledWith(PATH)
    expect(d.discardPhoto).toHaveBeenCalledWith(PATH)
  })

  it('a definite failure with a meal behind it (an earlier read of the same photo) is logged, not deleted', async () => {
    const d = deps({ outcome: 'failed', find: vi.fn(async () => logged()) })
    const r = await settlePhotoAttempt(d)
    expect(r.state).toBe('logged')
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('no food deletes the photo once the lookup finds nothing', async () => {
    const d = deps({ outcome: 'nofood' })
    expect((await settlePhotoAttempt(d)).state).toBe('nofood')
    expect(d.discardPhoto).toHaveBeenCalledWith(PATH)
  })

  it('another attempt\'s meal is not mistaken for this one', async () => {
    const d = deps({ outcome: 'unknown', find: vi.fn(async () => logged({ client_id: 'photo-other.jpg', photo_path: OTHER })) })
    const r = await settlePhotoAttempt(d)
    expect(r.state).toBe('unknown')
  })

  it('reopened later: the meal the closed sheet never saw is found', async () => {
    const d = deps({ outcome: 'unknown', now: () => T0 + 3 * 3600_000, find: vi.fn(async () => logged()) })
    expect((await settlePhotoAttempt(d)).state).toBe('logged')
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('reopened after the function can no longer be running, and nothing was logged: the photo goes', async () => {
    const d = deps({ outcome: 'unknown', now: () => T0 + ATTEMPT_STALE_MS + 1 })
    const r = await settlePhotoAttempt(d)
    expect(r.state).toBe('failed')
    expect(d.discardPhoto).toHaveBeenCalledWith(PATH)
  })

  it('reopened soon after: still waiting, nothing deleted', async () => {
    const d = deps({ outcome: 'unknown', now: () => T0 + ATTEMPT_STALE_MS - 1000 })
    expect((await settlePhotoAttempt(d)).state).toBe('unknown')
    expect(d.discardPhoto).not.toHaveBeenCalled()
  })

  it('outlives the longest read diet-photo can take (two 60 s tries per model)', () => {
    expect(ATTEMPT_STALE_MS).toBeGreaterThanOrEqual(5 * 60_000)
  })
})

describe('the list of photos still being read', () => {
  it('remembers a path once, with when it started', () => {
    let list = rememberAttempt([], PATH, 1000)
    list = rememberAttempt(list, PATH, 2000)
    expect(list).toEqual([{ path: PATH, startedAt: 1000 }])
  })
  it('forgets a path', () => {
    const list = rememberAttempt(rememberAttempt([], PATH, 1), OTHER, 2)
    expect(forgetAttempt(list, PATH)).toEqual([{ path: OTHER, startedAt: 2 }])
  })
  it('keeps at most ten, newest last', () => {
    let list = []
    for (let i = 0; i < 12; i++) list = rememberAttempt(list, `${OWNER}/2026/12/${String(i).padStart(8, '0')}-6a5d-4c3e-9a8b-1f2e3d4c5b6a.jpg`, i)
    expect(list).toHaveLength(10)
    expect(list[9].startedAt).toBe(11)
  })
  it('reads junk as an empty list', () => {
    expect(rememberAttempt('nonsense', PATH, 1)).toEqual([{ path: PATH, startedAt: 1 }])
    expect(forgetAttempt(null, PATH)).toEqual([])
  })
})

describe('verdictPatch: a recovered meal gets the verdict it missed', () => {
  const settings = { kcal_target: 2000, meal_split: { breakfast: 0.2, lunch: 0.35, dinner: 0.3, snacks: 0.15 } }
  it('computes it from the day\'s other meals, this one left out', () => {
    const meal = logged({ verdict: null, reason: null, meal_slot: 'lunch', kcal: 600 })
    const day = [{ id: 'b', meal_slot: 'breakfast', kcal: 400 }, meal]
    const p = verdictPatch(meal, day, settings)
    expect(p.verdict).toBe('fits')
    expect(p.reason).toMatch(/Leaves you 1,000 kcal/)
  })
  it('leaves a meal that already has one alone', () => {
    expect(verdictPatch(logged(), [], settings)).toBe(null)
  })
  it('has nothing to say without a target', () => {
    expect(verdictPatch(logged({ verdict: null, meal_slot: 'lunch' }), [], {})).toBe(null)
  })
})
