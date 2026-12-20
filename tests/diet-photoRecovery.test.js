import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * The photo reads this phone never saw finish (the sheet closed with the
 * X, the app killed mid-read, the answer lost), settled on the next open by
 * recoverPhotoReads (src/components/diet/api.js), against a fake Supabase
 * client and a fake localStorage.
 */
const h = vi.hoisted(() => ({ meals: [], lookupError: null, queries: [], updates: [], removed: [], invoked: [] }))

vi.mock('../src/lib/supabase.js', () => {
  const from = (table) => {
    const q = { table, filters: {}, op: 'select', value: null }
    const chain = {
      select: () => chain,
      order: () => chain,
      eq: (k, v) => ((q.filters[k] = v), chain),
      update: (value) => ((q.op = 'update'), (q.value = value), chain),
      maybeSingle: () => {
        h.queries.push(q)
        if (h.lookupError) return Promise.resolve({ data: null, error: h.lookupError })
        const row = h.meals.find((m) => Object.entries(q.filters).every(([k, v]) => m[k] === v)) ?? null
        return Promise.resolve({ data: row, error: null })
      },
      then: (ok, bad) => {
        if (q.op === 'update') h.updates.push(q)
        const rows = table === 'meal_logs' ? h.meals.filter((m) => Object.entries(q.filters).every(([k, v]) => m[k] === v)) : []
        return Promise.resolve({ data: q.op === 'update' ? null : rows, error: null }).then(ok, bad)
      },
    }
    return chain
  }
  return {
    supabase: {
      from,
      storage: { from: () => ({ remove: (paths) => (h.removed.push(...paths), Promise.resolve({ data: null, error: null })) }) },
      functions: { invoke: (name, opts) => (h.invoked.push({ name, body: opts.body }), Promise.resolve({ data: { ok: true }, error: null })) },
    },
  }
})

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
}

const { recoverPhotoReads, beginPhotoRead, settlePhoto } = await import('../src/components/diet/api.js')

const OWNER = '11111111-1111-4111-8111-111111111111'
const FILE = '0b6c2d8e-6a5d-4c3e-9a8b-1f2e3d4c5b6a.jpg'
const PATH = `${OWNER}/2026/12/${FILE}`
const KEY = 'jare.diet.photoReads'
const settings = { kcal_target: 2000 }

const remembered = () => JSON.parse(store.get(KEY) || '[]')
const meal = (over = {}) => ({ id: 'meal-1', user_id: OWNER, client_id: `photo-${FILE}`, source: 'photo', status: 'confirmed', photo_path: PATH, eaten_on: '2026-12-20', meal_slot: 'lunch', kcal: 640, protein_g: 30, verdict: null, reason: null, ...over })

beforeEach(() => {
  Object.assign(h, { meals: [], lookupError: null, queries: [], updates: [], removed: [], invoked: [] })
  store.clear()
})

describe('recoverPhotoReads', () => {
  it('app killed mid-read, meal logged: found, given its verdict and the coach, the photo kept, the read forgotten', async () => {
    store.set(KEY, JSON.stringify([{ path: PATH, startedAt: Date.now() - 60_000 }]))
    h.meals = [meal()]
    const found = await recoverPhotoReads({ settings, coach: true })
    expect(found.map((m) => m.id)).toEqual(['meal-1'])
    expect(found[0].verdict).toBe('fits')
    const upd = h.updates.find((u) => u.table === 'meal_logs')
    expect(upd.value).toMatchObject({ verdict: 'fits' })
    expect(upd.filters).toEqual({ id: 'meal-1' })
    expect(h.invoked).toEqual([{ name: 'diet-coach', body: { action: 'verdict', meal_id: 'meal-1' } }])
    expect(h.removed).toEqual([])
    expect(remembered()).toEqual([])
  })

  it('looks the meal up in the owner\'s rows, by this photo\'s client id', async () => {
    store.set(KEY, JSON.stringify([{ path: PATH, startedAt: Date.now() }]))
    await recoverPhotoReads({ settings })
    expect(h.queries[0].filters).toEqual({ user_id: OWNER, client_id: `photo-${FILE}`, source: 'photo' })
  })

  it('a meal the server already gave a verdict is left as it is', async () => {
    store.set(KEY, JSON.stringify([{ path: PATH, startedAt: Date.now() - 60_000 }]))
    h.meals = [meal({ verdict: 'tight', reason: 'r' })]
    await recoverPhotoReads({ settings })
    expect(h.updates).toEqual([])
  })

  it('a read that may still be running: nothing deleted, still remembered', async () => {
    store.set(KEY, JSON.stringify([{ path: PATH, startedAt: Date.now() - 30_000 }]))
    expect(await recoverPhotoReads({ settings })).toEqual([])
    expect(h.removed).toEqual([])
    expect(remembered()).toHaveLength(1)
  })

  it('no signal for the lookup either: nothing deleted, still remembered', async () => {
    store.set(KEY, JSON.stringify([{ path: PATH, startedAt: Date.now() - 3600_000 }]))
    h.lookupError = { message: 'TypeError: Failed to fetch' }
    await recoverPhotoReads({ settings })
    expect(h.removed).toEqual([])
    expect(remembered()).toHaveLength(1)
  })

  it('a read long finished that logged nothing: the photo goes and the read is forgotten', async () => {
    store.set(KEY, JSON.stringify([{ path: PATH, startedAt: Date.now() - 3600_000 }]))
    await recoverPhotoReads({ settings })
    expect(h.removed).toEqual([PATH])
    expect(remembered()).toEqual([])
  })

  it('does not touch a read the open sheet is still waiting on', async () => {
    beginPhotoRead(PATH, Date.now() - 3600_000)
    await recoverPhotoReads({ settings })
    expect(h.queries).toEqual([])
    expect(h.removed).toEqual([])
    // The sheet settles it itself when its answer comes.
    h.meals = [meal()]
    const settled = await settlePhoto({ path: PATH, startedAt: Date.now(), outcome: 'unknown' })
    expect(settled.state).toBe('logged')
    expect(remembered()).toEqual([])
  })

  it('survives a phone with no storage', async () => {
    const saved = globalThis.localStorage
    globalThis.localStorage = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => {} }
    try {
      expect(await recoverPhotoReads({ settings })).toEqual([])
      expect(() => beginPhotoRead(PATH)).not.toThrow()
    } finally {
      globalThis.localStorage = saved
    }
  })
})
