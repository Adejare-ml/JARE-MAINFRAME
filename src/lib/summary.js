// Extension required. Vite and Vitest resolve `./constants`; Node's ESM loader
// does not, and this one missing `.js` made every module that imports this file
// -- including planning.js -- unloadable outside the bundler. CI did not catch
// it because `node --check` parses syntax without resolving imports.
import { ALL_CATEGORIES } from './constants.js'
import { isYmd, diffDays } from './dayMath.js'

/**
 * Month money math, shared by Budget and Daily HQ.
 *
 * Pure functions so the arithmetic is testable -- the previous inline versions
 * were wrong in two ways that a glance could not catch:
 *
 * 1. Transfers counted as spending. The savings exclusion was on the *wallet*,
 *    but a GTBank→PiggyVest transfer writes its debit leg on GTBank, a liquid
 *    wallet, so moving money to savings read as spending it.
 * 2. ATM cash was counted twice: once as the withdrawal debit, then again as
 *    the cash reconciliation logged the cash being spent down -- and the
 *    matching `Cash Received` credits inflated income.
 */

/**
 * Money changing pockets, not changing hands. Excluded from income and
 * spending totals and reported separately as `movedAside`.
 *
 * Both legs of each transfer are here on purpose. A GTBank→PiggyVest move is a
 * debit leg ("Savings Transfer") and a credit leg ("Savings"); an ATM run is
 * "Cash Withdrawal" and "Cash Received". Only the debit side is counted into
 * movedAside, so listing both excludes the credit from income without doubling
 * the total.
 *
 * Adding a transfer-shaped category to constants.js without adding it here
 * makes it count as ordinary income or spending. The test suite asserts every
 * entry below is a real category, which catches the reverse mistake.
 */
export const TRANSFER_CATEGORIES = [
  'Savings Transfer',
  'Savings',
  'Investment',
  'Cash Withdrawal',
  'Cash Received',
  // The generic pair for a move between two of your own wallets that is
  // neither "into savings" nor "out as cash" -- see src/lib/transfers.js.
  'Transfer Out',
  'Transfer In',
]

/** Wallet types whose balance is spending money. */
export const LIQUID_TYPES = ['bank', 'mobile', 'cash']

/** Liquid wallets money is paid into: a credit on one of these can be income. */
export const INCOME_WALLET_TYPES = ['bank', 'mobile']

/** Transfer categories that mean money went into savings or investments. */
export const OWN_SAVING_CATEGORIES = ['Savings Transfer', 'Savings', 'Investment']

const TRANSFER = new Set(TRANSFER_CATEGORIES)

/** Not voided, a positive amount, a direction, a real date (forecast spec D3). */
export function isValidRow(t) {
  if (!t || typeof t !== 'object' || t.voided) return false
  if (t.type !== 'debit' && t.type !== 'credit') return false
  const amount = Number(t.amount)
  return Number.isFinite(amount) && amount > 0 && isYmd(t.transaction_date)
}

function compareIds(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const x = String(a ?? '')
  const y = String(b ?? '')
  return x < y ? -1 : x > y ? 1 : 0
}

function byDateThenId(a, b) {
  if (a.transaction_date !== b.transaction_date) return a.transaction_date < b.transaction_date ? -1 : 1
  return compareIds(a.id, b.id)
}

const kobo = (t) => Math.round(Number(t.amount) * 100)

/**
 * Own-wallet moves: a debit on one wallet and a credit of the same amount on
 * another, a day apart at most. Either leg may have been filed as
 * `Uncategorized` (the ingest function does that to a transfer whose
 * counterparty is not the owner), but not both: two uncategorised rows of
 * the same amount are a coincidence.
 *
 * Pairing decides an own-wallet move, not the category: the Routine files a
 * salary and every other credit as `Cash Received`, so a Cash Received row
 * with no partner is money arriving, and one with a partner is money moving.
 * The forecast (src/lib/forecast.js prepareRows), the month totals below and
 * the refund matcher (src/lib/refunds.js) all ask this one function.
 *
 * @param {object[]} rows - any rows; invalid ones are ignored
 * @param {Iterable<string>|null} [liquidIds] - at least one leg must be on one
 *   of these wallets; null accepts any wallet
 * @returns {Map<object, object>} each paired row to its partner (the caller's own objects)
 */
