import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * logMeal (src/components/diet/api.js) against a fake Supabase client: the
 * caller's client id is what reaches log_diet_meal, on every retry, so a
 * retry after a lost reply cannot log the meal twice (048/051:
 * on conflict (user_id, client_id) do nothing, then return the first row).
 */
const h = vi.hoisted(() => ({ rpc: null, calls: [] }))

vi.mock('../src/lib/supabase.js', () => ({
  supabase: {
    rpc: (name, args) => {
      h.calls.push({ name, args })
      return Promise.resolve(h.rpc(h.calls.length))
    },
  },
}))

import { logMeal } from '../src/components/diet/api.js'

const items = [{ name: 'Beans', grams: 300, kcal: 400, protein_g: 20, carbs_g: 60, fat_g: 8 }]
const settings = { kcal_target: 2000 }
const offline = { data: null, error: { message: 'TypeError: Failed to fetch', code: '', details: '', hint: '' }, status: 0 }
const sleep = () => Promise.resolve()

beforeEach(() => {
  h.calls = []
})

describe('logMeal', () => {
  it('sends the caller\'s client id', async () => {
    h.rpc = () => ({ data: { inserted: true, id: 'm1', kcal: 400 }, error: null, status: 200 })
    const res = await logMeal({ items, slot: 'lunch', source: 'saved', settings, clientId: 'attempt-1', sleep })
    expect(h.calls[0].args.p_client_id).toBe('attempt-1')
    expect(res).toMatchObject({ id: 'm1', kcal: 400, clientId: 'attempt-1', duplicate: false })
  })

  it('dropped connection: retries with the same client id and reports each retry', async () => {
    h.rpc = (n) => (n === 1 ? offline : { data: { inserted: true, id: 'm1', kcal: 400 }, error: null, status: 200 })
    const onRetry = vi.fn()
    const res = await logMeal({ items, slot: 'lunch', source: 'saved', settings, clientId: 'attempt-1', onRetry, sleep })
    expect(h.calls.map((c) => c.args.p_client_id)).toEqual(['attempt-1', 'attempt-1'])
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ attempt: 2, of: 3 }))
    expect(res.id).toBe('m1')
  })

  it('the first try landed but its reply was lost: the retry gets the same meal back, marked duplicate', async () => {
    h.rpc = (n) => (n === 1 ? offline : { data: { inserted: false, id: 'm1', kcal: 400, reason: 'duplicate' }, error: null, status: 200 })
    const res = await logMeal({ items, slot: 'lunch', source: 'saved', settings, clientId: 'attempt-1', sleep })
    expect(res).toMatchObject({ id: 'm1', duplicate: true })
  })

  it('gives up after three tries with an error that says why', async () => {
    h.rpc = () => offline
    await expect(logMeal({ items, slot: 'lunch', source: 'saved', settings, clientId: 'attempt-1', sleep })).rejects.toThrow(/Failed to fetch/)
    expect(h.calls).toHaveLength(3)
  })

  it('does not retry a refusal from the database', async () => {
    h.rpc = () => ({ data: null, error: { message: 'a meal needs at least one item', code: 'P0001' }, status: 400 })
    await expect(logMeal({ items, slot: 'lunch', source: 'saved', settings, clientId: 'attempt-1', sleep })).rejects.toThrow(/at least one item/)
    expect(h.calls).toHaveLength(1)
  })

  it('a caller that holds no id still gets one id for all its retries', async () => {
    h.rpc = (n) => (n < 3 ? offline : { data: { inserted: true, id: 'm1', kcal: 400 }, error: null, status: 200 })
    await logMeal({ items, slot: 'lunch', source: 'manual', settings, sleep })
    const ids = h.calls.map((c) => c.args.p_client_id)
    expect(new Set(ids).size).toBe(1)
    expect(ids[0]).toBeTruthy()
  })
})
