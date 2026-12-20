import { describe, it, expect } from 'vitest'
import {
  summarizeMonth,
  breakdownRows,
  categoryAverages,
  runway,
  safeToSpend,
  budgetPace,
  isKnownCategory,
  TRANSFER_CATEGORIES,
  walletSets,
  pairOwnMoves,
} from '../src/lib/summary.js'

const LIQUID = new Set(['gt', 'opay', 'cash'])

describe('summarizeMonth', () => {
  it('sums ordinary income and spending', () => {
    const s = summarizeMonth(
      [
        { type: 'credit', amount: 150000, category: 'Cash Received' /* excluded */, wallet_id: 'gt' },
        { type: 'credit', amount: 200000, category: 'Uncategorized', wallet_id: 'gt' },
        { type: 'debit', amount: 2600, category: 'Transport', wallet_id: 'opay' },
        { type: 'debit', amount: 12000, category: 'Feeding / Groceries', wallet_id: 'gt' },
      ],
      LIQUID,
    )

    expect(s.income).toBe(200000)
    expect(s.spent).toBe(14600)
  })

  // The headline bug: moving money to PiggyVest read as spending it, because
  // the old exclusion looked at the wallet, and the debit leg of a transfer
  // sits on the liquid side.
  it('does not count a savings transfer as spending', () => {
    const s = summarizeMonth(
      [{ type: 'debit', amount: 50000, category: 'Savings Transfer', wallet_id: 'gt' }],
      LIQUID,
    )

    expect(s.spent).toBe(0)
    expect(s.movedAside).toBe(50000)
  })

  // ATM cash: withdrawal debit + reconciliation credit. Old code counted the
  // withdrawal as spending AND the received cash as income.
  it('counts an ATM withdrawal once as moved-aside, never as income or spending', () => {
    const s = summarizeMonth(
      [
        { type: 'debit', amount: 20000, category: 'Cash Withdrawal', wallet_id: 'gt' },
        { type: 'credit', amount: 20000, category: 'Cash Received', wallet_id: 'cash' },
        { type: 'debit', amount: 3000, category: 'Feeding / Groceries', wallet_id: 'cash' },
      ],
      LIQUID,
    )

    expect(s.income).toBe(0)
    expect(s.spent).toBe(3000)
    expect(s.movedAside).toBe(20000) // once, not 40000
  })

  it('ignores non-liquid wallets but keeps unassigned rows', () => {
    const s = summarizeMonth(
      [
        { type: 'debit', amount: 9000, category: 'Transport', wallet_id: 'piggyvest' },
        { type: 'debit', amount: 500, category: 'Transport' /* legacy: no wallet_id */ },
      ],
      LIQUID,
    )

    expect(s.spent).toBe(500)
  })

  it('groups spending by category, largest first', () => {
    const s = summarizeMonth(
      [
        { type: 'debit', amount: 100, category: 'Transport', wallet_id: 'gt' },
        { type: 'debit', amount: 900, category: 'Rent', wallet_id: 'gt' },
        { type: 'debit', amount: 200, category: 'Transport', wallet_id: 'gt' },
      ],
      LIQUID,
    )

    expect(s.byCategory).toEqual([
      { category: 'Rent', total: 900 },
      { category: 'Transport', total: 300 },
    ])
  })

  it('handles empty and malformed input', () => {
    expect(summarizeMonth([], LIQUID).spent).toBe(0)
    expect(summarizeMonth(null, LIQUID).income).toBe(0)
    expect(summarizeMonth([{ type: 'debit', amount: 'NaN', wallet_id: 'gt' }], LIQUID).spent).toBe(0)
  })

  // If a transfer category is ever renamed in constants.js, this fails rather
  // than the exclusion silently matching nothing.
  it('excludes only categories that actually exist', () => {
    for (const c of TRANSFER_CATEGORIES) {
      expect(isKnownCategory(c)).toBe(true)
    }
  })
})

