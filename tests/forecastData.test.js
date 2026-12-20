import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { FORECAST_PAGE_SIZE, FORECAST_MAX_PAGES, forecastColumns, loadForecastInputs, saveExpectedIncome } from '../src/lib/forecastData.js'
import { setSchemaCapabilities, resetSchemaCapabilities } from '../src/lib/schema.js'
import { addDays } from '../src/lib/dayMath.js'
import { EXPECTED_INCOME_KEY, LOOKBACK_DAYS, SNAPSHOT_LOOKBACK_DAYS } from '../src/lib/forecast.js'

/**
 * The forecast's reads against a small fake client. Each `from(table)` call
 * records its chain of builder calls; awaiting the chain asks `serve` for the
 * answer. Transactions are served as pages out of a newest-first list, the
 * way PostgREST answers `.order(...desc).range(from, to)`.
 */
const TODAY = '2026-12-18'

function fakeClient({ rows = [], serve = {} } = {}) {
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
    return { data: [], error: null }
  }
  return {
    log,
    from(table) {
      const calls = []
      log.push({ table, calls })
      const builder = {}
      for (const m of ['select', 'gte', 'lte', 'eq', 'in', 'not', 'order', 'range', 'maybeSingle', 'update', 'insert', 'delete']) {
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
/** The paged ledger reads (the debt-linked read goes to the same table, unpaged). */
const pagesOf = (client) => reads(client, 'transactions').filter((r) => call(r, 'range').length)

/** `n` rows, several per day, counting back from today. */
function makeRows(n, perDay = 40) {
  return Array.from({ length: n }, (_, k) => ({
    id: `t${String(k).padStart(5, '0')}`,
    type: 'debit',
    amount: 100 + k,
    transaction_date: addDays(TODAY, -Math.floor(k / perDay)),
  }))
}

let warn
beforeEach(() => {
  resetSchemaCapabilities()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  resetSchemaCapabilities()
  warn.mockRestore()
})

describe('forecastColumns', () => {
  it('asks for created_at and the gated columns only when they exist', () => {
    const cols = forecastColumns()
    for (const c of ['id', 'type', 'amount', 'category', 'wallet_id', 'transaction_date', 'created_at', 'recipient', 'description', 'confidence', 'reviewed', 'voided', 'debt_id']) {
      expect(cols.split(', ')).toContain(c)
    }
    setSchemaCapabilities(['transactions.voided', 'transactions.debt_id'])
    expect(forecastColumns().split(', ')).not.toContain('voided')
    expect(forecastColumns().split(', ')).not.toContain('debt_id')
    expect(forecastColumns().split(', ')).toContain('created_at')
  })
})

describe('loadForecastInputs: transactions', () => {
  it('reads pages of 1000 newest first and stops on a short page', async () => {
    const client = fakeClient({ rows: makeRows(2500) })
    const out = await loadForecastInputs(client, { today: TODAY })
    const pages = pagesOf(client)
    expect(pages).toHaveLength(3)
    expect(pages.map((p) => call(p, 'range')[0])).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ])
    expect(FORECAST_PAGE_SIZE).toBe(1000)
    expect(out.transactions).toHaveLength(2500)
    expect(out.truncated).toBe(false)
    expect(out.coveredFrom).toBeNull()
  })

  it('stops after one page when the first is short, and when a page is exactly empty', async () => {
    const short = fakeClient({ rows: makeRows(10) })
    await loadForecastInputs(short, { today: TODAY })
    expect(pagesOf(short)).toHaveLength(1)
    const even = fakeClient({ rows: makeRows(1000) })
    const out = await loadForecastInputs(even, { today: TODAY })
    expect(pagesOf(even)).toHaveLength(2)
    expect(out.transactions).toHaveLength(1000)
  })

  it('returns the rows ascending by date then id, de-duplicated', async () => {
    const rows = makeRows(30, 3)
    const dupe = { ...rows[0] }
    const client = fakeClient({
      serve: { transactions: () => ({ data: [...rows, dupe], error: null }) },
    })
    const out = await loadForecastInputs(client, { today: TODAY })
    expect(out.transactions).toHaveLength(30)
    const keys = out.transactions.map((r) => `${r.transaction_date}|${r.id}`)
    expect(keys).toEqual([...keys].sort())
  })

  it('with 8,001 rows keeps the newest 8,000 and says where the read stopped', async () => {
    const rows = makeRows(8001)
    const client = fakeClient({ rows })
    const out = await loadForecastInputs(client, { today: TODAY })
    expect(FORECAST_MAX_PAGES).toBe(8)
    expect(pagesOf(client)).toHaveLength(8)
    expect(out.transactions).toHaveLength(8000)
    expect(out.transactions.map((r) => r.id)).not.toContain('t08000')
    expect(out.truncated).toBe(true)
    expect(out.coveredFrom).toBe(out.transactions[0].transaction_date)
    expect(out.coveredFrom).toBe(addDays(TODAY, -199))
  })

  it('orders by date then id, both descending, from the lookback start, without voided rows', async () => {
    const client = fakeClient({ rows: makeRows(5) })
    await loadForecastInputs(client, { today: TODAY })
    const [first] = pagesOf(client)
    expect(call(first, 'order')).toEqual([
      ['transaction_date', { ascending: false }],
      ['id', { ascending: false }],
    ])
    expect(call(first, 'gte')).toEqual([['transaction_date', addDays(TODAY, -LOOKBACK_DAYS)]])
    expect(call(first, 'eq')).toEqual([['voided', false]])
    expect(call(first, 'select')[0][0]).toContain('created_at')
  })

  it('omits voided, debt_id and the linked-rows read when the schema lacks them', async () => {
    setSchemaCapabilities(['transactions.voided', 'transactions.debt_id'])
    const client = fakeClient({ rows: makeRows(5) })
    const out = await loadForecastInputs(client, { today: TODAY })
    const tx = reads(client, 'transactions')
    expect(tx).toHaveLength(1)
    const select = call(tx[0], 'select')[0][0]
    expect(select).not.toContain('voided')
    expect(select).not.toContain('debt_id')
    expect(call(tx[0], 'eq')).toEqual([])
    expect(out.linkedRows).toEqual([])
  })

  it('reads the debt-linked rows when debt_id exists', async () => {
    const linked = [{ id: 'l1', debt_id: 'd1', type: 'debit', amount: 20000, voided: false }]
    const client = fakeClient({
      rows: makeRows(5),
      serve: {
        transactions: (calls) => {
          if (calls.some((c) => c[0] === 'not')) return { data: linked, error: null }
          return { data: makeRows(5), error: null }
        },
      },
    })
    const out = await loadForecastInputs(client, { today: TODAY })
    const linkRead = reads(client, 'transactions').find((r) => call(r, 'not').length)
    expect(call(linkRead, 'select')[0][0]).toBe('id, debt_id, type, amount, voided')
    expect(call(linkRead, 'not')).toEqual([['debt_id', 'is', null]])
    expect(out.linkedRows).toEqual(linked)
  })

  it('throws when the transactions read fails', async () => {
    const client = fakeClient({ serve: { transactions: () => ({ data: null, error: { message: 'boom' } }) } })
    await expect(loadForecastInputs(client, { today: TODAY })).rejects.toBeTruthy()
  })
})

describe('loadForecastInputs: soft reads', () => {
  it('reads snapshots with created_at from the snapshot lookback, in date order', async () => {
    const snaps = [{ snapshot_date: '2026-12-17', total_balance: 1, by_wallet: { a: 1 }, created_at: '2026-12-18T10:00:00Z' }]
    const client = fakeClient({ serve: { wallet_snapshots: () => ({ data: snaps, error: null }) } })
    const out = await loadForecastInputs(client, { today: TODAY })
    const [read] = reads(client, 'wallet_snapshots')
    expect(call(read, 'select')[0][0]).toBe('snapshot_date, total_balance, by_wallet, created_at')
    expect(call(read, 'gte')).toEqual([['snapshot_date', addDays(TODAY, -SNAPSHOT_LOOKBACK_DAYS)]])
    expect(call(read, 'order')[0][0]).toBe('snapshot_date')
    expect(out.snapshots).toEqual(snaps)
  })

  it('skips snapshots when wallet_snapshots.total_balance is missing', async () => {
    setSchemaCapabilities(['wallet_snapshots.total_balance'])
    const client = fakeClient()
    const out = await loadForecastInputs(client, { today: TODAY })
    expect(reads(client, 'wallet_snapshots')).toHaveLength(0)
    expect(out.snapshots).toEqual([])
  })

  it('reads open debts with select *', async () => {
    const debts = [{ id: 'd1', settled: false }]
    const client = fakeClient({ serve: { debts: () => ({ data: debts, error: null }) } })
    const out = await loadForecastInputs(client, { today: TODAY })
    const [read] = reads(client, 'debts')
    expect(call(read, 'select')).toEqual([['*']])
    expect(call(read, 'eq')).toEqual([['settled', false]])
    expect(out.debts).toEqual(debts)
  })

  it('reads current save goals, active only, and none before the goal metric exists', async () => {
    const client = fakeClient({ serve: { goals: () => ({ data: [{ id: 'g1' }], error: null }) } })
    const out = await loadForecastInputs(client, { today: TODAY })
    const [read] = reads(client, 'goals')
    expect(call(read, 'eq')).toEqual([
      ['metric', 'save_at_least'],
      ['plan_status', 'active'],
    ])
    expect(call(read, 'in')).toEqual([['period', ['daily', 'weekly', 'monthly']]])
    // 18 Dec 2026 is a Friday: the week started on Monday 14 Dec, the month on the 1st.
    expect(call(read, 'gte')).toEqual([['target_date', '2026-12-01']])
    expect(out.goals).toEqual([{ id: 'g1' }])

    setSchemaCapabilities(['goals.metric'])
    const old = fakeClient()
    expect((await loadForecastInputs(old, { today: TODAY })).goals).toEqual([])
    expect(reads(old, 'goals')).toHaveLength(0)
  })

  it('takes the start of the week when it falls in the previous month', async () => {
    const client = fakeClient()
    await loadForecastInputs(client, { today: '2027-01-02' })
    const [read] = reads(client, 'goals')
    expect(call(read, 'gte')).toEqual([['target_date', '2026-12-28']])
  })

  it('parses the pinned income', async () => {
    const value = JSON.stringify({ v: 1, date: '2026-12-27', amount: 420000, repeat: 'monthly' })
    const client = fakeClient({ serve: { user_settings: () => ({ data: { key: EXPECTED_INCOME_KEY, value }, error: null }) } })
    const out = await loadForecastInputs(client, { today: TODAY })
    const [read] = reads(client, 'user_settings')
    expect(call(read, 'eq')).toEqual([['key', EXPECTED_INCOME_KEY]])
    expect(call(read, 'maybeSingle')).toHaveLength(1)
    expect(out.expectedIncome).toEqual({ date: '2026-12-27', amount: 420000, repeat: 'monthly' })
  })

  it('a missing or unreadable pin is no pin', async () => {
    expect((await loadForecastInputs(fakeClient({ serve: { user_settings: () => ({ data: null, error: null }) } }), { today: TODAY })).expectedIncome).toBeNull()
    expect((await loadForecastInputs(fakeClient({ serve: { user_settings: () => ({ data: { value: '{oops' }, error: null }) } }), { today: TODAY })).expectedIncome).toBeNull()
  })

  it('a failed debts, goals, snapshots or settings read yields the empty value and does not throw', async () => {
    const fail = () => ({ data: null, error: { message: 'nope' } })
    const client = fakeClient({
      rows: makeRows(3),
      serve: {
        debts: fail,
        goals: fail,
        wallet_snapshots: fail,
        user_settings: fail,
        transactions: (calls) => (calls.some((c) => c[0] === 'not') ? fail() : { data: makeRows(3), error: null }),
      },
    })
    const out = await loadForecastInputs(client, { today: TODAY })
    expect(out).toMatchObject({ debts: [], goals: [], snapshots: [], linkedRows: [], expectedIncome: null })
    expect(out.transactions).toHaveLength(3)
    expect(warn).toHaveBeenCalled()
  })

  it('a read that throws instead of answering is soft too', async () => {
    const client = fakeClient({
      serve: {
        debts: () => {
          throw new Error('network')
        },
      },
    })
    const out = await loadForecastInputs(client, { today: TODAY })
    expect(out.debts).toEqual([])
  })
})

describe('saveExpectedIncome', () => {
  const PIN = { date: '2026-12-27', amount: 420000, repeat: 'monthly' }

  it('updates the existing row', async () => {
    const client = fakeClient({
      serve: {
        user_settings: (calls) => (calls.some((c) => c[0] === 'maybeSingle') ? { data: { id: 7 }, error: null } : { data: null, error: null }),
      },
    })
    await saveExpectedIncome(client, PIN)
    const write = reads(client, 'user_settings').find((r) => call(r, 'update').length)
    const [payload] = call(write, 'update')[0]
    expect(JSON.parse(payload.value)).toEqual({ v: 1, ...PIN })
    expect(typeof payload.updated_at).toBe('string')
    expect(call(write, 'eq')).toEqual([['id', 7]])
    expect(reads(client, 'user_settings').some((r) => call(r, 'insert').length)).toBe(false)
  })

  it('inserts when there is no row', async () => {
    const client = fakeClient({ serve: { user_settings: () => ({ data: null, error: null }) } })
    await saveExpectedIncome(client, PIN)
    const write = reads(client, 'user_settings').find((r) => call(r, 'insert').length)
    const [payload] = call(write, 'insert')[0]
    expect(payload.key).toBe(EXPECTED_INCOME_KEY)
    expect(JSON.parse(payload.value)).toEqual({ v: 1, ...PIN })
  })

  it('deletes the row on null', async () => {
    const client = fakeClient()
    await saveExpectedIncome(client, null)
    const [write] = reads(client, 'user_settings')
    expect(call(write, 'delete')).toHaveLength(1)
    expect(call(write, 'eq')).toEqual([['key', EXPECTED_INCOME_KEY]])
  })

  it('throws on error', async () => {
    const client = fakeClient({
      serve: {
        user_settings: (calls) => (calls.some((c) => c[0] === 'maybeSingle') ? { data: null, error: null } : { data: null, error: { message: 'denied' } }),
      },
    })
    await expect(saveExpectedIncome(client, PIN)).rejects.toBeTruthy()
    await expect(saveExpectedIncome(fakeClient({ serve: { user_settings: () => ({ data: null, error: { message: 'x' } }) } }), null)).rejects.toBeTruthy()
  })
})
