/**
 * One money truth: what "safe to spend", "spent this month", "income this
 * month" and "net worth" mean, worked out once for every surface that shows
 * them (Daily HQ, Budget, the week review and Ask).
 *
 * Before this, Daily HQ subtracted savings goals from safe to spend and
 * Budget did not, refunds were netted on Budget only, Ask counted active
 * wallets only, and a salary the Routine filed as `Cash Received` was not
 * income anywhere but the forecast. Each page now hands this module what it
 * read and shows what comes back.
 *
 * The reading, in order:
 * 1. Rows from `positionFrom(today)`: the month and the 14 days before it,
 *    so a refund or an own-wallet move across the 1st is found whatever span
 *    the caller happened to read. Rows before that are ignored, so two pages
 *    that read different spans still agree.
 * 2. Own-wallet moves are paired (pairOwnMoves) and refunded charges are
 *    dropped with their refunds (excludeRefunded), by what a row did, not
 *    by its category.
 * 3. summarizeMonth's shared reading: income (an unpaired Cash Received
 *    credit on a bank or mobile wallet is income), spent, moved aside.
 * 4. Safe to spend = liquid balance, minus what is still to be saved on
 *    this period's savings goals (goalCommitments, the forecast's own
 *    figure), held to what the month's budget has left. What the budget
 *    holds back is `spokenFor`, so the working always reads
 *    balance - goals - spoken for = safe to spend (never below zero).
 *
 * Pure and plain ESM with `.js` imports: the ask-question edge function
 * (Deno) imports it from here, so Ask cannot drift from the pages.
 */
import { summarizeMonth, safeToSpend, walletSets, pairOwnMoves, LIQUID_TYPES } from './summary.js'
import { excludeRefunded, REFUND_WINDOW_DAYS } from './refunds.js'
import { goalCommitments } from './planning.js'
import { debtTotals, paidTotals } from './debts.js'
import { isYmd, addDays, monthEnd } from './dayMath.js'

/**
 * The monthly budget when Settings has none. One constant: Daily HQ and
 * Budget each carried their own 85,000 before.
 */
export const DEFAULT_BUDGET_TARGET = 85000

/** The first day of `ymd`'s month. */
export function monthStartOf(ymd) {
  return isYmd(ymd) ? `${ymd.slice(0, 8)}01` : null
}

/**
 * The earliest transaction date any money figure for `today`'s month reads.
 * A page that reads from here (or earlier) has every row the figures need.
 * @param {string} today - YYYY-MM-DD, or the first of a viewed month
 */
export function positionFrom(today) {
  const start = monthStartOf(today)
  return start ? addDays(start, -REFUND_WINDOW_DAYS) : null
}

/**
 * Balances by layer, from active wallets only.
 * @returns {{liquid: number, savings: number, investment: number, netWorth: number}}
 */
export function balances(wallets) {
  let liquid = 0
  let savings = 0
  let investment = 0
  for (const w of Array.isArray(wallets) ? wallets : []) {
    if (!w || w.is_active === false) continue
    const b = Number(w.balance) || 0
    if (LIQUID_TYPES.includes(w.type)) liquid += b
    else if (w.type === 'savings') savings += b
    else if (w.type === 'investment') investment += b
  }
  return { liquid, savings, investment, netWorth: liquid + savings + investment }
}

/**
 * Rows ready to be counted: inside [from, to], not voided, refunded pairs
 * removed. The own-wallet pairing is returned beside them, worked out over
 * the same span, so summarizeMonth on any slice (a week, yesterday) still
 * knows a move whose other leg is outside the slice.
 *
 * @param {object[]} rows
 * @param {{liquidWalletIds: Set<string>, cashWalletIds?: Set<string>}} sets - from walletSets
 * @param {{from?: string|null, to?: string|null}} [window]
 * @returns {{rows: object[], ownMoves: Map<object, object>, refunds: Array<{debit: object, credit: object}>, netted: number}}
 */
export function countableRows(rows, sets, { from = null, to = null } = {}) {
  const inWindow = (Array.isArray(rows) ? rows : []).filter(
    (t) => t && !t.voided && (!from || t.transaction_date >= from) && (!to || t.transaction_date <= to),
  )
  const ownMoves = pairOwnMoves(inWindow, sets?.liquidWalletIds || null)
  const { rows: kept, refunds, netted } = excludeRefunded(inWindow, {
    liquidIds: sets?.liquidWalletIds || null,
    cashIds: sets?.cashWalletIds || null,
    ownMoves,
  })
  return { rows: kept, ownMoves, refunds, netted }
}

