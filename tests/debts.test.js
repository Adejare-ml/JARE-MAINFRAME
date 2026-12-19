import { describe, it, expect } from 'vitest'
import {
  outstanding,
  repaymentProgress,
  cycleStatus,
  daysUntil,
  upcomingDebts,
  nextDueDate,
  debtTotals,
  isRotating,
  payoffProjection,
  repayingType,
  linkedPayments,
  paidTotal,
  paidTotals,
  addMonths,
  linkableDebts,
  planPayoff,
  debtEvents,
} from '../src/lib/debts.js'

const NOW = new Date(2026, 7, 8) // 8 Aug 2026, local

describe('outstanding', () => {
  it('subtracts what has been paid', () => {
    expect(outstanding({ principal: 50000, amount_paid: 20000 })).toBe(30000)
  })

  it('never goes negative on an overpayment', () => {
    expect(outstanding({ principal: 10000, amount_paid: 12000 })).toBe(0)
  })

  it('handles missing fields', () => {
    expect(outstanding({})).toBe(0)
    expect(outstanding(null)).toBe(0)
  })
})

describe('repaymentProgress', () => {
  it('reports a fraction, capped at 1', () => {
    expect(repaymentProgress({ principal: 100, amount_paid: 25 })).toBe(0.25)
    expect(repaymentProgress({ principal: 100, amount_paid: 250 })).toBe(1)
  })

  it('returns null when there is nothing to measure', () => {
    expect(repaymentProgress({ principal: 0, amount_paid: 0 })).toBeNull()
  })
})

describe('payoffProjection', () => {
  it('does not divide by zero on a zero (or missing) payment', () => {
    expect(payoffProjection({ principal: 50000, amount_paid: 0 }, 0, NOW)).toBeNull()
    expect(payoffProjection({ principal: 50000, amount_paid: 0 }, null, NOW)).toBeNull()
    expect(payoffProjection({ principal: 50000, amount_paid: 0 }, undefined, NOW)).toBeNull()
  })

  it('returns immediately for an already-paid-off debt, regardless of payment', () => {
    expect(payoffProjection({ principal: 50000, amount_paid: 50000 }, 5000, NOW)).toEqual({
      monthsRemaining: 0,
      payoffDate: '2026-08-08',
    })
    // Even with no payment supplied -- there is nothing left to project.
    expect(payoffProjection({ principal: 50000, amount_paid: 50000 }, 0, NOW)).toEqual({
      monthsRemaining: 0,
      payoffDate: '2026-08-08',
    })
  })

  it('rounds up to the month a partial final payment falls in', () => {
    // ₦30,000 left at ₦12,000/month: two full months clears ₦24,000, a third
    // month covers the remaining ₦6,000 -- three months, not two-and-a-half.
    const result = payoffProjection({ principal: 30000, amount_paid: 0 }, 12000, NOW)
    expect(result.monthsRemaining).toBe(3)
  })

  it('projects the calendar date the months land on', () => {
    const result = payoffProjection({ principal: 30000, amount_paid: 0 }, 10000, NOW)
    expect(result.monthsRemaining).toBe(3)
    expect(result.payoffDate).toBe('2026-11-08')
  })

  it('never goes negative -- an overpaid debt is zero months, not a negative one', () => {
    expect(payoffProjection({ principal: 10000, amount_paid: 20000 }, 5000, NOW).monthsRemaining).toBe(0)
  })

  it('survives missing input', () => {
    expect(payoffProjection({}, 5000, NOW)).toEqual({ monthsRemaining: 0, payoffDate: '2026-08-08' })
    expect(payoffProjection(null, 5000, NOW)).toEqual({ monthsRemaining: 0, payoffDate: '2026-08-08' })
  })
})

