import { describe, it, expect } from 'vitest'
import {
  monthPosition,
  countableRows,
  netPosition,
  positionFrom,
  balances,
  DEFAULT_BUDGET_TARGET,
} from '../src/lib/position.js'
import { walletSets } from '../src/lib/summary.js'
import { REFUND_WINDOW_DAYS } from '../src/lib/refunds.js'
import { wallets, transactions, goals, debts, linkedRows, TODAY, BUDGET_TARGET, EXPECTED } from './fixtures/moneyFixture.js'

const position = () => monthPosition({ wallets, rows: transactions, goals, budgetTarget: BUDGET_TARGET, today: TODAY })

describe('monthPosition on the money fixture', () => {
  it('reads the month the shared way', () => {
    const p = position()
    expect(p.month).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(p.liquidBalance).toBe(EXPECTED.liquidBalance)
    expect(p.netWorth).toBe(EXPECTED.netWorth)
    expect(p.income).toBe(EXPECTED.income)
    expect(p.spent).toBe(EXPECTED.spent)
    expect(p.movedAside).toBe(EXPECTED.movedAside)
    expect(p.refundsNetted).toBe(EXPECTED.refundsNetted)
  })

  it('subtracts goals once each, the monthly one included and the generated child not', () => {
    const p = position()
    expect(p.committedGoals).toBe(EXPECTED.committedGoals)
    expect(p.goals.map((g) => [g.id, g.amount])).toEqual([['g1', 20000], ['g3', 90000]])
  })

  it('shows its working: balance, minus goals, minus what the budget holds back', () => {
    const p = position()
    expect(p.budgetLeft).toBe(EXPECTED.budgetLeft)
    expect(p.spokenFor).toBe(EXPECTED.spokenFor)
    expect(p.safeToSpend).toBe(EXPECTED.safeToSpend)
    expect(p.liquidBalance - p.committedGoals - p.spokenFor).toBe(p.safeToSpend)
    expect(p.floored).toBe(false)
  })

  it('without a budget nothing is spoken for, and a balance under the goals floors at zero', () => {
    const p = monthPosition({ wallets, rows: transactions, goals, budgetTarget: 0, today: TODAY })
    expect(p.budgetLeft).toBe(null)
    expect(p.spokenFor).toBe(0)
    expect(p.safeToSpend).toBe(EXPECTED.liquidBalance - EXPECTED.committedGoals)
    const poor = wallets.map((w) => (w.id === 'gtb' ? { ...w, balance: 0 } : w))
    const q = monthPosition({ wallets: poor, rows: transactions, goals, budgetTarget: BUDGET_TARGET, today: TODAY })
    expect(q.safeToSpend).toBe(0)
    expect(q.floored).toBe(true)
    expect(q.spokenFor).toBe(0)
  })

  it('gives the same answer whatever span the caller read, as long as it covers the window', () => {
    const from = positionFrom(TODAY)
    expect(from).toBe('2026-11-17')
    const older = [{ id: 'x', type: 'debit', amount: 6000, transaction_date: '2026-11-10', category: 'Airtime & Data', wallet_id: 'gtb', recipient: 'MTN' }]
    const a = position()
    const b = monthPosition({ wallets, rows: [...older, ...transactions], goals, budgetTarget: BUDGET_TARGET, today: TODAY })
    expect(b.spent).toBe(a.spent)
    expect(b.income).toBe(a.income)
    expect(b.safeToSpend).toBe(a.safeToSpend)
  })

  it('reads a past month from its own rows; the default target is one constant', () => {
    const p = monthPosition({ wallets, rows: transactions, today: '2027-01-05', month: '2026-12-01' })
    expect(p.spent).toBe(EXPECTED.spent)
    expect(p.budgetTarget).toBe(DEFAULT_BUDGET_TARGET)
    expect(DEFAULT_BUDGET_TARGET).toBe(85000)
  })

  it('never throws on junk', () => {
    expect(() => monthPosition({})).not.toThrow()
    expect(monthPosition({ wallets: null, rows: null, today: TODAY }).safeToSpend).toBe(0)
  })
})

describe('countableRows', () => {
  it('drops refunded pairs and voided rows, keeps moves for the summary to see', () => {
    const c = countableRows(transactions, walletSets(wallets), { from: positionFrom(TODAY) })
    const ids = c.rows.map((t) => t.id)
    expect(ids).not.toContain('r4')
    expect(ids).not.toContain('r5')
    expect(ids).not.toContain('r15c')
    expect(ids).not.toContain('r17')
    expect(ids).toContain('r8')
    expect(c.ownMoves.has(transactions.find((t) => t.id === 'r8'))).toBe(true)
    expect(c.netted).toBe(21000)
  })

  it('the window reaches back as far as a refund may', () => {
    expect(positionFrom('2026-12-31')).toBe('2026-11-17')
    expect(REFUND_WINDOW_DAYS).toBe(14)
  })
})

describe('netPosition', () => {
  it('net worth less what I owe, plus what I am owed and the ajo contributions', () => {
    const n = netPosition({ netWorth: EXPECTED.netWorth, debts, linkedRows })
    expect(n).toEqual({
      netWorth: EXPECTED.netWorth,
      iOwe: EXPECTED.iOwe,
      owedToMe: EXPECTED.owedToMe,
      inCycles: EXPECTED.inCycles,
      netPosition: EXPECTED.netPosition,
    })
  })

  it('with no debts it is net worth', () => {
    expect(netPosition({ netWorth: 1000 }).netPosition).toBe(1000)
  })
})

describe('balances', () => {
  it('active wallets only, in three layers', () => {
    expect(balances(wallets)).toMatchObject({ liquid: 345000, savings: 200000, investment: 100000, netWorth: 645000 })
  })
})