describe('breakdownRows', () => {
  it('computes shares and folds small categories into Other', () => {
    const rows = breakdownRows([
      { category: 'Rent', total: 70 },
      { category: 'Transport', total: 28 },
      { category: 'Bank Charges', total: 2 }, // 2% -> Other
    ])

    expect(rows.map((r) => r.category)).toEqual(['Rent', 'Transport', 'Other'])
    expect(rows[0].share).toBeCloseTo(0.7)
    expect(rows[2].total).toBe(2)
  })

  it('returns nothing for an empty month', () => {
    expect(breakdownRows([])).toEqual([])
    expect(breakdownRows(null)).toEqual([])
  })

  it('attaches a target and overBudget to a row whose category has one', () => {
    const rows = breakdownRows(
      [
        { category: 'Rent', total: 70 },
        { category: 'Transport', total: 28 },
      ],
      { Transport: 20 },
    )

    const rent = rows.find((r) => r.category === 'Rent')
    const transport = rows.find((r) => r.category === 'Transport')
    expect(rent.target).toBeUndefined()
    expect(transport.target).toBe(20)
    expect(transport.overBudget).toBe(true)
  })

  it('marks a row under its target as not over budget', () => {
    const rows = breakdownRows([{ category: 'Rent', total: 70 }, { category: 'Transport', total: 28 }], {
      Rent: 100,
    })
    expect(rows.find((r) => r.category === 'Rent').overBudget).toBe(false)
  })

  it('never attaches a target to the folded-together Other row', () => {
    const rows = breakdownRows(
      [
        { category: 'Rent', total: 70 },
        { category: 'Transport', total: 28 },
        { category: 'Bank Charges', total: 2 }, // folds into Other
      ],
      { Other: 5 },
    )
    expect(rows.find((r) => r.category === 'Other').target).toBeUndefined()
  })

  it('is unaffected when no budget map is given -- every existing caller', () => {
    const withDefault = breakdownRows([{ category: 'Rent', total: 70 }, { category: 'Transport', total: 28 }])
    const withEmpty = breakdownRows(
      [{ category: 'Rent', total: 70 }, { category: 'Transport', total: 28 }],
      {},
    )
    expect(withDefault).toEqual(withEmpty)
    expect(withDefault.some((r) => 'target' in r)).toBe(false)
  })
})

describe('categoryAverages', () => {
  it('averages a category across every month given, including a month it did not appear in', () => {
    const months = [
      [{ type: 'debit', amount: 3000, category: 'Transport', wallet_id: 'gt' }],
      [{ type: 'debit', amount: 9000, category: 'Transport', wallet_id: 'gt' }],
      [{ type: 'debit', amount: 900, category: 'Rent', wallet_id: 'gt' }], // no Transport this month
    ]
    const averages = categoryAverages(months, LIQUID)
    // (3000 + 9000 + 0) / 3 -- absent counts as zero, not as excluded from the divisor.
    expect(averages.find((a) => a.category === 'Transport').average).toBe(4000)
  })

  it('sorts by average descending', () => {
    const months = [
      [
        { type: 'debit', amount: 1000, category: 'Transport', wallet_id: 'gt' },
        { type: 'debit', amount: 9000, category: 'Rent', wallet_id: 'gt' },
      ],
    ]
    const averages = categoryAverages(months, LIQUID)
    expect(averages.map((a) => a.category)).toEqual(['Rent', 'Transport'])
  })

  it('excludes transfers from the average the same way summarizeMonth does', () => {
    const months = [[{ type: 'debit', amount: 50000, category: 'Savings Transfer', wallet_id: 'gt' }]]
    expect(categoryAverages(months, LIQUID)).toEqual([])
  })

  it('returns nothing for no months of history', () => {
    expect(categoryAverages([], LIQUID)).toEqual([])
    expect(categoryAverages(null, LIQUID)).toEqual([])
  })
})

describe('runway', () => {
  it('holds back for the first two days of the month', () => {
    // One airtime purchase on the 1st is not a burn rate.
    expect(runway(100000, 500, 1)).toBeNull()
    expect(runway(100000, 500, 2)).toBeNull()
    expect(runway(100000, 500, 3)).not.toBeNull()
  })

  it('computes days from the month-to-date average', () => {
    const r = runway(90000, 30000, 10) // 3000/day
    expect(r.dailyBurn).toBe(3000)
    expect(r.daysOfRunway).toBe(30)
    expect(r.capped).toBe(false)
  })

  it('caps at 90 days and says so', () => {
    const r = runway(1000000, 1000, 10)
    expect(r.daysOfRunway).toBe(90)
    expect(r.capped).toBe(true)
  })

  it('reports zero burn as no-number rather than infinity', () => {
    expect(runway(50000, 0, 15).daysOfRunway).toBeNull()
  })

  it('never returns negative days', () => {
    expect(runway(-5000, 3000, 10).daysOfRunway).toBe(0)
  })
})