export function pairOwnMoves(rows, liquidIds = null) {
  const liquid = liquidIds ? new Set(liquidIds) : null
  const candidates = (rows || []).filter(
    (t) => isValidRow(t) && t.wallet_id && (TRANSFER.has(t.category) || t.category === 'Uncategorized'),
  )
  const debits = candidates.filter((t) => t.type === 'debit').sort(byDateThenId)
  const creditsByAmount = new Map()
  for (const credit of candidates.filter((t) => t.type === 'credit').sort(byDateThenId)) {
    const key = kobo(credit)
    if (!creditsByAmount.has(key)) creditsByAmount.set(key, [])
    creditsByAmount.get(key).push(credit)
  }

  const partner = new Map()
  for (const debit of debits) {
    let best = null
    // Credits are in (date, id) order, so the first that fits is the earliest
    // with the lowest id; a same-day one, when there is one, wins over it.
    for (const credit of creditsByAmount.get(kobo(debit)) || []) {
      if (partner.has(credit)) continue
      if (credit.wallet_id === debit.wallet_id) continue
      if (Math.abs(diffDays(debit.transaction_date, credit.transaction_date)) > 1) continue
      if (!TRANSFER.has(debit.category) && !TRANSFER.has(credit.category)) continue
      if (liquid && !liquid.has(debit.wallet_id) && !liquid.has(credit.wallet_id)) continue
      if (credit.transaction_date === debit.transaction_date) {
        best = credit
        break
      }
      if (!best) best = credit
    }
    if (best) {
      partner.set(debit, best)
      partner.set(best, debit)
    }
  }
  return partner
}

/**
 * The wallet sets every money figure is read through.
 *
 * `liquidWalletIds` is every wallet of a liquid type, active or not: a
 * deactivated wallet keeps its history, and dropping it from the counted set
 * erased every past month's spending from it. Balances use active wallets
 * only. `incomeWalletIds` are the bank and mobile ones among them, where an
 * unpaired Cash Received credit is income; `cashWalletIds` the cash ones,
 * where it is the evening cash check finding more than was recorded.
 *
 * @param {object[]} wallets
 * @returns {{liquidWalletIds: Set<string>, incomeWalletIds: Set<string>, cashWalletIds: Set<string>}}
 */
export function walletSets(wallets) {
  const liquidWalletIds = new Set()
  const incomeWalletIds = new Set()
  const cashWalletIds = new Set()
  for (const w of wallets || []) {
    if (!w || w.id == null) continue
    if (LIQUID_TYPES.includes(w.type)) liquidWalletIds.add(w.id)
    if (INCOME_WALLET_TYPES.includes(w.type)) incomeWalletIds.add(w.id)
    if (w.type === 'cash') cashWalletIds.add(w.id)
  }
  return { liquidWalletIds, incomeWalletIds, cashWalletIds }
}

/**
 * Summarise a month of transactions.
 *
 * Two readings, chosen by the third argument:
 *
 * - Without `incomeWalletIds` (the reading before 057): every transfer
 *   category is a transfer, so a salary the Routine filed as `Cash Received`
 *   is not income.
 * - With it (every surface since "one money truth"): rows are first paired
 *   into own-wallet moves (pairOwnMoves). A paired row is a move, whatever
 *   its category, its debit leg counted once into `movedAside`. An unpaired
 *   `Cash Received` credit on a bank or mobile wallet is income. Every other
 *   transfer category is a transfer, as before.
 *
 * @param {Array<{type: string, amount: number|string, category?: string, wallet_id?: string}>} transactions
 *   rows already scoped to the month (TRANSACTION_SUMMARY_COLUMNS shape)
 * @param {Set<string>} liquidWalletIds - wallets counted toward income/spending;
 *   rows with no wallet_id are treated as liquid (legacy manual rows)
 * @param {{incomeWalletIds?: Set<string>|null, ownMoves?: Map<object, object>|Set<object>|null}} [options] -
 *   `ownMoves` is the pairing worked out over a wider span (countableRows),
 *   so a move across the month boundary is still a move; without it the
 *   pairing is worked out over `transactions`
 * @returns {{income: number, spent: number, movedAside: number, byCategory: Array<{category: string, total: number}>}}
 */
