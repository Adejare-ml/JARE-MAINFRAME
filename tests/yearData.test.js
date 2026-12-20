import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { YEAR_PAGE_SIZE, YEAR_MAX_PAGES, yearColumns, loadYearInputs, loadYearRecapRow } from '../src/lib/yearData.js'
import { setSchemaCapabilities, resetSchemaCapabilities } from '../src/lib/schema.js'
import { addDays } from '../src/lib/dayMath.js'

/**
 * The year's reads against a fake client, in the shape tests/forecastData.test.js
 * uses: each `from(table)` records its builder calls, and transactions are
 * served newest first in the pages `.range()` asks for.
 */
const THROUGH = '2026-12-20'

function fakeClient({ rows = [], wallets = [], serve = {} } = {}) {
  const log = []
  const byNewest = [...rows].sort((a, b) =>
    a.transaction_date === b.transaction_date ? (a.id < b.id ? 1 : -1) : a.transaction_date < b.transaction_date ? 1 : -1,
  )
  function answer(table, calls) {
    if (serve[table]) return serve[table](calls)
    if (table === 'transactions') {
      const range = calls.find((c) => c[0] === 'range')
      const [from, to] = range ? range[1] : [0, byNewest.length - 1]
      return { data: byNewest.slice(from, to + 1), error: null }
    }
    if (table === 'wallets') return { data: wallets, error: null }
    return { data: null, error: null }
  }
  return {
    log,
    from(table) {
      const calls = []
      log.push({ table, calls })
      const builder = {}
      for (const m of ['select', 'gte', 'lte', 'eq', 'order', 'range', 'maybeSingle']) {
        builder[m] = (...args) => {
          calls.push([m, args])
          return builder
        }
      }
      builder.then = (resolve, reject) => Promise.resolve(answer(table, calls)).then(resolve, reject)
      return builder
    },
  }
}

const reads = (client, table) => client.log.filter((l) => l.table === table)
const call = (entry, method) => entry.calls.filter((c) => c[0] === method).map((c) => c[1])

function makeRows(n, perDay = 10) {
  return Array.from({ length: n }, (_, k) => ({
    id: `t${String(k).padStart(5, '0')}`,
    type: 'debit',
    amount: 100,
    category: 'Transport',
    wallet_id: 'gtb',
    transaction_date: addDays(THROUGH, -Math.floor(k / perDay)),
  }))
}

beforeEach(() => resetSchemaCapabilities())
afterEach(() => resetSchemaCapabilities())

describe('yearColumns', () => {
  it('asks only for what the year reads, voided only when the column exists', () => {
    expect(yearColumns().split(', ')).toEqual(['id', 'type', 'amount', 'category', 'wallet_id', 'transaction_date', 'recipient', 'description', 'voided'])
    setSchemaCapabilities(['transactions.voided'])
    expect(yearColumns().split(', ')).not.toContain('voided')
  })
})

describe('loadYearInputs', () => {
  it('reads from 14 days before 1 January to the last day, in pages of 1000, newest first', async () => {
    const client = fakeClient({ rows: makeRows(2500), wallets: [{ id: 'gtb', type: 'bank', is_active: true }] })
    const out = await loadYearInputs(client, { year: 2026, through: THROUGH })
    expect(YEAR_PAGE_SIZE).toBe(1000)
    const pages = reads(client, 'transactions')
    expect(pages).toHaveLength(3)
    expect(pages.map((p) => call(p, 'range')[0])).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
    expect(call(pages[0], 'gte')[0]).toEqual(['transaction_date', '2025-12-18'])
    expect(call(pages[0], 'lte')[0]).toEqual(['transaction_date', THROUGH])
    expect(call(pages[0], 'eq')).toContainEqual(['voided', false])
    expect(call(pages[0], 'order')).toEqual([['transaction_date', { ascending: false }], ['id', { ascending: false }]])
    expect(out.rows).toHaveLength(2500)
    expect(out.rows[0].transaction_date <= out.rows[2499].transaction_date).toBe(true)
    expect(out.truncated).toBe(false)
    expect(out.wallets).toEqual([{ id: 'gtb', type: 'bank', is_active: true }])
  })

  it('stops at the page cap and says how far back it reached', async () => {
    const client = fakeClient({ rows: makeRows(YEAR_PAGE_SIZE * YEAR_MAX_PAGES + 5, 100) })
    const out = await loadYearInputs(client, { year: 2026, through: THROUGH })
    expect(reads(client, 'transactions')).toHaveLength(YEAR_MAX_PAGES)
    expect(out.truncated).toBe(true)
    expect(out.coveredFrom).toBe(out.rows[0].transaction_date)
  })

  it('names the owner when asked, for the service-key script', async () => {
    const client = fakeClient({ rows: makeRows(3) })
    await loadYearInputs(client, { year: 2026, through: THROUGH, ownerId: 'owner-1' })
    expect(call(reads(client, 'transactions')[0], 'eq')).toContainEqual(['user_id', 'owner-1'])
    expect(call(reads(client, 'wallets')[0], 'eq')).toContainEqual(['user_id', 'owner-1'])
  })

  it('throws when the ledger cannot be read: a year without it would read as empty', async () => {
    const client = fakeClient({ serve: { transactions: () => ({ data: null, error: { message: 'boom' } }) } })
    await expect(loadYearInputs(client, { year: 2026, through: THROUGH })).rejects.toMatchObject({ message: 'boom' })
  })
})

describe('loadYearRecapRow', () => {
  it('reads the stored recap for the year when the table exists', async () => {
    const stored = { sentences: [{ sentence: 'x', cites: 'spent' }], model: 'nvidia', drafted_at: '2026-12-20T06:00:00Z' }
    const client = fakeClient({ serve: { year_recaps: () => ({ data: stored, error: null }) } })
    expect(await loadYearRecapRow(client, 2026)).toEqual(stored)
    expect(call(reads(client, 'year_recaps')[0], 'eq')).toContainEqual(['year', 2026])
  })

  it('reads nothing before 058, and a failed read as no recap', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setSchemaCapabilities(['year_recaps.year'])
    const client = fakeClient()
    expect(await loadYearRecapRow(client, 2026)).toBeNull()
    expect(reads(client, 'year_recaps')).toHaveLength(0)
    resetSchemaCapabilities()
    const failing = fakeClient({ serve: { year_recaps: () => ({ data: null, error: { message: 'nope' } }) } })
    expect(await loadYearRecapRow(failing, 2026)).toBeNull()
    warn.mockRestore()
  })
})