describe('cycleStatus', () => {
  // The whole reason the debts table exists: this cannot be derived from the
  // ledger, where twelve identical contributions look identical.
  it('describes where a 12-month ajo stands', () => {
    const s = cycleStatus({ kind: 'ajo', cycle_size: 12, cycle_position: 4, contribution: 20000 })

    expect(s.position).toBe(4)
    expect(s.roundsLeft).toBe(8)
    expect(s.contributed).toBe(80000)
    expect(s.expectedPot).toBe(240000)
  })

  it('applies to esusu too', () => {
    expect(cycleStatus({ kind: 'esusu', cycle_size: 6, cycle_position: 6, contribution: 5000 }).roundsLeft).toBe(0)
  })

  it('is not meaningful for a loan', () => {
    expect(cycleStatus({ kind: 'loan', cycle_size: 12, cycle_position: 4 })).toBeNull()
  })

  it('clamps a position outside the cycle instead of reporting nonsense', () => {
    expect(cycleStatus({ kind: 'ajo', cycle_size: 12, cycle_position: 99, contribution: 1 }).position).toBe(12)
    expect(cycleStatus({ kind: 'ajo', cycle_size: 12, cycle_position: 0, contribution: 1 }).position).toBe(1)
  })

  it('returns null without a cycle size', () => {
    expect(cycleStatus({ kind: 'ajo', contribution: 20000 })).toBeNull()
  })
})

describe('daysUntil', () => {
  it('counts forward, backward and today', () => {
    expect(daysUntil('2026-08-15', NOW)).toBe(7)
    expect(daysUntil('2026-08-08', NOW)).toBe(0)
    expect(daysUntil('2026-08-01', NOW)).toBe(-7)
  })

  it('handles missing or malformed dates', () => {
    expect(daysUntil(null, NOW)).toBeNull()
    expect(daysUntil('not a date', NOW)).toBeNull()
  })
})

describe('upcomingDebts', () => {
  const debts = [
    { id: 'a', kind: 'loan', direction: 'i_owe', due_date: '2026-08-10' },
    { id: 'b', kind: 'ajo', payout_date: '2026-08-12' },
    { id: 'c', kind: 'loan', direction: 'i_owe', due_date: '2026-09-30' }, // outside window
    { id: 'd', kind: 'loan', direction: 'i_owe', due_date: '2026-07-01' }, // overdue
    { id: 'e', kind: 'loan', direction: 'i_owe', due_date: '2026-08-09', settled: true },
  ]

  it('surfaces items inside the window, soonest first', () => {
    const items = upcomingDebts(debts, 7, NOW)
    expect(items.map((i) => i.debt.id)).toEqual(['d', 'a', 'b'])
  })

  // A payment missed last month should not quietly vanish because it fell out
  // of a forward-looking window.
  it('keeps overdue items visible however old', () => {
    const items = upcomingDebts(debts, 7, NOW)
    const overdue = items.find((i) => i.debt.id === 'd')
    expect(overdue.days).toBeLessThan(0)
  })

  it('excludes settled debts and anything beyond the window', () => {
    const ids = upcomingDebts(debts, 7, NOW).map((i) => i.debt.id)
    expect(ids).not.toContain('e')
    expect(ids).not.toContain('c')
  })

  it('labels payouts separately from payments due', () => {
    const items = upcomingDebts(debts, 7, NOW)
    expect(items.find((i) => i.debt.id === 'b').kind).toBe('payout')
    expect(items.find((i) => i.debt.id === 'a').kind).toBe('due')
  })

  it('drops a payout whose date has passed', () => {
    const items = upcomingDebts([{ id: 'p', kind: 'ajo', payout_date: '2026-07-20' }], 7, NOW)
    expect(items).toEqual([])
  })

  it('drops a loan the ledger has already repaid', () => {
    const loan = { id: 'l', kind: 'loan', direction: 'i_owe', principal: 18000, amount_paid: 0, due_date: '2026-07-15' }
    expect(upcomingDebts([loan], 7, NOW, { l: 18000 })).toEqual([])
    expect(upcomingDebts([loan], 7, NOW, { l: 5000 })).toHaveLength(1)
  })

  it('rolls a monthly loan due date forward instead of reporting it months overdue', () => {
    const loan = { id: 'm', kind: 'loan', direction: 'i_owe', principal: 90000, monthly_payment: 15000, due_date: '2026-05-31' }
    const [item] = upcomingDebts([loan], 30, NOW)
    expect(item.date).toBe('2026-08-31')
    expect(item.days).toBeGreaterThanOrEqual(0)
    expect(nextDueDate({ due_date: '2026-05-31' }, NOW)).toBe('2026-05-31')
  })

  it('reports both dates when one debt has each', () => {
    const items = upcomingDebts(
      [{ id: 'x', kind: 'ajo', due_date: '2026-08-09', payout_date: '2026-08-11' }],
      7,
      NOW,
    )
    expect(items.map((i) => i.kind)).toEqual(['due', 'payout'])
  })
})