export function summarizeMonth(transactions, liquidWalletIds, { incomeWalletIds = null, ownMoves = null } = {}) {
  let income = 0
  let spent = 0
  let movedAside = 0
  const byCategory = new Map()
  const shared = Boolean(incomeWalletIds || ownMoves)
  const paired = shared ? ownMoves || pairOwnMoves(transactions, liquidWalletIds) : null

  for (const t of transactions || []) {
    // Belt and braces: the queries filter voided rows too, but a totals
    // function that trusts its caller is one forgotten filter away from
    // reporting money that was explicitly struck off.
    if (t.voided) continue

    const amount = Number(t.amount) || 0
    if (amount <= 0) continue
    if (t.wallet_id && liquidWalletIds && !liquidWalletIds.has(t.wallet_id)) continue

    if (paired && paired.has(t)) {
      // An own-wallet move, whatever either leg was filed as.
      if (t.type === 'debit') movedAside += amount
      continue
    }

    if (
      shared &&
      t.type === 'credit' &&
      t.category === 'Cash Received' &&
      t.wallet_id &&
      incomeWalletIds?.has(t.wallet_id)
    ) {
      // Unpaired: the Routine's category for a salary and every other credit.
      income += amount
      continue
    }

    if (TRANSFER_CATEGORIES.includes(t.category)) {
      // Count each transfer once. A cash withdrawal is a debit leg
      // (Cash Withdrawal) and a credit leg (Cash Received); summing both sides
      // would double the amount "moved aside".
      if (t.type === 'debit') movedAside += amount
      continue
    }

    if (t.type === 'credit') {
      income += amount
    } else if (t.type === 'debit') {
      spent += amount
      const key = t.category || 'Uncategorized'
      byCategory.set(key, (byCategory.get(key) || 0) + amount)
    }
  }

  return {
    income,
    spent,
    movedAside,
    byCategory: [...byCategory.entries()]
      .map(([category, total]) => ({ category, total }))
      .sort((a, b) => b.total - a.total),
  }
}

/** Categories below this share of spending fold into "Other" in the breakdown. */
const OTHER_THRESHOLD = 0.03

/**
 * Shape category totals for a proportional-bar breakdown.
 *
 * @param {Array<{category: string, total: number}>} byCategory - from summarizeMonth
 * @param {Record<string, number>} [budgetByCategory] - category -> monthly
 *   target, from category_budgets. A row whose category has a target gains
 *   `target`/`overBudget`; every other row is unchanged, so a caller that
 *   passes nothing (every one before this stage) sees identical output.
 *   "Other" never gets one -- it is several categories folded together, and
 *   there is no single target to measure it against.
 * @returns {Array<{category: string, total: number, share: number, target?: number, overBudget?: boolean}>}
 */
export function breakdownRows(byCategory, budgetByCategory = {}) {
  const grandTotal = (byCategory || []).reduce((sum, c) => sum + c.total, 0)
  if (grandTotal <= 0) return []

  const rows = []
  let other = 0

  for (const c of byCategory) {
    if (c.total / grandTotal < OTHER_THRESHOLD) {
      other += c.total
      continue
    }
    const row = { ...c, share: c.total / grandTotal }
    const target = budgetByCategory?.[c.category]
    if (target != null && target > 0) {
      row.target = target
      row.overBudget = c.total > target
    }
    rows.push(row)
  }

  if (other > 0) rows.push({ category: 'Other', total: other, share: other / grandTotal })
  return rows
}

/**
 * How much a category has actually cost, averaged across a window of past
 * months -- "you usually spend about this much here," to read beside this
 * month's own figure.
 *
 * Absent months count as zero for a category, not as "no data": a category
 * that only appears in one of three months genuinely averaged less over that
 * window, and dividing by the months that mentioned it would inflate every
 * irregular expense into looking routine.
 *
 * @param {Array<Array<object>>} monthsOfTransactions - one array of
 *   transactions per past month, already scoped by the caller (this function
 *   does no date math -- summarizeMonth's own "caller scopes the rows"
 *   convention, so this stays decoupled from how "a month" gets bucketed)
 * @param {Set<string>} liquidWalletIds
 * @param {object} [options] - passed to summarizeMonth
 * @returns {Array<{category: string, average: number}>}
 */