describe('safeToSpend', () => {
  it('is the liquid balance when nothing is committed and no budget is set', () => {
    expect(safeToSpend({ liquidBalance: 100000 })).toBe(100000)
  })

  it('subtracts money already earmarked for goals', () => {
    expect(safeToSpend({ liquidBalance: 100000, committedGoals: 30000 })).toBe(70000)
  })

  it('never goes negative when goals exceed the liquid balance', () => {
    expect(safeToSpend({ liquidBalance: 20000, committedGoals: 50000 })).toBe(0)
  })

  it('takes the tighter of goal-adjusted balance and remaining budget, not their sum', () => {
    // ₦40k left in the bank after goals, but only ₦10k left in this month's
    // budget -- the budget is the binding constraint.
    const tight = safeToSpend({
      liquidBalance: 70000,
      committedGoals: 30000,
      budgetTarget: 60000,
      spent: 50000,
    })
    expect(tight).toBe(10000)

    // ₦70k left in the bank after goals, plenty of budget room left -- the
    // bank balance is the binding constraint, not the budget.
    const other = safeToSpend({
      liquidBalance: 100000,
      committedGoals: 30000,
      budgetTarget: 200000,
      spent: 10000,
    })
    expect(other).toBe(70000)
  })

  it('ignores a budget target of zero or unset, rather than reading it as "nothing left"', () => {
    expect(safeToSpend({ liquidBalance: 50000, budgetTarget: 0, spent: 10000 })).toBe(50000)
    expect(safeToSpend({ liquidBalance: 50000, budgetTarget: null, spent: 10000 })).toBe(50000)
  })

  it('never reports a negative remaining budget as negative safe-to-spend', () => {
    // Already ₦20k over a ₦50k budget -- budgetLeft floors at 0, and the
    // tighter-of-two logic then reports 0, not a negative number.
    expect(safeToSpend({ liquidBalance: 100000, budgetTarget: 50000, spent: 70000 })).toBe(0)
  })

  it('survives junk input', () => {
    expect(safeToSpend({ liquidBalance: 'NaN' })).toBe(0)
    expect(safeToSpend({})).toBe(0)
  })
})

describe('budgetPace', () => {
  it('reports no pace when there is no budget target', () => {
    expect(budgetPace(null, 10000, 10, 30)).toBeNull()
    expect(budgetPace(0, 10000, 10, 30)).toBeNull()
  })

  it('reports no pace when daysInMonth is missing or zero', () => {
    expect(budgetPace(60000, 10000, 10, 0)).toBeNull()
    expect(budgetPace(60000, 10000, 10, null)).toBeNull()
  })

  it('is on track when spend matches a straight-line pace through the month', () => {
    // ₦60,000 budget over 30 days = ₦2,000/day; on day 10, expected ₦20,000.
    const p = budgetPace(60000, 20000, 10, 30)
    expect(p.expectedByToday).toBe(20000)
    expect(p.aheadBy).toBe(0)
    expect(p.onTrack).toBe(true)
  })

  it('flags spending ahead of pace, not just over the total budget', () => {
    // Same budget, but ₦40,000 spent by day 10 -- well under the ₦60,000
    // total, but already ₦20,000 ahead of where day 10 should be.
    const p = budgetPace(60000, 40000, 10, 30)
    expect(p.aheadBy).toBe(20000)
    expect(p.onTrack).toBe(false)
  })

  it('reports being under pace as a negative aheadBy, still on track', () => {
    const p = budgetPace(60000, 5000, 10, 30)
    expect(p.aheadBy).toBe(-15000)
    expect(p.onTrack).toBe(true)
  })

  it('never asks for more days than the month has', () => {
    // Day 31 of a 30-day month should not extrapolate past the whole budget.
    const p = budgetPace(30000, 30000, 31, 30)
    expect(p.expectedByToday).toBe(30000)
  })
})

describe('voided transactions', () => {
  // Belt and braces. The queries filter voided rows too, but a totals function
  // that trusts its caller is one forgotten filter away from reporting money
  // the user explicitly struck off -- and the ledger and the summary would
  // then disagree with nothing to say which was lying.
  it('leaves voided rows out of income, spending and the breakdown', () => {
    const txns = [
      { type: 'debit', amount: 5000, category: 'Food & Dining' },
      { type: 'debit', amount: 50000, category: 'Food & Dining', voided: true },
      { type: 'credit', amount: 200000, category: 'Salary', voided: true },
    ]
    const s = summarizeMonth(txns, null)
    expect(s.spent).toBe(5000)
    expect(s.income).toBe(0)
    expect(s.byCategory).toEqual([{ category: 'Food & Dining', total: 5000 }])
  })

  it('leaves voided transfers out of movedAside', () => {
    const txns = [{ type: 'debit', amount: 30000, category: 'Savings Transfer', voided: true }]
    expect(summarizeMonth(txns, null).movedAside).toBe(0)
  })
})