describe('debtTotals', () => {
  it('separates the two directions and rotating contributions', () => {
    const t = debtTotals([
      { kind: 'loan', direction: 'i_owe', principal: 50000, amount_paid: 10000 },
      { kind: 'loan', direction: 'owed_to_me', principal: 15000, amount_paid: 0 },
      { kind: 'ajo', cycle_size: 12, cycle_position: 3, contribution: 20000 },
    ])

    expect(t.iOwe).toBe(40000)
    expect(t.owedToMe).toBe(15000)
    // Contributed so far, not the pot: the money is saved, not owed.
    expect(t.inCycles).toBe(60000)
  })

  it('ignores settled debts', () => {
    const t = debtTotals([
      { kind: 'loan', direction: 'i_owe', principal: 50000, amount_paid: 0, settled: true },
    ])
    expect(t.iOwe).toBe(0)
  })

  it('handles an empty list', () => {
    expect(debtTotals([])).toEqual({ iOwe: 0, owedToMe: 0, inCycles: 0 })
    expect(debtTotals(null).iOwe).toBe(0)
  })
})

describe('isRotating', () => {
  it('covers ajo and esusu only', () => {
    expect(isRotating('ajo')).toBe(true)
    expect(isRotating('esusu')).toBe(true)
    expect(isRotating('loan')).toBe(false)
  })
})

describe('repayingType', () => {
  it('is money out for what I owe, money in for what is owed to me', () => {
    expect(repayingType({ direction: 'i_owe' })).toBe('debit')
    expect(repayingType({ direction: 'owed_to_me' })).toBe('credit')
  })

  it('defaults to money out', () => {
    expect(repayingType({})).toBe('debit')
    expect(repayingType(null)).toBe('debit')
  })
})

describe('linkedPayments', () => {
  const debt = { id: 'd1', direction: 'i_owe', principal: 50000, amount_paid: 5000 }
  const rows = [
    { id: 't1', debt_id: 'd1', type: 'debit', amount: 10000, voided: false },
    { id: 't2', debt_id: 'd1', type: 'debit', amount: 2500, voided: true }, // voided: does not count
    { id: 't3', debt_id: 'd1', type: 'credit', amount: 999, voided: false }, // wrong direction
    { id: 't4', debt_id: 'd2', type: 'debit', amount: 7000, voided: false }, // another debt
    { id: 't5', debt_id: null, type: 'debit', amount: 7000 }, // unlinked
    { id: 't6', debt_id: 'd1', type: 'debit', amount: 3000 }, // voided column absent (pre-006)
  ]

  it('keeps only this debt, the repaying direction, and rows not voided', () => {
    expect(linkedPayments(rows, debt).map((r) => r.id)).toEqual(['t1', 't6'])
  })

  it('flips direction for money owed to me', () => {
    const owed = { id: 'd1', direction: 'owed_to_me' }
    expect(linkedPayments(rows, owed).map((r) => r.id)).toEqual(['t3'])
  })

  it('is empty without a debt id or rows', () => {
    expect(linkedPayments(rows, {})).toEqual([])
    expect(linkedPayments(null, debt)).toEqual([])
  })
})

describe('paidTotal', () => {
  const debt = { id: 'd1', direction: 'i_owe', principal: 50000, amount_paid: 5000 }

  it('adds linked repayments on top of the typed baseline', () => {
    const rows = [
      { debt_id: 'd1', type: 'debit', amount: 10000 },
      { debt_id: 'd1', type: 'debit', amount: '2500' },
    ]
    expect(paidTotal(debt, rows)).toBe(17500)
  })

  // The whole reason the total is derived rather than stored: undoing a
  // payment is one flag on the row, not a reversal branch somewhere else.
  it('un-counts a voided payment with no other write', () => {
    const before = [{ debt_id: 'd1', type: 'debit', amount: 10000, voided: false }]
    const after = [{ debt_id: 'd1', type: 'debit', amount: 10000, voided: true }]
    expect(paidTotal(debt, before)).toBe(15000)
    expect(paidTotal(debt, after)).toBe(5000)
  })

  it('is the baseline alone with no rows -- a database behind 029', () => {
    expect(paidTotal(debt)).toBe(5000)
    expect(paidTotal(debt, [])).toBe(5000)
    expect(paidTotal({ id: 'x' }, [])).toBe(0)
  })

  it('keys every debt at once', () => {
    const rows = [
      { debt_id: 'a', type: 'debit', amount: 100 },
      { debt_id: 'b', type: 'credit', amount: 40 },
    ]
    expect(
      paidTotals(
        [
          { id: 'a', direction: 'i_owe', amount_paid: 1 },
          { id: 'b', direction: 'owed_to_me', amount_paid: 2 },
          { id: 'c', direction: 'i_owe' },
        ],
        rows,
      ),
    ).toEqual({ a: 101, b: 42, c: 0 })
    expect(paidTotals(null, rows)).toEqual({})
  })
})

