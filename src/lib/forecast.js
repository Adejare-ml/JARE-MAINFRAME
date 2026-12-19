/**
 * The payday forecast: what the covered wallets hold, day by day, until
 * money next arrives.
 *
 * Two kinds of prediction, kept apart. Dated events (a bill, a salary, a
 * debt instalment, a savings goal) are predicted one by one, on their dates.
 * Everything else is one number: what a usual day costs, measured over the
 * last eight weeks, with its spread.
 *
 * A row is classified by what it did to the covered total, not by its
 * category. The Routine files a salary and every other credit as
 * `Cash Received`, and the ingest function rewrites a transfer to a stranger
 * as `Uncategorized`, so the category says little about whether money came
 * in, went out, or only moved between the owner's own wallets.
 *
 * Pure: no clock, no network, no storage. Dates are `YYYY-MM-DD` strings and
 * the caller says what today is.
 */

import { isYmd, dayNumber, addDays, diffDays } from './dayMath.js'
import { TRANSFER_CATEGORIES } from './summary.js'
import { excludeRefunded } from './refunds.js'
import { walletAlertStatus } from './health.js'

/** Wallet types whose balance is spending money. */
export const LIQUID_TYPES = ['bank', 'mobile', 'cash']
/** Categories that always mean the owner's own money moving to or from savings. */
export const OWN_SAVING_CATEGORIES = ['Savings Transfer', 'Savings', 'Investment']
export const BASELINE_DAYS = 56
export const MIN_BASELINE_DAYS = 14
export const WINSOR_PERCENTILE = 0.95
export const BAND_Z = 1
export const BILL_LOOKBACK_DAYS = 100
export const INCOME_LOOKBACK_DAYS = 130
export const ARRIVAL_LOOKAHEAD_DAYS = 38
export const HORIZON_MIN_DAYS = 14
export const HORIZON_MAX_DAYS = 45
export const HORIZON_AFTER_ARRIVAL_DAYS = 7
export const FALLBACK_DAYS = 30
export const FALLBACK_MONTH_END_MIN_DAYS = 10
export const MAX_OPEN_DAYS = 3
export const PIN_REPLACES_WITHIN_DAYS = 10
export const BACKTEST_WINDOW_DAYS = 30
export const BACKTEST_WINDOWS = 3
export const LOOKBACK_DAYS = 225
export const SNAPSHOT_LOOKBACK_DAYS = 96
export const LAGOS_OFFSET_MINUTES = 60
export const EXPECTED_INCOME_KEY = 'expected_income'
export const FORECAST_GATE = {
  minWindows: 3,
  maxMedianLowErrorDays: 3, // median |error at the lowest close|, in days of usual spending
  maxWorstLowErrorDays: 7,
  maxBiasDays: 2, // |median signed error|, in days of usual spending
  minBandHit: 0.6, // share of compared days whose actual sat inside the band
  maxUnreviewedShare: 0.25, // unreviewed spending as a share of baseline-window spending
}

const TRANSFER = new Set(TRANSFER_CATEGORIES)
const OWN_SAVING = new Set(OWN_SAVING_CATEGORIES)

/** A category the refund matcher does not skip (its usable() drops every transfer category). */
const NEUTRAL_CATEGORY = 'Miscellaneous'

// ───────────────────────────────────────────────────────────────
// Rows, coverage, baseline
// ───────────────────────────────────────────────────────────────

/** True for a row still waiting in the review queue. Such a row is counted, not left out. */
export function isUnreviewed(t) {
  return t?.reviewed === false
}

/** Nearest rank: sorted[max(0, ceil(p * n) - 1)]; 0 for an empty list. */
export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  // 0.95 * 20 must be rank 19, not 20 because the product came out as 19.000000000000004.
  const rank = Math.ceil(Number((p * sorted.length).toFixed(9)))
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]
}

