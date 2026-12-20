import { describe, it, expect } from 'vitest'
import { runQuery, describeQueries, QUERY_NAMES, askContext } from '../src/lib/nlQuery.js'

/**
 * The gate between "a model wants an answer" and "code ran". Every test here
 * asks whether a call that should never execute actually didn't.
 */

const context = askContext({
  today: '2026-12-16',
  transactions: [
    { id: 't1', type: 'debit', amount: 8000, category: 'Transport', wallet_id: 'w1', transaction_date: '2026-12-03' },
    { id: 't2', type: 'debit', amount: 15000, category: 'Feeding / Groceries', wallet_id: 'w1', transaction_date: '2026-12-04' },
    { id: 't3', type: 'credit', amount: 150000, category: 'Salary', wallet_id: 'w1', transaction_date: '2026-12-01' },
    { id: 't4', type: 'credit', amount: 20000, category: 'Savings', wallet_id: 'w2', transaction_date: '2026-12-05' },
  ],
  goals: [
    { id: 'g1', period: 'monthly', target_date: '2026-12-01', metric: 'save_at_least', target_amount: 50000, metric_wallet_id: 'w2' },
  ],
  wallets: [{ id: 'w1', name: 'GTBank', type: 'bank', balance: 123456.78 }, { id: 'w2', name: 'PiggyVest', type: 'savings', balance: 20000 }],
  debts: [
    { id: 'd1', direction: 'i_owe', principal: 50000, amount_paid: 20000, settled: false, kind: 'loan' },
  ],
  linkedRows: [{ id: 'x', debt_id: 'd1', type: 'debit', amount: 5000 }],
  budgetTarget: 100000,
})

describe('runQuery — unknown or malformed calls', () => {
  it('refuses a function name not on the list', () => {
    const result = runQuery({ function: 'dropAllTables' }, context)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/not one of the questions this app can answer/)
  })

  it('refuses junk instead of a call', () => {
    for (const junk of [null, undefined, 'spendThisMonth', 42, [], { function: null }]) {
      const result = runQuery(junk, context)
      expect(result.ok).toBe(false)
    }
  })

  it('refuses a call missing a required argument', () => {
    const result = runQuery({ function: 'spendByCategory', args: {} }, context)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/missing required argument "category"/)
  })

  it('refuses a wrong-typed argument', () => {
    const result = runQuery({ function: 'spendByCategory', args: { category: 42 } }, context)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/"category" must be a string/)
  })

  it('refuses an argument the function never declared', () => {
    const result = runQuery({ function: 'spendThisMonth', args: { category: 'Transport' } }, context)
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/"category" is not a recognised argument/)
  })

  it('never runs the function when validation fails', () => {
    // If this ever ran, it would throw on the missing category rather than
    // return a validation error -- so a thrown error here would mean the
    // whitelist was bypassed, not enforced.
    expect(() => runQuery({ function: 'spendByCategory', args: {} }, context)).not.toThrow()
  })
})

describe('runQuery — real calls', () => {
  it('answers spendThisMonth from monthPosition, not a re-derived total', () => {
    const result = runQuery({ function: 'spendThisMonth' }, context)
    expect(result).toEqual({ ok: true, result: { spent: 23000 } })
  })

  it('answers spendByCategory case-insensitively', () => {
    const result = runQuery({ function: 'spendByCategory', args: { category: 'transport' } }, context)
    expect(result.ok).toBe(true)
    expect(result.result).toEqual({ category: 'transport', total: 8000 })
  })

  it('answers zero for a category with nothing spent, not an error', () => {
    const result = runQuery({ function: 'spendByCategory', args: { category: 'Rent' } }, context)
    expect(result).toEqual({ ok: true, result: { category: 'Rent', total: 0 } })
  })

  it('answers goalProgressFor by id', () => {
    const result = runQuery({ function: 'goalProgressFor', args: { goalId: 'g1' } }, context)
    expect(result.ok).toBe(true)
    expect(result.result.found).toBe(true)
    expect(result.result.done).toBe(20000)
  })

  it('answers found: false for a goal id that does not exist, not an error', () => {
    const result = runQuery({ function: 'goalProgressFor', args: { goalId: 'nope' } }, context)
    expect(result).toEqual({ ok: true, result: { found: false } })
  })

  it('answers walletBalance by name, case-insensitively', () => {
    const result = runQuery({ function: 'walletBalance', args: { walletName: 'gtbank' } }, context)
    expect(result).toEqual({ ok: true, result: { found: true, balance: 123456.78 } })
  })

  it('answers found: false for a wallet that does not exist', () => {
    const result = runQuery({ function: 'walletBalance', args: { walletName: 'Swiss Vault' } }, context)
    expect(result).toEqual({ ok: true, result: { found: false } })
  })

  it('answers debtsOutstanding from debtTotals', () => {
    const result = runQuery({ function: 'debtsOutstanding' }, context)
    expect(result.ok).toBe(true)
    // 50,000 less 20,000 typed and 5,000 linked in the ledger.
    expect(result.result.iOwe).toBe(25000)
  })

  it('answers incomeThisMonth, safeToSpend and netWorth from the same position the pages show', () => {
    expect(runQuery({ function: 'incomeThisMonth' }, context).result).toEqual({ income: 150000 })
    const safe = runQuery({ function: 'safeToSpend' }, context).result
    expect(safe).toEqual({ safeToSpend: 77000, liquidBalance: 123456.78, committedGoals: 30000, spokenFor: 16456.78, budgetTarget: 100000, spent: 23000 })
    expect(runQuery({ function: 'netWorth' }, context).result).toEqual({ netWorth: 143456.78, iOwe: 25000, owedToMe: 0, inCycles: 0, netPosition: 118456.78 })
  })

  it('never lets a wrong-shaped context crash the caller', () => {
    const result = runQuery({ function: 'spendThisMonth' }, {})
    expect(result.ok).toBe(true)
    expect(result.result.spent).toBe(0)
  })
})

describe('describeQueries', () => {
  it('lists every function in QUERY_NAMES, with its declared arguments', () => {
    const described = describeQueries()
    expect(described.map((q) => q.name).sort()).toEqual([...QUERY_NAMES].sort())

    const byCategory = described.find((q) => q.name === 'spendByCategory')
    expect(byCategory.params).toEqual([{ name: 'category', type: 'string', required: true }])

    const thisMonth = described.find((q) => q.name === 'spendThisMonth')
    expect(thisMonth.params).toEqual([])
  })
})