describe('the paid override', () => {
  const debt = { id: 'd1', direction: 'i_owe', principal: 50000, amount_paid: 5000 }

  it('replaces amount_paid in outstanding and progress when supplied', () => {
    expect(outstanding(debt)).toBe(45000)
    expect(outstanding(debt, 20000)).toBe(30000)
    expect(outstanding(debt, 60000)).toBe(0)
    expect(repaymentProgress(debt)).toBe(0.1)
    expect(repaymentProgress(debt, 25000)).toBe(0.5)
  })

  it('treats null and undefined as "not supplied", and zero as zero', () => {
    expect(outstanding(debt, null)).toBe(45000)
    expect(outstanding(debt, undefined)).toBe(45000)
    expect(outstanding(debt, 0)).toBe(50000)
  })

  it('moves the payoff date with what the ledger says was paid', () => {
    const typed = payoffProjection(debt, 10000, NOW)
    const derived = payoffProjection(debt, 10000, NOW, 45000)
    expect(typed.monthsRemaining).toBe(5)
    expect(derived.monthsRemaining).toBe(1)
    expect(payoffProjection(debt, 10000, NOW, 50000).monthsRemaining).toBe(0)
  })

  it('flows into the totals row through a paid map', () => {
    const debts = [
      { id: 'a', kind: 'loan', direction: 'i_owe', principal: 50000, amount_paid: 10000 },
      { id: 'b', kind: 'loan', direction: 'owed_to_me', principal: 15000, amount_paid: 0 },
    ]
    expect(debtTotals(debts)).toMatchObject({ iOwe: 40000, owedToMe: 15000 })
    expect(debtTotals(debts, { a: 30000, b: 15000 })).toMatchObject({ iOwe: 20000, owedToMe: 0 })
    // A debt missing from the map keeps its typed figure.
    expect(debtTotals(debts, { a: 30000 })).toMatchObject({ iOwe: 20000, owedToMe: 15000 })
  })
})

describe('addMonths and payoffProjection day clamping', () => {
  it('lands on the last day of a shorter month instead of spilling over', () => {
    expect(addMonths(new Date(2027, 0, 31), 1)).toEqual(new Date(2027, 1, 28))
    expect(addMonths(new Date(2026, 9, 31), 1)).toEqual(new Date(2026, 10, 30))
    expect(addMonths(new Date(2026, 10, 7), 3)).toEqual(new Date(2027, 1, 7))
    const debt = { principal: 10000, amount_paid: 0, direction: 'i_owe', kind: 'loan' }
    expect(payoffProjection(debt, 10000, new Date(2027, 0, 31)).payoffDate).toBe('2027-02-28')
  })
})

describe('linkableDebts', () => {
  const debts = [
    { id: 'a', counterparty: 'Tolu', direction: 'i_owe', kind: 'loan', settled: false },
    { id: 'b', counterparty: 'Ada', direction: 'owed_to_me', kind: 'loan', settled: false },
    { id: 'c', counterparty: 'Ajo group', direction: 'i_owe', kind: 'ajo', settled: false },
    { id: 'd', counterparty: 'Bayo', direction: 'i_owe', kind: 'loan', settled: true },
  ]
  it('offers only open loans in the repaying direction, by name', () => {
    expect(linkableDebts(debts, { type: 'debit' }).map((d) => d.id)).toEqual(['a'])
    expect(linkableDebts(debts, { type: 'credit' }).map((d) => d.id)).toEqual(['b'])
    expect(linkableDebts(debts, {})).toEqual([])
  })
})

