/**
 * One money truth: Daily HQ, Budget, the week review and Ask, each fed the
 * money fixture the way the page or the edge function reads it, report the
 * same safe to spend, spent, income and net worth (tests/fixtures/moneyFixture.js
 * has the figures worked by hand).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { monthPosition, countableRows, netPosition, positionFrom } from '../src/lib/position.js'
import { walletSets } from '../src/lib/summary.js'
import { compareWeeks, spendByWeekday } from '../src/lib/weekreview.js'
import { askContext, runQuery } from '../src/lib/nlQuery.js'
import { wallets, transactions, goals, debts, linkedRows, TODAY, BUDGET_TARGET, EXPECTED } from './fixtures/moneyFixture.js'

const live = transactions.filter((t) => !t.voided) // excludeVoided in every query

/** Daily HQ: rows from the earliest of positionFrom, yesterday and last Monday, to today. */
function dailyHQ() {
  const rows = live.filter((t) => t.transaction_date >= positionFrom(TODAY) && t.transaction_date <= TODAY)
  const position = monthPosition({ wallets, rows, goals, budgetTarget: BUDGET_TARGET, today: TODAY })
  const sets = walletSets(wallets)
  const counted = countableRows(rows, sets)
  const options = { incomeWalletIds: sets.incomeWalletIds, ownMoves: counted.ownMoves }
  const week = (from, to) => counted.rows.filter((t) => t.transaction_date >= from && t.transaction_date <= to)
  const review = compareWeeks(week('2026-12-14', '2026-12-20'), week('2026-12-07', '2026-12-13'), sets.liquidWalletIds, options)
  const days = spendByWeekday(week('2026-12-14', '2026-12-20'), sets.liquidWalletIds, '2026-12-14', TODAY, options)
  return { position, review, days }
}

/** Budget: the month query (positionFrom(month) to month end), viewing this month. */
function budget() {
  const rows = live.filter((t) => t.transaction_date >= positionFrom('2026-12-01') && t.transaction_date <= '2026-12-31')
  const position = monthPosition({ wallets, rows, goals, budgetTarget: BUDGET_TARGET, today: TODAY, month: '2026-12-01' })
  return { position, net: netPosition({ netWorth: position.netWorth, debts, linkedRows }) }
}

/** Ask: what ask-question fetches (every row from positionFrom, voided ones too) through askContext. */
function ask() {
  const rows = transactions.filter((t) => t.transaction_date >= positionFrom(TODAY))
  const ctx = askContext({ wallets, transactions: rows, goals, debts, linkedRows, budgetTarget: BUDGET_TARGET, today: TODAY })
  const run = (name) => runQuery({ function: name }, ctx).result
  return { spent: run('spendThisMonth').spent, income: run('incomeThisMonth').income, safe: run('safeToSpend'), net: run('netWorth'), debts: run('debtsOutstanding') }
}

describe('every surface reads the month the same way', () => {
  it('safe to spend', () => {
    expect(dailyHQ().position.safeToSpend).toBe(EXPECTED.safeToSpend)
    expect(budget().position.safeToSpend).toBe(EXPECTED.safeToSpend)
    expect(ask().safe.safeToSpend).toBe(EXPECTED.safeToSpend)
  })

  it('and its working', () => {
    const working = (p) => [p.liquidBalance, p.committedGoals, p.spokenFor]
    const want = [EXPECTED.liquidBalance, EXPECTED.committedGoals, EXPECTED.spokenFor]
    expect(working(dailyHQ().position)).toEqual(want)
    expect(working(budget().position)).toEqual(want)
    const a = ask().safe
    expect([a.liquidBalance, a.committedGoals, a.spokenFor]).toEqual(want)
  })

  it('spent this month', () => {
    expect(dailyHQ().position.spent).toBe(EXPECTED.spent)
    expect(budget().position.spent).toBe(EXPECTED.spent)
    expect(ask().spent).toBe(EXPECTED.spent)
  })

  it('income this month', () => {
    expect(dailyHQ().position.income).toBe(EXPECTED.income)
    expect(budget().position.income).toBe(EXPECTED.income)
    expect(ask().income).toBe(EXPECTED.income)
  })

  it('net worth and net position', () => {
    expect(dailyHQ().position.netWorth).toBe(EXPECTED.netWorth)
    expect(budget().net).toEqual({ netWorth: EXPECTED.netWorth, iOwe: EXPECTED.iOwe, owedToMe: EXPECTED.owedToMe, inCycles: EXPECTED.inCycles, netPosition: EXPECTED.netPosition })
    expect(ask().net).toEqual(budget().net)
    expect(ask().debts).toEqual({ iOwe: EXPECTED.iOwe, owedToMe: EXPECTED.owedToMe, inCycles: EXPECTED.inCycles })
  })

  it('the week review uses the same definitions', () => {
    const { review, days, position } = dailyHQ()
    expect(review.spent.now).toBe(EXPECTED.thisWeekSpent)
    expect(review.spent.before).toBe(EXPECTED.lastWeekSpent)
    expect(review.income.before).toBe(EXPECTED.lastWeekIncome)
    expect(days.reduce((s, d) => s + d.spent, 0)).toBe(review.spent.now)
    // Both weeks lie inside December here, so the month is at least their sum.
    expect(position.spent).toBeGreaterThanOrEqual(review.spent.now + review.spent.before)
    // Day by day, the week and the month agree on every December day.
    const sets = walletSets(wallets)
    for (const d of days.filter((x) => !x.isFuture)) {
      const one = monthPosition({ wallets, rows: live, goals: [], today: TODAY })
      const onDay = one.rows.filter((t) => t.transaction_date === d.date)
      expect(spendByWeekday(onDay, sets.liquidWalletIds, '2026-12-14', TODAY, one.summaryOptions).find((x) => x.date === d.date).spent).toBe(d.spent)
    }
  })

  it('a page that reads a longer span still agrees', () => {
    const extra = [{ id: 'old', type: 'debit', amount: 6000, category: 'Airtime & Data', wallet_id: 'gtb', transaction_date: '2026-11-01', recipient: 'MTN' }]
    const p = monthPosition({ wallets, rows: [...extra, ...live], goals, budgetTarget: BUDGET_TARGET, today: TODAY })
    expect([p.spent, p.income, p.safeToSpend]).toEqual([EXPECTED.spent, EXPECTED.income, EXPECTED.safeToSpend])
  })
})

describe('the ask-question edge function', () => {
  const source = readFileSync(new URL('../supabase/functions/ask-question/index.ts', import.meta.url), 'utf8')

  it('builds its context with askContext and reads from positionFrom, like the pages', () => {
    expect(source).toMatch(/from '\.\.\/\.\.\/\.\.\/src\/lib\/nlQuery\.js'/)
    expect(source).toMatch(/askContext\(\{/)
    expect(source).toMatch(/gte\('transaction_date', positionFrom\(today\)\)/)
    // No local liquid-wallet rule of its own: that is how Ask drifted before.
    expect(source).not.toMatch(/liquidWalletIds/)
  })
})