export function categoryAverages(monthsOfTransactions, liquidWalletIds, options = {}) {
  const months = Array.isArray(monthsOfTransactions) ? monthsOfTransactions : []
  if (months.length === 0) return []

  const totals = new Map()
  for (const monthRows of months) {
    const { byCategory } = summarizeMonth(monthRows, liquidWalletIds, options)
    for (const { category, total } of byCategory) {
      totals.set(category, (totals.get(category) || 0) + total)
    }
  }

  return [...totals.entries()]
    .map(([category, sum]) => ({ category, average: sum / months.length }))
    .sort((a, b) => b.average - a.average)
}

/**
 * Daily burn and days of runway.
 *
 * Held back for the first two days of a month: one airtime purchase on the 1st
 * reads as a month-long burn rate and produces a terrifying nonsense number.
 * Capped at 90 because beyond that the figure stops being information.
 *
 * @param {number} liquidBalance
 * @param {number} spent - this month, transfers already excluded
 * @param {number} dayOfMonth - 1-31
 * @returns {{dailyBurn: number, daysOfRunway: number|null, capped: boolean} | null}
 */
export function runway(liquidBalance, spent, dayOfMonth) {
  if (dayOfMonth < 3) return null
  const dailyBurn = spent / dayOfMonth
  if (dailyBurn <= 0) return { dailyBurn: 0, daysOfRunway: null, capped: false }

  const days = Math.floor(Math.max(0, liquidBalance) / dailyBurn)
  return { dailyBurn, daysOfRunway: Math.min(days, 90), capped: days > 90 }
}

/**
 * One number: money actually free to spend right now.
 *
 * `runway` above answers "at this rate, how many days until zero" -- a
 * trend. This answers the different question a budgeting app exists to
 * answer: not a trend, a number to check before buying something today.
 *
 * The tighter of two constraints, never their sum: money already earmarked
 * for a savings goal is not free even if the month's budget has room left,
 * and a healthy bank balance does not make an already-blown budget safe to
 * keep spending against. Never negative -- a number a user would read as "you
 * owe money to yourself" is not what this is for; `runway`/`dailyBurn`
 * already carry that signal.
 *
 * @param {object} params
 * @param {number} params.liquidBalance - current total across liquid wallets
 * @param {number} [params.spent] - this month, transfers already excluded (summarizeMonth().spent)
 * @param {number|null} [params.budgetTarget] - monthly spending ceiling, or none set
 * @param {number} [params.committedGoals] - sum of what is still owed toward
 *   active, unmet savings goals this period -- the caller computes this from
 *   goalProgress() per goal; kept out of this function so summary.js stays
 *   decoupled from the goals table.
 * @returns {number}
 */
export function safeToSpend({ liquidBalance, spent = 0, budgetTarget = null, committedGoals = 0 }) {
  const afterGoals = Math.max(0, (Number(liquidBalance) || 0) - (Number(committedGoals) || 0))

  if (!budgetTarget || budgetTarget <= 0) return afterGoals

  const budgetLeft = Math.max(0, budgetTarget - (Number(spent) || 0))
  return Math.min(afterGoals, budgetLeft)
}

/**
 * How this month's spending compares to where a steady pace through the
 * month would put it -- the "spending line" a flat percent-of-budget figure
 * cannot show: 40% spent reads the same on the 5th as on the 25th, and only
 * one of those is a problem.
 *
 * @param {number|null} budgetTarget - null/0/unset reported as no pace to compare against
 * @param {number} spent - this month so far
 * @param {number} dayOfMonth - 1-31
 * @param {number} daysInMonth - the length of the month being evaluated; the
 *   caller's job, not this function's, to avoid this quietly defaulting to
 *   "whatever month it happens to be when the code runs" for a figure that
 *   might be about a different one.
 * @returns {{expectedByToday: number, aheadBy: number, onTrack: boolean} | null}
 */
export function budgetPace(budgetTarget, spent, dayOfMonth, daysInMonth) {
  if (!budgetTarget || budgetTarget <= 0) return null
  if (!daysInMonth || daysInMonth <= 0) return null

  const expectedByToday = (budgetTarget / daysInMonth) * Math.min(dayOfMonth, daysInMonth)
  const aheadBy = (Number(spent) || 0) - expectedByToday

  return { expectedByToday, aheadBy, onTrack: aheadBy <= 0 }
}

/** True for categories the app knows; used by tests to keep TRANSFER_CATEGORIES honest. */
export function isKnownCategory(category) {
  return ALL_CATEGORIES.includes(category)
}