describe('planPayoff', () => {
  const NOW = new Date(2026, 10, 7)
  const okash = { id: 'okash', counterparty: 'OKash', direction: 'i_owe', kind: 'loan', principal: 45000, amount_paid: 0, monthly_payment: 15000, settled: false }
  const tolu = { id: 'tolu', counterparty: 'Tolu', direction: 'i_owe', kind: 'loan', principal: 100000, amount_paid: 20000, monthly_payment: null, settled: false }
  const ada = { id: 'ada', counterparty: 'Ada', direction: 'owed_to_me', kind: 'loan', principal: 30000, amount_paid: 0, settled: false }

  it('pays the smallest first on snowball and rolls the freed payment forward', () => {
    const plan = planPayoff([okash, tolu, ada], 40000, 'snowball', { now: NOW })
    expect(plan.feasible).toBe(true)
    expect(plan.order.map((o) => o.debt.id)).toEqual(['okash', 'tolu'])
    // Month 1: 15,000 minimum to OKash, the other 25,000 also to OKash (it is first).
    expect(plan.schedule[0].allocations).toEqual({ okash: 40000 })
    // Month 2: the last 5,000 clears OKash and the freed 35,000 starts on Tolu.
    expect(plan.schedule[1].allocations).toEqual({ okash: 5000, tolu: 35000 })
    expect(plan.order[0]).toMatchObject({ monthsRemaining: 2, payoffDate: '2027-01-07', paid: 45000 })
    expect(plan.order[1].outstanding).toBe(80000)
    expect(plan.order[1].monthsRemaining).toBe(4)
    expect(plan.months).toBe(4)
    expect(plan.totalOutstanding).toBe(125000)
    expect(plan.minimums).toBe(15000)
  })

  it('pays the largest first on avalanche while honouring minimums', () => {
    const plan = planPayoff([okash, tolu], 40000, 'avalanche', { now: NOW })
    expect(plan.order.map((o) => o.debt.id)).toEqual(['tolu', 'okash'])
    expect(plan.schedule[0].allocations).toEqual({ okash: 15000, tolu: 25000 })
    expect(plan.months).toBe(4)
  })

  it('uses ledger-linked repayments when given', () => {
    const plan = planPayoff([okash], 40000, 'snowball', { now: NOW, paidByDebt: { okash: 45000 } })
    expect(plan.order).toEqual([])
    expect(plan.totalOutstanding).toBe(0)
  })

  it('says why when the budget does not work', () => {
    expect(planPayoff([okash], 0, 'snowball', { now: NOW })).toMatchObject({ feasible: false, reason: expect.stringMatching(/set a monthly amount/) })
    expect(planPayoff([okash], 10000, 'snowball', { now: NOW })).toMatchObject({ feasible: false, reason: expect.stringMatching(/add up to more/) })
    const huge = { ...tolu, principal: 100_000_000 }
    expect(planPayoff([huge], 1000, 'snowball', { now: NOW })).toMatchObject({ feasible: false, reason: expect.stringMatching(/10 years/) })
  })
})

