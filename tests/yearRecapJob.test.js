import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { draftYearRecap, YEAR_RECAP_MAX_TOKENS } from '../scripts/lib/yearRecapJob.mjs'
import { buildYearFacts } from '../src/lib/yearRecapPrompt.js'
import { yearRecap } from '../src/lib/yearRecap.js'
import { wallets, transactions, THROUGH } from './fixtures/yearFixture.js'

/**
 * scripts/year-recap.mjs's work, with the database, the model and the push
 * passed in. The point of these tests is the owner's rule for the job: no
 * model answering is not a failure. The numbers and a plain sentence are
 * stored either way.
 */
function fakeSupabase({ upsertError = null } = {}) {
  const writes = []
  const reads = []
  const client = {
    writes,
    reads,
    from(table) {
      const calls = []
      reads.push({ table, calls })
      const b = {}
      for (const m of ['select', 'gte', 'lte', 'eq', 'order', 'range']) {
        b[m] = (...args) => {
          calls.push([m, args])
          return b
        }
      }
      b.upsert = (row, options) => {
        writes.push({ table, row, options })
        return Promise.resolve({ error: upsertError })
      }
      b.then = (resolve, reject) => {
        let data = []
        if (table === 'wallets') data = wallets
        if (table === 'transactions') {
          const range = calls.find((c) => c[0] === 'range')?.[1] || [0, 999]
          const sorted = transactions.filter((t) => !t.voided && t.transaction_date <= THROUGH).sort((a, c) => (a.transaction_date < c.transaction_date ? 1 : -1))
          data = sorted.slice(range[0], range[1] + 1)
        }
        return Promise.resolve({ data, error: null }).then(resolve, reject)
      }
      return b
    },
  }
  return client
}

const quiet = { log: () => {}, warn: () => {} }
const facts = buildYearFacts(yearRecap({ wallets, rows: transactions, year: 2026, through: THROUGH }))

let warn
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())

describe('draftYearRecap', () => {
  it('stores the figures and the computed sentences when no model answers, and does not fail', async () => {
    const supabase = fakeSupabase()
    const push = vi.fn(async () => ({ sent: 1, gone: 0, failed: 0 }))
    const out = await draftYearRecap({ supabase, ownerId: 'owner', today: THROUGH, callModel: async () => null, push, ...quiet })
    expect(out.ok).toBe(true)
    expect(out.model).toBeNull()
    expect(out.year).toBe(2026)
    const [w] = supabase.writes
    expect(w.table).toBe('year_recaps')
    expect(w.options).toEqual({ onConflict: 'user_id,year' })
    expect(w.row).toMatchObject({ user_id: 'owner', year: 2026, through: THROUGH, model: null })
    expect(w.row.figures.spent).toBe(618000)
    expect(w.row.sentences.map((s) => s.cites)).toEqual(facts.map((f) => f.key))
    expect(push).toHaveBeenCalledTimes(1)
    expect(push.mock.calls[0][2].title).toBe('Your 2026 in review')
  })

  it('stores what the review kept from a model, and only that', async () => {
    const supabase = fakeSupabase()
    const model = vi.fn(async () => ({
      provider: 'nvidia',
      data: {
        sentences: [
          { sentence: 'You spent ₦618,000 this year, from 1 January to 20 December.', cites: 'spent' },
          { sentence: 'You spent ₦700,000 on rent.', cites: 'category:Rent' },
        ],
      },
    }))
    const out = await draftYearRecap({ supabase, ownerId: 'owner', today: THROUGH, callModel: model, push: async () => ({ sent: 0 }), ...quiet })
    expect(model.mock.calls[0][1].maxTokens).toBe(YEAR_RECAP_MAX_TOKENS)
    expect(out.model).toBe('nvidia')
    expect(supabase.writes[0].row.sentences).toEqual([{ sentence: 'You spent ₦618,000 this year, from 1 January to 20 December.', cites: 'spent' }])
    expect(out.rejected).toBe(1)
  })

  it('falls back to the computed sentences when the review keeps nothing', async () => {
    const supabase = fakeSupabase()
    const model = async () => ({ provider: 'ollama', data: { sentences: [{ sentence: 'You bought 3 houses.', cites: 'flat' }] } })
    const out = await draftYearRecap({ supabase, ownerId: 'owner', today: THROUGH, callModel: model, push: async () => ({ sent: 0 }), ...quiet })
    expect(out.model).toBeNull()
    expect(supabase.writes[0].row.sentences).toHaveLength(facts.length)
  })

  it('a model call that throws, or a push that fails, is not a failed run', async () => {
    const supabase = fakeSupabase()
    const out = await draftYearRecap({
      supabase,
      ownerId: 'owner',
      today: THROUGH,
      callModel: async () => {
        throw new Error('401 invalid key')
      },
      push: async () => {
        throw new Error('push service down')
      },
      ...quiet,
    })
    expect(out.ok).toBe(true)
    expect(out.push).toMatchObject({ failed: 1 })
    expect(supabase.writes).toHaveLength(1)
  })

  it('a dry run writes and sends nothing', async () => {
    const supabase = fakeSupabase()
    const push = vi.fn()
    await draftYearRecap({ supabase, ownerId: 'owner', today: THROUGH, callModel: async () => null, push, dryRun: true, ...quiet })
    expect(supabase.writes).toHaveLength(0)
    expect(push).not.toHaveBeenCalled()
  })

  it('a table that cannot be written is a failed run', async () => {
    const supabase = fakeSupabase({ upsertError: { message: 'relation "year_recaps" does not exist' } })
    await expect(draftYearRecap({ supabase, ownerId: 'owner', today: THROUGH, callModel: async () => null, push: async () => ({}), ...quiet })).rejects.toThrow(/year_recaps/)
  })

  it('recaps last year whole when run in January', async () => {
    const supabase = fakeSupabase()
    const out = await draftYearRecap({ supabase, ownerId: 'owner', today: '2027-01-04', callModel: async () => null, push: async () => ({}), ...quiet })
    expect(out.year).toBe(2026)
    expect(supabase.writes[0].row.through).toBe('2026-12-31')
  })
})