describe('summarizeMonth, the shared reading (with incomeWalletIds)', () => {
  const sets = walletSets([
    { id: 'gtb', type: 'bank' },
    { id: 'opay', type: 'mobile' },
    { id: 'cash', type: 'cash' },
    { id: 'piggy', type: 'savings' },
  ])
  const r = (id, type, amount, category, wallet_id, date = '2026-12-03', extra = {}) => ({ id, type, amount, category, wallet_id, transaction_date: date, ...extra })

  it('walletSets: liquid types active or not, bank and mobile for income, cash apart', () => {
    const s = walletSets([{ id: 'a', type: 'bank', is_active: false }, { id: 'b', type: 'cash' }, { id: 'c', type: 'savings' }])
    expect([...s.liquidWalletIds]).toEqual(['a', 'b'])
    expect([...s.incomeWalletIds]).toEqual(['a'])
    expect([...s.cashWalletIds]).toEqual(['b'])
  })

  it('counts an unpaired Cash Received credit on a bank or mobile wallet as income', () => {
    const rows = [r('s', 'credit', 400000, 'Cash Received', 'gtb'), r('c', 'credit', 50000, 'Cash Received', 'opay')]
    expect(summarizeMonth(rows, sets.liquidWalletIds).income).toBe(0)
    expect(summarizeMonth(rows, sets.liquidWalletIds, sets).income).toBe(450000)
  })

  it('keeps a paired ATM run a move, and the cash check surplus out of income', () => {
    const rows = [
      r('w', 'debit', 20000, 'Cash Withdrawal', 'gtb'),
      r('in', 'credit', 20000, 'Cash Received', 'cash'),
      r('surplus', 'credit', 700, 'Cash Received', 'cash', '2026-12-09'),
    ]
    const s = summarizeMonth(rows, sets.liquidWalletIds, sets)
    expect(s).toMatchObject({ income: 0, spent: 0, movedAside: 20000 })
  })

  it('treats a move with an Uncategorized leg as a move, not spending', () => {
    const rows = [r('d', 'debit', 30000, 'Uncategorized', 'gtb'), r('c', 'credit', 30000, 'Transfer In', 'opay', '2026-12-04')]
    expect(summarizeMonth(rows, sets.liquidWalletIds).spent).toBe(30000)
    expect(summarizeMonth(rows, sets.liquidWalletIds, sets)).toMatchObject({ spent: 0, income: 0, movedAside: 30000 })
  })

  it('a Cash Received credit paired with a debit on another own wallet stays a move', () => {
    const rows = [r('d', 'debit', 15000, 'Transfer Out', 'opay'), r('c', 'credit', 15000, 'Cash Received', 'gtb')]
    expect(summarizeMonth(rows, sets.liquidWalletIds, sets)).toMatchObject({ income: 0, movedAside: 15000 })
  })

  it('keeps every other transfer category a transfer: unpaired Transfer In, Savings Transfer', () => {
    const rows = [r('t', 'credit', 25000, 'Transfer In', 'gtb'), r('s', 'debit', 10000, 'Savings Transfer', 'gtb')]
    expect(summarizeMonth(rows, sets.liquidWalletIds, sets)).toMatchObject({ income: 0, spent: 0, movedAside: 10000 })
  })

  it('uses a pairing worked out over a wider span when given one', () => {
    const debit = r('d', 'debit', 5000, 'Transfer Out', 'opay', '2026-11-30')
    const credit = r('c', 'credit', 5000, 'Cash Received', 'gtb', '2026-12-01')
    expect(summarizeMonth([credit], sets.liquidWalletIds, sets).income).toBe(5000)
    const ownMoves = pairOwnMoves([debit, credit], sets.liquidWalletIds)
    expect(summarizeMonth([credit], sets.liquidWalletIds, { ...sets, ownMoves }).income).toBe(0)
  })
})

describe('pairOwnMoves', () => {
  const r = (id, type, category, wallet_id, date, amount = 1000) => ({ id, type, amount, category, wallet_id, transaction_date: date })

  it('pairs different wallets, equal amounts, a day apart, at least one transfer category', () => {
    const d = r('d', 'debit', 'Transfer Out', 'a', '2026-12-01')
    const c = r('c', 'credit', 'Transfer In', 'b', '2026-12-02')
    const p = pairOwnMoves([d, c])
    expect(p.get(d)).toBe(c)
    expect(p.get(c)).toBe(d)
  })

  it('refuses two Uncategorized rows, the same wallet, two days apart, or neither leg liquid', () => {
    expect(pairOwnMoves([r('d', 'debit', 'Uncategorized', 'a', '2026-12-01'), r('c', 'credit', 'Uncategorized', 'b', '2026-12-01')]).size).toBe(0)
    expect(pairOwnMoves([r('d', 'debit', 'Transfer Out', 'a', '2026-12-01'), r('c', 'credit', 'Transfer In', 'a', '2026-12-01')]).size).toBe(0)
    expect(pairOwnMoves([r('d', 'debit', 'Transfer Out', 'a', '2026-12-01'), r('c', 'credit', 'Transfer In', 'b', '2026-12-03')]).size).toBe(0)
    expect(pairOwnMoves([r('d', 'debit', 'Transfer Out', 'a', '2026-12-01'), r('c', 'credit', 'Transfer In', 'b', '2026-12-01')], ['x']).size).toBe(0)
  })
})