describe('debtEvents', () => {
  const now = new Date('2026-12-18T12:00:00')
  const loan = (o = {}) => ({ id: 'l1', kind: 'loan', direction: 'i_owe', counterparty: 'Tolu', principal: 120000, amount_paid: 0, ...o })
  const ajo = (o = {}) => ({ id: 'a1', kind: 'ajo', counterparty: 'Office circle', contribution: 30000, cycle_size: 10, cycle_position: 4, principal: 0, amount_paid: 0, ...o })
  const run = (debts, options = {}) => debtEvents(debts, { now, ...options })
  const brief = (e) => [e.date, e.amount, e.direction, e.kind]

  it('a monthly loan gives instalments until the outstanding is used up, the last one partial', () => {
    const debt = loan({ amount_paid: 75000, monthly_payment: 20000, due_date: '2026-12-30' })
    const { events, notCounted } = run([debt], { horizonDays: 90 })
    expect(events.map(brief)).toEqual([
      ['2026-12-30', 20000, 'out', 'debt'],
      ['2027-01-30', 20000, 'out', 'debt'],
      ['2027-02-28', 5000, 'out', 'debt'],
    ])
    expect(events[0]).toEqual({
      id: 'debt:l1:2026-12-30',
      date: '2026-12-30',
      amount: 20000,
      direction: 'out',
      kind: 'debt',
      label: 'Tolu',
      source: 'debt',
      certainty: 'firm',
      overdue: false,
      originalDate: null,
      meta: { debtId: 'l1' },
    })
    expect(notCounted).toEqual({ receivables: [], overdue: [], undated: 0 })
  })

  it('stops a monthly loan at the horizon, 45 days by default', () => {
    const debt = loan({ monthly_payment: 20000, due_date: '2026-12-30' })
    expect(run([debt]).events.map((e) => e.date)).toEqual(['2026-12-30', '2027-01-30'])
    expect(run([debt], { horizonDays: 12 }).events.map((e) => e.date)).toEqual(['2026-12-30'])
    expect(run([debt], { horizonDays: 11 }).events).toEqual([])
  })

  it('keeps the original day of the month after a short month', () => {
    const debt = loan({ monthly_payment: 10000, due_date: '2026-10-31' })
    expect(run([debt], { horizonDays: 110 }).events.map((e) => e.date)).toEqual(['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31'])
  })

  it('a monthly instalment that fell 3 days ago is due today and flagged', () => {
    const debt = loan({ monthly_payment: 20000, due_date: '2026-11-15' })
    const { events } = run([debt])
    expect(events.map(brief)).toEqual([
      ['2026-12-18', 20000, 'out', 'debt'],
      ['2027-01-15', 20000, 'out', 'debt'],
    ])
    expect(events[0]).toMatchObject({ id: 'debt:l1:2026-12-15', overdue: true, originalDate: '2026-12-15' })
    expect(events[1]).toMatchObject({ id: 'debt:l1:2027-01-15', overdue: false, originalDate: null })
    // The very first instalment counts as missed too: the date it fell on is the loan's own due date.
    const first = run([loan({ monthly_payment: 20000, due_date: '2026-12-15' })]).events
    expect(first.map(brief)).toEqual([
      ['2026-12-18', 20000, 'out', 'debt'],
      ['2027-01-15', 20000, 'out', 'debt'],
    ])
    expect(first[0]).toMatchObject({ overdue: true, originalDate: '2026-12-15' })
  })

  it('a missed instalment comes off the outstanding before the next ones are listed', () => {
    const debt = loan({ amount_paid: 95000, monthly_payment: 20000, due_date: '2026-11-15' })
    expect(run([debt]).events.map(brief)).toEqual([
      ['2026-12-18', 20000, 'out', 'debt'],
      ['2027-01-15', 5000, 'out', 'debt'],
    ])
    const nearlyDone = loan({ amount_paid: 108000, monthly_payment: 20000, due_date: '2026-11-15' })
    expect(run([nearlyDone]).events.map(brief)).toEqual([['2026-12-18', 12000, 'out', 'debt']])
  })

  it('a monthly instalment that fell 10 days ago is not shown', () => {
    const debt = loan({ monthly_payment: 20000, due_date: '2026-11-08' })
    const { events } = run([debt])
    expect(events.map(brief)).toEqual([['2027-01-08', 20000, 'out', 'debt']])
    // Seven days back is the last day it shows; eight is not.
    expect(run([loan({ monthly_payment: 20000, due_date: '2026-11-11' })]).events[0]).toMatchObject({ overdue: true, originalDate: '2026-12-11' })
    expect(run([loan({ monthly_payment: 20000, due_date: '2026-11-10' })]).events.map((e) => e.overdue)).toEqual([false])
  })

  it('a first instalment that is still ahead has nothing missed before it', () => {
    const debt = loan({ monthly_payment: 20000, due_date: '2027-01-14' })
    expect(run([debt]).events.map(brief)).toEqual([['2027-01-14', 20000, 'out', 'debt']])
  })

  it('a paid-off loan gives nothing', () => {
    const debt = loan({ monthly_payment: 20000, due_date: '2026-12-30' })
    expect(run([debt], { paidByDebt: { l1: 120000 } })).toEqual({ events: [], notCounted: { receivables: [], overdue: [], undated: 0 } })
    expect(run([loan({ amount_paid: 120000, due_date: '2026-12-30' })]).events).toEqual([])
    // The ledger total takes the place of the typed one.
    expect(run([debt], { paidByDebt: { l1: 110000 } }).events.map(brief)).toEqual([['2026-12-30', 10000, 'out', 'debt']])
  })

  it('a one-off loan in the window is one event for what is left', () => {
    const debt = loan({ amount_paid: 40000, due_date: '2026-12-30' })
    expect(run([debt]).events).toEqual([
      {
        id: 'debt:l1:2026-12-30',
        date: '2026-12-30',
        amount: 80000,
        direction: 'out',
        kind: 'debt',
        label: 'Tolu',
        source: 'debt',
        certainty: 'firm',
        overdue: false,
        originalDate: null,
        meta: { debtId: 'l1' },
      },
    ])
    expect(run([loan({ due_date: '2026-12-18' })]).events.map(brief)).toEqual([['2026-12-18', 120000, 'out', 'debt']])
    expect(run([loan({ due_date: '2027-02-01' })]).events).toHaveLength(1)
    expect(run([loan({ due_date: '2027-02-02' })]).events).toEqual([])
  })

  it('a one-off loan overdue 10 days is due today and flagged', () => {
    const { events, notCounted } = run([loan({ due_date: '2026-12-08' })])
    expect(events.map(brief)).toEqual([['2026-12-18', 120000, 'out', 'debt']])
    expect(events[0]).toMatchObject({ id: 'debt:l1:2026-12-08', overdue: true, originalDate: '2026-12-08' })
    expect(notCounted.overdue).toEqual([])
    expect(run([loan({ due_date: '2026-11-18' })]).events).toHaveLength(1)
  })

  it('a one-off loan overdue 45 days is listed as not counted', () => {
    const { events, notCounted } = run([loan({ amount_paid: 20000, due_date: '2026-11-03' })])
    expect(events).toEqual([])
    expect(notCounted.overdue).toEqual([{ debtId: 'l1', label: 'Tolu', amount: 100000, date: '2026-11-03' }])
    expect(run([loan({ due_date: '2026-11-17' })]).notCounted.overdue).toHaveLength(1)
  })

  it('a loan with no due date counts as undated', () => {
    const { events, notCounted } = run([loan(), loan({ id: 'l2', monthly_payment: 20000 }), loan({ id: 'l3', amount_paid: 120000 })])
    expect(events).toEqual([])
    expect(notCounted.undated).toBe(2)
  })

  it('money owed to me goes to receivables with no event', () => {
    const { events, notCounted } = run([
      loan({ id: 'r1', direction: 'owed_to_me', counterparty: 'Seyi', principal: 50000, amount_paid: 10000, due_date: '2026-12-22' }),
      loan({ id: 'r2', direction: 'owed_to_me', counterparty: 'Kemi', principal: 15000 }),
      loan({ id: 'r3', direction: 'owed_to_me', counterparty: 'Paid', principal: 15000, amount_paid: 15000, due_date: '2026-12-22' }),
    ])
    expect(events).toEqual([])
    expect(notCounted.receivables).toEqual([
      { debtId: 'r1', label: 'Seyi', amount: 40000, date: '2026-12-22' },
      { debtId: 'r2', label: 'Kemi', amount: 15000, date: null },
    ])
    expect(notCounted.undated).toBe(0)
  })

  it('an ajo payout is an inflow of the contribution times the cycle size', () => {
    const { events } = run([ajo({ payout_date: '2027-01-11' })])
    expect(events).toEqual([
      {
        id: 'payout:a1:2027-01-11',
        date: '2027-01-11',
        amount: 300000,
        direction: 'in',
        kind: 'payout',
        label: 'Office circle payout',
        source: 'debt',
        certainty: 'firm',
        overdue: false,
        originalDate: null,
        meta: { debtId: 'a1' },
      },
    ])
    expect(run([ajo({ kind: 'esusu', payout_date: '2026-12-18' })]).events.map(brief)).toEqual([['2026-12-18', 300000, 'in', 'payout']])
  })

  it('a past payout, one beyond the horizon and one with no pot are ignored', () => {
    expect(run([ajo({ payout_date: '2026-12-17' })]).events).toEqual([])
    expect(run([ajo({ payout_date: '2027-02-02' })]).events).toEqual([])
    expect(run([ajo({ payout_date: '2027-01-11', cycle_size: null })]).events).toEqual([])
    expect(run([ajo({ payout_date: '2027-01-11', contribution: 0 })]).events).toEqual([])
  })

  it('an ajo contribution falls on its due date', () => {
    const { events } = run([ajo({ due_date: '2026-12-27' })])
    expect(events).toEqual([
      {
        id: 'ajo:a1:2026-12-27',
        date: '2026-12-27',
        amount: 30000,
        direction: 'out',
        kind: 'ajo',
        label: 'Office circle',
        source: 'debt',
        certainty: 'firm',
        overdue: false,
        originalDate: null,
        meta: { debtId: 'a1' },
      },
    ])
    expect(run([ajo({ due_date: '2026-12-18' })]).events.map(brief)).toEqual([['2026-12-18', 30000, 'out', 'ajo']])
    expect(run([ajo({ due_date: '2027-02-02' })]).events).toEqual([])
  })

  it('an ajo contribution up to 7 days late is due today, and absent when older', () => {
    const late = run([ajo({ due_date: '2026-12-15' })]).events
    expect(late.map(brief)).toEqual([['2026-12-18', 30000, 'out', 'ajo']])
    expect(late[0]).toMatchObject({ id: 'ajo:a1:2026-12-15', overdue: true, originalDate: '2026-12-15' })
    expect(run([ajo({ due_date: '2026-12-11' })]).events).toHaveLength(1)
    expect(run([ajo({ due_date: '2026-12-10' })])).toEqual({ events: [], notCounted: { receivables: [], overdue: [], undated: 0 } })
  })

  it('an ajo with no contribution or no due date has no outflow, and is not undated', () => {
    expect(run([ajo({ due_date: '2026-12-27', contribution: 0 })]).events).toEqual([])
    expect(run([ajo()])).toEqual({ events: [], notCounted: { receivables: [], overdue: [], undated: 0 } })
  })

  it('one ajo can give both a contribution and a payout', () => {
    const { events } = run([ajo({ due_date: '2026-12-27', payout_date: '2027-01-11' })])
    expect(events.map(brief)).toEqual([
      ['2026-12-27', 30000, 'out', 'ajo'],
      ['2027-01-11', 300000, 'in', 'payout'],
    ])
  })

  it('settled debts are ignored', () => {
    const { events, notCounted } = run([
      loan({ settled: true, due_date: '2026-12-30' }),
      loan({ id: 'l2', settled: true }),
      loan({ id: 'r1', settled: true, direction: 'owed_to_me' }),
      ajo({ settled: true, due_date: '2026-12-27', payout_date: '2027-01-11' }),
    ])
    expect(events).toEqual([])
    expect(notCounted).toEqual({ receivables: [], overdue: [], undated: 0 })
  })

  it('events are sorted by date', () => {
    const { events } = run([
      ajo({ due_date: '2026-12-27', payout_date: '2027-01-11' }),
      loan({ monthly_payment: 20000, due_date: '2026-12-30' }),
      loan({ id: 'l2', counterparty: 'OKash', principal: 15000, due_date: '2026-12-20' }),
      loan({ id: 'l3', counterparty: 'Late', principal: 9000, due_date: '2026-12-10' }),
    ])
    const dates = events.map((e) => e.date)
    expect(dates).toEqual([...dates].sort())
    expect(events.map((e) => e.id)).toEqual([
      'debt:l3:2026-12-10',
      'debt:l2:2026-12-20',
      'ajo:a1:2026-12-27',
      'debt:l1:2026-12-30',
      'payout:a1:2027-01-11',
      'debt:l1:2027-01-30',
    ])
  })

  it('nothing and junk give an empty answer', () => {
    const empty = { events: [], notCounted: { receivables: [], overdue: [], undated: 0 } }
    expect(debtEvents([], { now })).toEqual(empty)
    expect(debtEvents(null, { now })).toEqual(empty)
    expect(debtEvents(undefined)).toEqual(empty)
    expect(debtEvents([null, undefined], { now })).toEqual(empty)
    expect(run([loan({ due_date: 'not a date' })]).events).toEqual([])
    expect(run([loan({ monthly_payment: 20000, due_date: 'not a date' })]).events).toEqual([])
  })
})
