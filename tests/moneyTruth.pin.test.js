/**
 * Pins how each surface reads the money fixture (tests/fixtures/moneyFixture.js)
 * before "one money truth": the same ledger, worked the way Daily HQ, Budget,
 * the week review and Ask each work it today. The cases that change with the
 * shared definition are rewritten in the commit that changes them.
 */
import { describe, it, expect } from 'vitest'
import { summarizeMonth, safeToSpend } from '../src/lib/summary.js'
import { excludeRefunded } from '../src/lib/refunds.js'
import { goalProgress } from '../src/lib/planning.js'
import { compareWeeks } from '../src/lib/weekreview.js'
import { runQuery, askContext } from '../src/lib/nlQuery.js'
import { wallets, transactions, goals, debts, linkedRows, TODAY, BUDGET_TARGET } from './fixtures/moneyFixture.js'

const liquidIds = new Set(wallets.filter((w) => ['bank', 'mobile', 'cash'].includes(w.type)).map((w) => w.id))
const liquidBalance = wallets.filter((w) => w.is_active !== false && liquidIds.has(w.id)).reduce((s, w) => s + w.balance, 0)
const live = transactions.filter((t) => !t.voided)
const month = live.filter((t) => t.transaction_date >= '2026-12-01')
const thisWeek = live.filter((t) => t.transaction_date >= '2026-12-14')
const lastWeek = live.filter((t) => t.transaction_date >= '2026-12-07' && t.transaction_date < '2026-12-14')

describe('before one money truth', () => {
  it('Daily HQ: no refund netting, salary filed as Cash Received is not income', () => {
    const s = summarizeMonth(month, liquidIds)
    expect(s.income).toBe(0)
    expect(s.spent).toBe(197500)
    expect(s.movedAside).toBe(30000)
  })

  it('Daily HQ: goals are today and this week only, parent and child both counted', () => {
    const today = live.filter((t) => t.transaction_date === TODAY)
    const committed = goals
      .filter((g) => g.period !== 'monthly')
      .reduce((sum, g) => {
        const p = goalProgress(g, g.period === 'daily' ? today : thisWeek, { liquidWalletIds: liquidIds })
        return sum + Math.max(0, p.target - p.done)
      }, 0)
    expect(committed).toBe(25000)
    expect(safeToSpend({ liquidBalance, spent: 197500, budgetTarget: BUDGET_TARGET, committedGoals: committed })).toBe(52500)
  })

  it('Budget: the Cash Received refund is netted now, and no goals are subtracted', () => {
    // Before refunds.js paired by what a row did: netted 0, spent 197,500.
    const { rows, netted } = excludeRefunded(month)
    expect(netted).toBe(15000)
    const s = summarizeMonth(rows, liquidIds)
    expect(s.spent).toBe(182500)
    expect(s.income).toBe(0)
    expect(safeToSpend({ liquidBalance, spent: s.spent, budgetTarget: BUDGET_TARGET })).toBe(67500)
  })

  it('week review: raw rows, the move to OPay counted as spending', () => {
    const c = compareWeeks(thisWeek, lastWeek, liquidIds)
    expect(c.spent.now).toBe(11000)
    expect(c.spent.before).toBe(47000)
    expect(c.income.before).toBe(0)
  })

  it('Ask: was active wallets only, raw rows, typed amount_paid only; now the pages reading', () => {
    // Before askContext: spent 193,000 (the deactivated wallet's 4,500
    // dropped, nothing netted) and iOwe 80,000 (the linked 10,000 ignored).
    const ctx = askContext({ wallets, transactions, goals, debts, linkedRows, budgetTarget: BUDGET_TARGET, today: TODAY })
    expect(runQuery({ function: 'spendThisMonth' }, ctx).result.spent).toBe(152500)
    expect(runQuery({ function: 'debtsOutstanding' }, ctx).result).toEqual({ iOwe: 70000, owedToMe: 25000, inCycles: 30000 })
  })
})