/**
 * The month's figures and safe to spend, for every surface.
 *
 * @param {object} input
 * @param {object[]} input.wallets - every wallet, active or not
 * @param {object[]} input.rows - transactions covering at least positionFrom(month) to the month's end
 *   (recurrence columns: recipient and description are what pair a refund)
 * @param {object[]} [input.goals] - savings goals (any period; goalCommitments picks the current ones)
 * @param {number|null} [input.budgetTarget] - the month's target; undefined means the default, 0 or null none
 * @param {string} input.today - YYYY-MM-DD, local
 * @param {string} [input.month] - the first of the month to read; today's month by default
 */
export function monthPosition({ wallets = [], rows = [], goals = [], budgetTarget, today, month = null } = {}) {
  const from = monthStartOf(month || today)
  const to = from ? monthEnd(from) : null
  const sets = walletSets(wallets)
  const bal = balances(wallets)
  const target = budgetTarget === undefined ? DEFAULT_BUDGET_TARGET : Number(budgetTarget) || 0

  const counted = countableRows(rows, sets, { from: from ? addDays(from, -REFUND_WINDOW_DAYS) : null, to })
  const monthRows = from ? counted.rows.filter((t) => t.transaction_date >= from && t.transaction_date <= to) : []
  const summaryOptions = { incomeWalletIds: sets.incomeWalletIds, ownMoves: counted.ownMoves }
  const summary = summarizeMonth(monthRows, sets.liquidWalletIds, summaryOptions)
  const refundsNetted = from
    ? counted.refunds.reduce((sum, { credit }) => sum + (credit.transaction_date >= from ? Number(credit.amount) || 0 : 0), 0)
    : 0

  // What is still to be saved this period, one figure per goal (the
  // forecast dates it; here only the total matters).
  const raw = (Array.isArray(rows) ? rows : []).filter((t) => t && !t.voided)
  const byGoal = new Map()
  for (const e of isYmd(today) ? goalCommitments(goals, raw, today, { liquidWalletIds: sets.liquidWalletIds }) : []) {
    const id = e.meta.goalId
    const prev = byGoal.get(id) || { id, title: e.label, amount: 0 }
    prev.amount += e.amount
    byGoal.set(id, prev)
  }
  const goalList = [...byGoal.values()]
  const committedGoals = goalList.reduce((sum, g) => sum + g.amount, 0)

  const safe = safeToSpend({ liquidBalance: bal.liquid, spent: summary.spent, budgetTarget: target, committedGoals })
  const afterGoals = Math.max(0, bal.liquid - committedGoals)

  return {
    month: { from, to },
    liquidBalance: bal.liquid,
    savingsBalance: bal.savings,
    investmentBalance: bal.investment,
    netWorth: bal.netWorth,
    income: summary.income,
    spent: summary.spent,
    movedAside: summary.movedAside,
    byCategory: summary.byCategory,
    refundsNetted,
    goals: goalList,
    committedGoals,
    budgetTarget: target,
    budgetLeft: target > 0 ? Math.max(0, target - summary.spent) : null,
    spokenFor: afterGoals - safe,
    floored: bal.liquid - committedGoals < 0,
    safeToSpend: safe,
    rows: monthRows,
    liquidWalletIds: sets.liquidWalletIds,
    summaryOptions,
  }
}

/**
 * Net position: net worth less what I owe, plus what I am owed and what I
 * have paid into an ajo or esusu round (the owner's decision: contributions
 * are savings still owned, not spending). Same arithmetic as debtTotals,
 * with repayments linked in the ledger counted, and as 057's
 * snapshot_net_worth.
 *
 * @param {{netWorth: number, debts?: object[], linkedRows?: object[]}} input
 */
export function netPosition({ netWorth = 0, debts = [], linkedRows = [] } = {}) {
  const open = (Array.isArray(debts) ? debts : []).filter((d) => d && !d.settled)
  const { iOwe, owedToMe, inCycles } = debtTotals(open, paidTotals(open, linkedRows || []))
  const worth = Number(netWorth) || 0
  return { netWorth: worth, iOwe, owedToMe, inCycles, netPosition: worth - iOwe + owedToMe + inCycles }
}