/** How a covered wallet learns that its balance changed, when that is worth a sentence. */
function walletNote(wallet, now) {
  if (wallet.type === 'cash') return { note: 'cash', daysSince: null }
  // walletAlertStatus answers n/a for a wallet with no sender, but such a
  // wallet only moves when the owner logs by hand, which is worth saying.
  if (!wallet.alert_sender) return { note: 'by_hand', daysSince: null }
  const { status, daysSince } = walletAlertStatus(wallet, now)
  return { note: status === 'quiet' || status === 'never' ? status : null, daysSince }
}

/**
 * Which wallets the forecast speaks for.
 *
 * Covered: liquid and active; their balances are the start balance, the same
 * sum Budget shows as liquid. `liquidIds` is wider: every wallet of a liquid
 * type, active or not, because deactivating a wallet must not turn its past
 * rows into something else.
 *
 * @param {object[]} wallets
 * @param {Date|string|number} [now]
 * @returns {{covered: Array<{id, name, type, balance: number, note: null|'cash'|'by_hand'|'quiet'|'never', daysSince: number|null}>,
 *   excluded: Array<{id, name, type, reason: 'savings'|'investment'|'inactive'}>,
 *   coveredIds: Set<string>, liquidIds: Set<string>, startBalance: number}}
 */
export function coverage(wallets, now = new Date()) {
  const covered = []
  const excluded = []
  const coveredIds = new Set()
  const liquidIds = new Set()
  let startBalance = 0

  for (const wallet of Array.isArray(wallets) ? wallets : []) {
    if (!wallet || typeof wallet !== 'object') continue
    const { id, type } = wallet
    const name = wallet.name || 'Wallet'
    const liquid = LIQUID_TYPES.includes(type)
    if (liquid && id != null) liquidIds.add(id)

    if (wallet.is_active === false) {
      excluded.push({ id, name, type, reason: 'inactive' })
      continue
    }
    if (!liquid) {
      if (type === 'savings' || type === 'investment') excluded.push({ id, name, type, reason: type })
      continue
    }

    const balance = Number(wallet.balance) || 0
    covered.push({ id, name, type, balance, ...walletNote(wallet, now) })
    if (id != null) coveredIds.add(id)
    startBalance += balance
  }

  return { covered, excluded, coveredIds, liquidIds, startBalance }
}

/** Not voided, a positive amount, a direction, a real date (D3). */
function isValidRow(t) {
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
 * @returns {Map<object, object>} each paired row to its partner
 */
function pairOwnMoves(valid, liquid) {
  const candidates = valid.filter((t) => t.wallet_id && (TRANSFER.has(t.category) || t.category === 'Uncategorized'))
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
      if (!liquid.has(debit.wallet_id) && !liquid.has(credit.wallet_id)) continue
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
 * D3 and D4 in one pass: every valid row is put in the class that says what
 * it did to the covered total, then refunded charges and their refunds are
 * taken out of both sides.
 *
 * The lists hold the caller's own row objects, in the caller's order. Nothing
 * is mutated.
 *
 * @param {object[]} transactions
 * @param {{liquidIds: Set<string>, cashIds?: Set<string>}} wallets - history wallets (liquid, active or not) and the cash ones among them
 * @returns {{spend: object[], income: object[], cashSurplus: object[], ownMoves: Array<{id, date: string, signed: number}>,
 *   internalIds: Set<string>, refundsNetted: number}}
 */
export function prepareRows(transactions, { liquidIds, cashIds = new Set() } = {}) {
  const liquid = new Set(liquidIds || [])
  const cash = new Set(cashIds || [])
  const valid = (Array.isArray(transactions) ? transactions : []).filter(isValidRow)
  const partner = pairOwnMoves(valid, liquid)

  let spend = []
  let income = []
  const cashSurplus = []
  const ownMoves = []
  const internalIds = new Set()
  const ownMove = (t) => ({ id: t.id, date: t.transaction_date, signed: t.type === 'credit' ? Number(t.amount) : -Number(t.amount) })

  for (const t of valid) {
    // A row with no wallet is taken as liquid, as Budget's month totals do.
    const here = !t.wallet_id || liquid.has(t.wallet_id)
    const other = partner.get(t)
    if (other) {
      if (here && liquid.has(other.wallet_id)) internalIds.add(t.id)
      // The other wallet is savings or investment: the covered total moved.
      else if (here) ownMoves.push(ownMove(t))
      continue
    }
    if (!here) continue
    if (OWN_SAVING.has(t.category)) {
      ownMoves.push(ownMove(t))
    } else if (t.type === 'credit') {
      // The evening cash check found more than was recorded
      // (CashReconciliation.jsx writes exactly this row): less was spent.
      if (t.category === 'Cash Received' && cash.has(t.wallet_id)) cashSurplus.push(t)
      else income.push(t)
    } else {
      spend.push(t)
    }
  }

  // D4. The refund matcher skips every transfer category, and the Routine
  // files a refund as Cash Received, so it is given copies with a neutral
  // category. The pairs come back as those copies; `origin` leads home.
  const origin = new Map()
  const copies = [...spend, ...income].map((t) => {
    const copy = TRANSFER.has(t.category) ? { ...t, category: NEUTRAL_CATEGORY } : { ...t }
    origin.set(copy, t)
    return copy
  })
  const { refunds, netted } = excludeRefunded(copies)
  if (refunds.length > 0) {
    const dropped = new Set()
    for (const { debit, credit } of refunds) {
      dropped.add(origin.get(debit))
      dropped.add(origin.get(credit))
    }
    spend = spend.filter((t) => !dropped.has(t))
    income = income.filter((t) => !dropped.has(t))
  }

  return { spend, income, cashSurplus, ownMoves, internalIds, refundsNetted: netted }
}

/**
 * What a usual day costs (D7): the mean and spread of daily spending over the
 * last `BASELINE_DAYS` days ending on `to`, with days above the 95th
 * percentile capped at it, so one large purchase does not become the habit.
 *
 * @param {{spend: object[], cashSurplus?: object[], to: string, firstDate?: string, excludeIds?: Set<string>}} input -
 *   `to` is the last fully booked day; `firstDate` the first row on record; `excludeIds` rows forecast as dated events
 * @returns {{insufficient: boolean, days: number, from: string|null, to: string|null, typical: number, sd: number, cap: number, total: number}}
 */
export function spendBaseline({ spend = [], cashSurplus = [], to, firstDate, excludeIds = new Set() } = {}) {
  const none = { insufficient: true, days: 0, from: null, to: null, typical: 0, sd: 0, cap: 0, total: 0 }
  if (!isYmd(to)) return none

  let from = addDays(to, -(BASELINE_DAYS - 1))
  if (isYmd(firstDate) && firstDate > from) from = firstDate
  const days = Math.max(0, diffDays(from, to) + 1)
  if (days < MIN_BASELINE_DAYS) return { ...none, days, from, to }

  const first = dayNumber(from)
  const totals = new Array(days).fill(0)
  const add = (rows, sign) => {
    for (const t of rows || []) {
      if (!t || excludeIds.has(t.id)) continue
      const index = dayNumber(t.transaction_date) - first
      if (index >= 0 && index < days) totals[index] += sign * (Number(t.amount) || 0)
    }
  }
  add(spend, 1)
  add(cashSurplus, -1)
  for (let i = 0; i < days; i++) totals[i] = Math.max(0, totals[i])

  const cap = percentile(totals, WINSOR_PERCENTILE)
  const capped = cap > 0 ? totals.map((total) => Math.min(total, cap)) : totals
  const typical = capped.reduce((sum, v) => sum + v, 0) / days
  const sd = Math.sqrt(capped.reduce((sum, v) => sum + (v - typical) ** 2, 0) / days)
  const total = totals.reduce((sum, v) => sum + v, 0)

  return { insufficient: false, days, from, to, typical, sd, cap, total }
}
