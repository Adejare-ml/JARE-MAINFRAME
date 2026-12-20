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

import { isYmd, dayNumber, addDays, diffDays, monthEnd, addMonthsClamped, eachDay, ymdAtOffset } from './dayMath.js'
import { TRANSFER_CATEGORIES } from './summary.js'
import { excludeRefunded } from './refunds.js'
import { detectRecurring } from './recurring.js'
import { SLACK_DAYS, billKey, payeeKey, detectIncome, scheduleOccurrences } from './schedule.js'
import { debtEvents, paidTotals, isRotating, outstanding, cycleStatus } from './debts.js'
import { goalCommitments } from './planning.js'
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

// ───────────────────────────────────────────────────────────────
// Pinned income
// ───────────────────────────────────────────────────────────────

/**
 * The owner's pin as stored in `user_settings` (one JSON text value).
 * A missing, unreadable or impossible value means "no pin".
 * @param {string|null} value
 * @returns {{date: string, amount: number, repeat: 'none'|'monthly'}|null}
 */
export function parseExpectedIncome(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let raw
  try {
    raw = JSON.parse(value)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const amount = typeof raw.amount === 'number' ? raw.amount : NaN
  if (!isYmd(raw.date) || !Number.isFinite(amount) || !(amount > 0)) return null
  return { date: raw.date, amount, repeat: raw.repeat === 'monthly' ? 'monthly' : 'none' }
}

/** The JSON text to store: `{"v":1,"date":"2026-12-27","amount":420000,"repeat":"monthly"}`. */
export function serializeExpectedIncome(pin) {
  return JSON.stringify({
    v: 1,
    date: pin.date,
    amount: Number(pin.amount),
    repeat: pin.repeat === 'monthly' ? 'monthly' : 'none',
  })
}

/**
 * What the pin form must hold before it is saved. A one-off pin cannot be in
 * the past; a monthly one may be, because it rolls forward.
 * @returns {{ok: boolean, errors: {date?: string, amount?: string}}}
 */
export function validateExpectedIncome({ date, amount, repeat } = {}, today) {
  const errors = {}
  if (!isYmd(date)) errors.date = 'Pick a date'
  else if (repeat !== 'monthly' && isYmd(today) && date < today) errors.date = 'Pick today or a later date'
  // The form may hand over what was typed; '' and words are not an amount.
  const value = typeof amount === 'string' && amount.trim() !== '' ? Number(amount) : typeof amount === 'number' ? amount : NaN
  if (!Number.isFinite(value) || !(value > 0)) errors.amount = 'Enter an amount above zero'
  return { ok: Object.keys(errors).length === 0, errors }
}

/**
 * The dates the pin stands for inside [today, to].
 * @returns {{occurrences: string[], expired: boolean}} expired: a one-off pin whose date has passed
 */
export function pinnedOccurrences(pin, { today, to } = {}) {
  const none = { occurrences: [], expired: false }
  if (!pin || !isYmd(pin.date) || !isYmd(today) || !isYmd(to)) return none

  if (pin.repeat !== 'monthly') {
    if (pin.date < today) return { occurrences: [], expired: true }
    return pin.date <= to ? { occurrences: [pin.date], expired: false } : none
  }

  // Always the pin's own day of month, so the 31st is the 31st again after February.
  const dayOfMonth = Number(pin.date.slice(8, 10))
  const occurrences = []
  let cursor = pin.date
  for (let i = 0; i < 1200 && cursor && cursor < today; i++) cursor = addMonthsClamped(cursor, 1, dayOfMonth)
  for (let i = 0; i < 100 && cursor && cursor >= today && cursor <= to; i++) {
    occurrences.push(cursor)
    cursor = addMonthsClamped(cursor, 1, dayOfMonth)
  }
  return { occurrences, expired: false }
}

// ───────────────────────────────────────────────────────────────
// Day-zero timing
// ───────────────────────────────────────────────────────────────

/**
 * The last day whose spending is believed to be fully in the balances.
 *
 * Bank alerts are read once a day, in the morning. When that has run today,
 * everything up to yesterday is booked. When it has not, the day before the
 * last run is the last complete one, and never more than `MAX_OPEN_DAYS` back:
 * a job that has been down for a week does not make the whole week a guess.
 *
 * @param {{today: string, lastAuditDate: string|null}} input - local date of the newest ok 'claude-audit' run
 * @returns {string|null}
 */
export function settledThrough({ today, lastAuditDate } = {}) {
  const yesterday = addDays(today, -1)
  if (!isYmd(lastAuditDate) || lastAuditDate >= today) return yesterday
  const beforeAudit = addDays(lastAuditDate, -1)
  const earliest = addDays(today, -MAX_OPEN_DAYS)
  return beforeAudit > earliest ? beforeAudit : earliest
}

// ───────────────────────────────────────────────────────────────
// Events
// ───────────────────────────────────────────────────────────────

/** How close an amount must be, and how far around the due date a payment may fall, per source (5.5). */
const SETTLE_BILL_TOLERANCE = 0.05
const SETTLE_INCOME_TOLERANCE = 0.25
const SETTLE_PIN = { tolerance: 0.25, lookBackDays: 7 }
const SETTLE_DEBT = { tolerance: 0.1, lookBackDays: 10 }
const SETTLE_PAYOUT = { tolerance: 0.1, lookBackDays: 7 }
/** A pin and a detected income of about the same size are the same money. */
const PIN_SAME_AMOUNT_TOLERANCE = 0.25
/** A debt payment and a detected bill this close in amount and date are the same payment. */
const DEBT_BILL_AMOUNT_TOLERANCE = 0.05
const DEBT_BILL_WITHIN_DAYS = 5

const DEBT_CATEGORY = { rotating: 'Ajo / Esusu', loan: 'Loan Repayment' }
const PIN_LABEL = 'Expected income'

/** One shape for every source, with the keys always in this order. */
function makeEvent({ id, date, amount, direction, kind, label, source, certainty, overdue = false, originalDate = null, bankDate = null, meta = {} }) {
  return { id, date, amount, direction, kind, label, source, certainty, overdue, originalDate, bankDate, meta }
}

function compareEvents(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1
  if (a.direction !== b.direction) return a.direction === 'in' ? -1 : 1
  const x = String(a.label ?? '')
  const y = String(b.label ?? '')
  return x < y ? -1 : x > y ? 1 : 0
}

/**
 * The first unused ledger row that already settles an expected occurrence, or null.
 *
 * A row settles an occurrence when it is not in `used`, `match(row)` is true,
 * its amount is within `tolerance` of the expected one, and it is dated from
 * `lookBackDays` before the due date up to today. The due date of an overdue
 * occurrence is its original date. Only near occurrences are checked at all:
 * overdue ones and those due within `nearDays` (the same number as
 * `lookBackDays` for every source), so last month's payment cannot settle
 * next month's.
 *
 * @param {{date: string, amount: number, overdue?: boolean, originalDate?: string|null}} occurrence
 * @param {object[]} rows
 * @param {{today: string, lookBackDays: number, nearDays?: number, tolerance: number, match?: (row: object) => boolean, used?: Set<string>}} rule
 * @returns {object|null}
 */
export function findSettlingRow(occurrence, rows, { today, lookBackDays = 0, nearDays = lookBackDays, tolerance = 0, match = () => true, used = new Set() } = {}) {
  if (!occurrence || !isYmd(today) || !isYmd(occurrence.date)) return null
  const due = isYmd(occurrence.originalDate) ? occurrence.originalDate : occurrence.date
  if (!occurrence.overdue && occurrence.date > addDays(today, nearDays)) return null

  const from = addDays(due, -lookBackDays)
  const expected = Number(occurrence.amount)
  const slack = tolerance * expected
  for (const row of rows || []) {
    if (!row || used.has(row.id)) continue
    const date = row.transaction_date
    if (!(date >= from && date <= today)) continue
    if (!(Math.abs(Number(row.amount) - expected) <= slack)) continue
    if (match(row)) return row
  }
  return null
}

/** The payee half of a detectIncome key (`${payeeKey || 'unnamed'}::${wallet}`); '' when the cluster has no name. */
function incomeClusterPayee(key) {
  const text = String(key ?? '')
  const cut = text.lastIndexOf('::')
  const named = cut === -1 ? text : text.slice(0, cut)
  return named === 'unnamed' ? '' : named
}

/** Whether a debit is a payment on this debt: linked to it, else to its payee, else filed under its kind. */
function debtPaymentMatcher(debt) {
  const needle = String(debt?.match_payee || '').trim().toLowerCase()
  const category = isRotating(debt?.kind) ? DEBT_CATEGORY.rotating : DEBT_CATEGORY.loan
  return (row) => {
    // A row linked to a debt belongs to that debt and to no other.
    if (row.debt_id != null) return row.debt_id === debt.id
    if (needle && `${row.recipient || ''} ${row.description || ''}`.toLowerCase().includes(needle)) return true
    return row.category === category
  }
}

/**
 * Merge every source into one sorted list, drop what the ledger shows already
 * happened, remove double counting.
 *
 * Sources: detected bills, detected income, the owner's pin, the debts table
 * and savings goals. The last three have no history, so a replay (`mode:
 * 'replay'`) uses only the first two.
 *
 * @param {{today: string, to: string, mode?: 'live'|'replay', bills?: object[], incomes?: object[],
 *   pin?: {date: string, amount: number, repeat: string}|null, debts?: object[], paidByDebt?: Record<string, number>,
 *   goals?: object[], transactions?: object[], prep?: {spend: object[], income: object[]}, liquidIds?: Set<string>}} input
 * @returns {{events: Array<{id, date, amount, direction: 'in'|'out', kind: 'bill'|'income'|'debt'|'ajo'|'payout'|'goal',
 *     label, source: 'detected'|'pinned'|'debt'|'goal', certainty: 'firm'|'detected', overdue: boolean,
 *     originalDate: string|null, bankDate: string|null, meta: object}>,
 *   settledRowIds: Set<string>,
 *   notCounted: {receivables: object[], overdueDebts: object[], undatedDebts: number,
 *     lapsedBills: Array<{label, lastDate}>, lapsedIncome: Array<{label, lastDate}>,
 *     lateIncome: Array<{label, originalDate, amount}>, pinArrived: {date, amount}|null, pinExpired: boolean}}}
 */
export function buildEvents({
  today,
  to,
  mode = 'live',
  bills = [],
  incomes = [],
  pin = null,
  debts = [],
  paidByDebt = {},
  goals = [],
  transactions = [],
  prep = null,
  liquidIds = null,
} = {}) {
  const settledRowIds = new Set()
  const notCounted = {
    receivables: [],
    overdueDebts: [],
    undatedDebts: 0,
    lapsedBills: [],
    lapsedIncome: [],
    lateIncome: [],
    pinArrived: null,
    pinExpired: false,
  }
  if (!isYmd(today) || !isYmd(to)) return { events: [], settledRowIds, notCounted }

  const live = mode !== 'replay'
  const spend = prep?.spend || []
  const income = prep?.income || []
  const liquid = new Set(liquidIds || [])

  /** The row that already paid this occurrence, marked used; null when it is still to come. */
  const settle = (occurrence, rows, rule) => {
    const row = findSettlingRow(occurrence, rows, { today, used: settledRowIds, ...rule })
    if (row) settledRowIds.add(row.id)
    return row
  }

  // 1. Detected bills. A near one may already be paid from another wallet,
  // which puts the payment outside the cluster.
  let billEvents = []
  for (const c of bills || []) {
    if (!c || c.type !== 'debit') continue
    const { occurrences, lapsed } = scheduleOccurrences(c, { today, to, lateOffset: 0 })
    if (lapsed) {
      notCounted.lapsedBills.push({ label: c.label, lastDate: c.lastDate })
      continue
    }
    const payee = payeeKey({ recipient: c.label })
    const rule = {
      lookBackDays: SLACK_DAYS[c.interval] ?? 0,
      tolerance: SETTLE_BILL_TOLERANCE,
      match: (row) => payee !== '' && row.transaction_date > c.lastDate && payeeKey(row) === payee,
    }
    for (const o of occurrences) {
      const event = makeEvent({
        id: `bill:${c.key}:${o.originalDate || o.date}`,
        date: o.date,
        amount: c.amount,
        direction: 'out',
        kind: 'bill',
        label: c.label,
        source: 'detected',
        certainty: 'detected',
        overdue: o.overdue,
        originalDate: o.originalDate,
        meta: { key: c.key },
      })
      if (!settle(event, spend, rule)) billEvents.push(event)
    }
  }

  // 2. Detected income. Counted on from the latest it has been seen to
  // arrive; one that is already late is drawn from tomorrow and not counted on.
  let incomeEvents = []
  const incomeRules = new Map()
  for (const c of incomes || []) {
    if (!c) continue
    const { occurrences, lapsed } = scheduleOccurrences(c, { today, to, lateOffset: 1 })
    if (lapsed) {
      notCounted.lapsedIncome.push({ label: c.label, lastDate: c.lastDate })
      continue
    }
    const payee = incomeClusterPayee(c.key)
    const lateDays = Number.isFinite(c.lateDays) ? c.lateDays : 0
    const rule = {
      lookBackDays: SLACK_DAYS[c.interval] ?? 0,
      tolerance: SETTLE_INCOME_TOLERANCE,
      match: (row) => payee !== '' && row.transaction_date > c.lastDate && payeeKey(row) === payee,
    }
    for (const o of occurrences) {
      const meta = { key: c.key, interval: c.interval, lateDays }
      if (o.overdue) meta.late = true
      const event = makeEvent({
        id: `income:${c.key}:${o.originalDate || o.date}`,
        date: o.date,
        amount: c.amount,
        direction: 'in',
        kind: 'income',
        label: c.label,
        source: 'detected',
        certainty: 'detected',
        overdue: o.overdue,
        originalDate: o.originalDate,
        bankDate: o.overdue ? null : addDays(o.date, lateDays),
        meta,
      })
      incomeEvents.push(event)
      incomeRules.set(event, rule)
    }
  }

  // 3. The pin (live only). A detected income beside a pinned date is the
  // same money, so the pin stands in for it: always when the pin repeats
  // monthly, and for a one-off pin only when the amounts agree (a client
  // payment pinned for the 22nd must not delete the salary on the 28th).
  // This is decided against every pinned date, arrived or not, and before
  // anything is settled: otherwise a salary that came early under an
  // unfamiliar narration would settle one of the two and leave the other
  // standing as money still to come.
  let pinEvents = []
  if (live && pin) {
    const { occurrences, expired } = pinnedOccurrences(pin, { today, to })
    notCounted.pinExpired = expired
    const amount = Number(pin.amount)
    const monthly = pin.repeat === 'monthly'
    pinEvents = occurrences.map((date) =>
      makeEvent({
        id: `pin:${date}`,
        date,
        amount,
        direction: 'in',
        kind: 'income',
        label: PIN_LABEL,
        source: 'pinned',
        certainty: 'firm',
        bankDate: date,
        meta: { repeat: monthly ? 'monthly' : 'none' },
      }),
    )
    const replaced = (event) =>
      pinEvents.some(
        (pinned) =>
          Math.abs(diffDays(pinned.date, event.originalDate || event.date)) <= PIN_REPLACES_WITHIN_DAYS &&
          (monthly || Math.abs(event.amount - amount) <= PIN_SAME_AMOUNT_TOLERANCE * Math.max(event.amount, amount)),
      )
    incomeEvents = incomeEvents.filter((event) => !replaced(event))
  }

  incomeEvents = incomeEvents.filter((event) => !settle(event, income, incomeRules.get(event)))
  pinEvents = pinEvents.filter((event) => {
    const row = settle(event, income, SETTLE_PIN)
    if (row && !notCounted.pinArrived) notCounted.pinArrived = { date: row.transaction_date, amount: Number(row.amount) }
    return !row
  })

  // 4. Debts (live only). Nothing in the app advances a due date when a
  // payment is made, so whether an instalment has been paid is read from the
  // ledger here.
  let debtOut = []
  const debtIn = []
  const openDebts = new Map()
  if (live) {
    for (const debt of debts || []) {
      if (debt && !debt.settled && debt.id != null) openDebts.set(debt.id, debt)
    }
    const fromDebts = debtEvents(debts, {
      now: new Date(`${today}T12:00:00`),
      horizonDays: diffDays(today, to),
      paidByDebt: paidByDebt || {},
    })
    notCounted.receivables = fromDebts.notCounted.receivables
    notCounted.overdueDebts = fromDebts.notCounted.overdue
    notCounted.undatedDebts = fromDebts.notCounted.undated

    const historyDebits = (transactions || []).filter(
      (t) => isValidRow(t) && t.type === 'debit' && (!t.wallet_id || liquid.has(t.wallet_id)),
    )
    for (const e of fromDebts.events) {
      if (e.direction === 'in') {
        const event = makeEvent({ ...e, bankDate: e.date })
        if (!settle(event, income, SETTLE_PAYOUT)) debtIn.push(event)
      } else {
        const event = makeEvent(e)
        const debt = openDebts.get(e.meta?.debtId)
        if (!settle(event, historyDebits, { ...SETTLE_DEBT, match: debtPaymentMatcher(debt) })) debtOut.push(event)
      }
    }

    // 5. A debt and a bill cluster can describe the same payments.
    // A cluster whose rows are linked to an open debt is that debt: it knows
    // the cadence the debts table does not store, so its dates are kept, under
    // the debt's name, for as long as the debt has anything left to pay.
    const linkedDebt = new Map() // cluster key -> debt
    const billKeys = new Set(billEvents.map((e) => e.meta.key))
    for (const row of spend) {
      if (row.debt_id == null || !openDebts.has(row.debt_id)) continue
      const key = billKey(row)
      if (billKeys.has(key) && !linkedDebt.has(key)) linkedDebt.set(key, openDebts.get(row.debt_id))
    }
    if (linkedDebt.size > 0) {
      const budget = new Map() // debt id -> what is still to pay, or how many rounds
      billEvents = billEvents
        .slice()
        .sort(compareEvents)
        .flatMap((event) => {
          const debt = linkedDebt.get(event.meta.key)
          if (!debt) return [event]
          const rotating = isRotating(debt.kind)
          if (!budget.has(debt.id)) {
            const rounds = cycleStatus(debt)?.roundsLeft
            budget.set(debt.id, rotating ? (Number.isFinite(rounds) ? rounds + 1 : Infinity) : outstanding(debt, paidByDebt?.[debt.id]))
          }
          const left = budget.get(debt.id)
          if (!(left > 0)) return []
          const amount = rotating ? event.amount : Math.min(event.amount, left)
          budget.set(debt.id, rotating ? left - 1 : left - amount)
          return [
            makeEvent({
              ...event,
              amount,
              kind: rotating ? 'ajo' : 'debt',
              label: String(debt.counterparty || '').trim() || event.label,
              meta: { ...event.meta, debtId: debt.id },
            }),
          ]
        })
      const linkedIds = new Set([...linkedDebt.values()].map((debt) => debt.id))
      debtOut = debtOut.filter((e) => !linkedIds.has(e.meta.debtId))
    }
    // Otherwise a debt payment and a bill of the same size a few days apart
    // are one payment seen twice: the debt's own date stays.
    for (const e of debtOut) {
      let nearest = -1
      let nearestGap = Infinity
      billEvents.forEach((bill, index) => {
        if (bill.kind !== 'bill') return
        if (Math.abs(bill.amount - e.amount) > DEBT_BILL_AMOUNT_TOLERANCE * e.amount) return
        const gap = Math.abs(diffDays(e.date, bill.date))
        if (gap <= DEBT_BILL_WITHIN_DAYS && gap < nearestGap) {
          nearest = index
          nearestGap = gap
        }
      })
      if (nearest !== -1) billEvents.splice(nearest, 1)
    }
  }

  // 6. Savings goals (live only).
  const goalEvents = live
    ? goalCommitments(goals, transactions, today, { liquidWalletIds: liquidIds }).map((e) => makeEvent(e))
    : []

  // 7.
  const events = [...billEvents, ...incomeEvents, ...pinEvents, ...debtOut, ...debtIn, ...goalEvents]
    .filter((e) => e.date >= today && e.date <= to)
    .sort(compareEvents)

  for (const e of events) {
    if (e.meta.late) notCounted.lateIncome.push({ label: e.label, originalDate: e.originalDate, amount: e.amount })
  }

  return { events, settledRowIds, notCounted }
}

// ───────────────────────────────────────────────────────────────
// Projection and allowance
// ───────────────────────────────────────────────────────────────

/** A projection never runs longer than this, whatever it is asked for. */
const MAX_PROJECTION_DAYS = 400
/** A "this would last to" date further out than this says nothing useful. */
const LASTS_UNTIL_MAX_DAYS = 365

const sumAmounts = (events) => events.reduce((sum, e) => sum + (Number(e.amount) || 0), 0)

/**
 * How far ahead to look. A week past the main arrival when one is in sight
 * (never under two weeks or over 45 days); otherwise to the end of the month,
 * or 30 days when the month end is too close to be worth a forecast.
 *
 * @param {{today: string, arrivalDate?: string|null}} input
 * @returns {{days: number, end: string, mode: 'arrival'|'monthEnd'|'days30'}}
 */
export function chooseHorizon({ today, arrivalDate = null } = {}) {
  const until = isYmd(arrivalDate) ? diffDays(today, arrivalDate) : NaN
  if (until >= 0 && until <= ARRIVAL_LOOKAHEAD_DAYS) {
    const days = Math.min(HORIZON_MAX_DAYS, Math.max(HORIZON_MIN_DAYS, until + HORIZON_AFTER_ARRIVAL_DAYS))
    return { days, end: addDays(today, days), mode: 'arrival' }
  }
  const end = monthEnd(today)
  const toMonthEnd = diffDays(today, end)
  if (toMonthEnd >= FALLBACK_MONTH_END_MIN_DAYS) return { days: toMonthEnd, end, mode: 'monthEnd' }
  return { days: FALLBACK_DAYS, end: addDays(today, FALLBACK_DAYS), mode: 'days30' }
}

/**
 * The covered balance day by day (D9), as end-of-day values with day 0 = today.
 *
 * Each day: a usual day's spending comes off first (`pre`), then dated money
 * out (`trough`, the lowest the day gets), then dated money in (`value`, the
 * close). The usual range around the close widens with the square root of
 * the days not yet booked.
 *
 * Live, today is a spending day (`dayZeroSpend`, by default a whole usual
 * day) and one day is already open. A replay starts from a closed day:
 * `dayZeroSpend: 0, openDays: 0`.
 *
 * @param {{startBalance: number, today: string, horizonDays: number, events?: object[], typicalDaily: number, sd: number,
 *   dayZeroSpend?: number, openDays?: number, z?: number}} input
 * @returns {Array<{i: number, date: string, pre: number, trough: number, value: number, low: number, high: number,
 *   inflow: number, outflow: number, events: object[]}>} horizonDays + 1 entries
 */
export function projectBalance({
  startBalance,
  today,
  horizonDays,
  events = [],
  typicalDaily,
  sd,
  dayZeroSpend = typicalDaily,
  openDays = 1,
  z = BAND_Z,
} = {}) {
  if (!isYmd(today) || !Number.isFinite(horizonDays) || horizonDays < 0) return []
  const length = Math.min(Math.floor(horizonDays), MAX_PROJECTION_DAYS) + 1
  const typical = Number(typicalDaily) || 0
  const deviation = Number(sd) || 0
  const open = Number(openDays) || 0

  const byDate = new Map()
  for (const event of events || []) {
    if (!event || !isYmd(event.date)) continue
    if (!byDate.has(event.date)) byDate.set(event.date, [])
    byDate.get(event.date).push(event)
  }

  const days = []
  let previous = Number(startBalance) || 0
  for (let i = 0; i < length; i++) {
    const date = addDays(today, i)
    const dated = byDate.get(date) || []
    const outflow = sumAmounts(dated.filter((e) => e.direction === 'out'))
    const inflow = sumAmounts(dated.filter((e) => e.direction === 'in'))
    const pre = previous - (i === 0 ? Number(dayZeroSpend) || 0 : typical)
    // Money out lands before money in: the day's lowest moment is what matters.
    const trough = pre - outflow
    const value = trough + inflow
    const spread = z * deviation * Math.sqrt(i + open)
    days.push({ i, date, pre, trough, value, low: value - spread, high: value + spread, inflow, outflow, events: dated })
    previous = value
  }
  return days
}

/**
 * The lowest moment in the projection (D10): the day with the smallest
 * trough, the earliest on a tie. With `band`, the lowest the low edge of the
 * usual range gets, which can be a later day.
 *
 * @param {object[]} days - from projectBalance
 * @param {{band?: boolean}} [options]
 * @returns {{date: string, value: number, i: number, beforeInflow: boolean}|null}
 */
export function lowPoint(days, { band = false } = {}) {
  let best = null
  for (const day of days || []) {
    if (!day) continue
    const value = band ? day.trough - (day.high - day.value) : day.trough
    if (best === null || value < best.value) best = { date: day.date, value, i: day.i, beforeInflow: day.inflow > 0 }
  }
  return best
}

/** The first day whose trough is below zero, or null. */
export function firstBelowZero(days) {
  for (const day of days || []) {
    if (day && day.trough < 0) return { date: day.date, value: day.trough, i: day.i }
  }
  return null
}

/**
 * The most that can be spent each day, today included, without any low point
 * in the horizon going below zero (D11).
 *
 * Every date money is counted on (`bankDate`) is a checkpoint, and so is the
 * end of the horizon. At a checkpoint the balance, plus money counted on
 * before that day, less payments due up to and including it, must stretch
 * over every day from today to it. The tightest checkpoint sets the figure.
 * Income without a `bankDate` (already late) is never counted on.
 *
 * @param {{startBalance: number, today: string, events?: object[], horizonEnd: string, typicalDaily?: number}} input -
 *   `startBalance` is the recorded balance less what the open days before today are taken to have cost
 * @returns {{perDay: number, days: number, until: string|null, untilKind: 'income'|'payout'|'end', untilEvent: object|null,
 *   committed: number, short: boolean, shortBy: number, tight: boolean, lastsUntil: string|null}}
 */
export function dailyAllowance({ startBalance, today, events = [], horizonEnd, typicalDaily } = {}) {
  if (!isYmd(today) || !isYmd(horizonEnd) || horizonEnd < today) {
    return { perDay: 0, days: 0, until: null, untilKind: 'end', untilEvent: null, committed: 0, short: false, shortBy: 0, tight: false, lastsUntil: null }
  }
  const start = Number(startBalance) || 0
  const typical = Number(typicalDaily) || 0
  const list = (events || []).filter(Boolean)
  const inflows = list.filter((e) => e.direction === 'in' && isYmd(e.bankDate) && e.bankDate >= today && e.bankDate <= horizonEnd)
  const outflows = list.filter((e) => e.direction === 'out' && e.date >= today && e.date <= horizonEnd)

  const checkpoints = [...new Set([...inflows.map((e) => e.bankDate), horizonEnd])].sort()
  let binding = null
  for (const date of checkpoints) {
    const committed = sumAmounts(outflows.filter((e) => e.date <= date))
    const avail = start + sumAmounts(inflows.filter((e) => e.bankDate < date)) - committed
    const days = diffDays(today, date) + 1
    // The earliest checkpoint wins a tie: it is the one the owner meets first.
    if (binding === null || avail / days < binding.avail / binding.days) binding = { date, days, avail, committed }
  }

  // The money that ends the wait: the largest inflow counted on that day.
  const untilEvent = inflows
    .filter((e) => e.bankDate === binding.date)
    .reduce((best, e) => (best === null || Number(e.amount) > Number(best.amount) ? e : best), null)
  const perDay = Math.max(0, Math.floor(binding.avail / binding.days))
  const short = binding.avail < 0

  // With no money in sight, how long the balance lasts at the usual pace
  // says more than a per-day figure to an arbitrary date.
  let lastsUntil = null
  if (inflows.length === 0 && typical > 0) {
    const fullDays = Math.floor(Math.max(0, binding.avail) / typical)
    if (fullDays >= 1 && fullDays - 1 <= LASTS_UNTIL_MAX_DAYS) lastsUntil = addDays(today, fullDays - 1)
  }

  return {
    perDay,
    days: binding.days,
    until: binding.date,
    untilKind: untilEvent ? (untilEvent.kind === 'payout' ? 'payout' : 'income') : 'end',
    untilEvent,
    committed: binding.committed,
    short,
    shortBy: short ? -binding.avail : 0,
    tight: !short && perDay < typical,
    lastsUntil,
  }
}

// ───────────────────────────────────────────────────────────────
// History and snapshots
// ───────────────────────────────────────────────────────────────

/** The instant a snapshot with no `created_at` is taken to have been written: 10:00 UTC the day after its date. */
const SNAPSHOT_WRITE_TIME = 'T10:00:00Z'
const HISTORY_MIN_DAYS = 7
const HISTORY_MAX_DAYS = 15

/** One wallet's balance in a snapshot; null when the snapshot does not hold it. */
function snapshotBalance(snapshot, id) {
  const byWallet = snapshot?.by_wallet
  if (!byWallet || typeof byWallet !== 'object' || !Object.hasOwn(byWallet, id)) return null
  const raw = byWallet[id]
  if (raw === null || raw === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

/** When a snapshot was written, in ms: its `created_at`, else 10:00 UTC the day after its date. */
function snapshotWrittenAt(snapshot) {
  const stamped = snapshot.created_at == null ? NaN : Date.parse(snapshot.created_at)
  return Number.isFinite(stamped) ? stamped : Date.parse(`${addDays(snapshot.snapshot_date, 1)}${SNAPSHOT_WRITE_TIME}`)
}

/**
 * Whether a balance snapshot can be scored against (D13).
 *
 * The row dated D is written the next morning. One written on any other day
 * (the old Actions script ran late) holds balances from some other moment,
 * and one with an empty `by_wallet` holds none. A row with no `created_at`
 * is taken at its word.
 */
export function snapshotUsable(snapshot) {
  if (!snapshot || !isYmd(snapshot.snapshot_date)) return false
  const byWallet = snapshot.by_wallet
  if (!byWallet || typeof byWallet !== 'object' || Object.keys(byWallet).length === 0) return false
  if (snapshot.created_at == null) return true
  return ymdAtOffset(snapshot.created_at, LAGOS_OFFSET_MINUTES) === addDays(snapshot.snapshot_date, 1)
}

/**
 * What the wallets `ids` held at the close of the snapshot's day (D13).
 *
 * The snapshot dated D is written about 10:00 UTC on D+1, so it already
 * holds the early-morning rows of D+1: a salary that landed at 05:00 is in
 * it. Those rows (dated after D, in the ledger before the snapshot was
 * written) are taken back out. Rows that reach the ledger days after their
 * date are not corrected for: balances follow what the bank alert states,
 * and guessing which late row a balance already held would be a guess.
 *
 * @param {{snapshot_date: string, by_wallet: Record<string, number>, created_at?: string|null}} snapshot
 * @param {object[]} rows - ledger rows with `created_at`
 * @param {Iterable<string>} ids
 * @returns {number|null} null when no id of `ids` is in `by_wallet`
 */
export function closeOfDay(snapshot, rows, ids) {
  const day = snapshot?.snapshot_date
  if (!isYmd(day)) return null
  const present = new Set()
  let total = 0
  for (const id of ids || []) {
    const balance = snapshotBalance(snapshot, id)
    if (balance === null || present.has(id)) continue
    present.add(id)
    total += balance
  }
  if (present.size === 0) return null

  const written = snapshotWrittenAt(snapshot)
  for (const row of rows || []) {
    if (!isValidRow(row) || !(row.transaction_date > day) || !present.has(row.wallet_id)) continue
    // A row with no readable created_at cannot be shown to have been there.
    if (!(Date.parse(row.created_at) < written)) continue
    total -= row.type === 'credit' ? Number(row.amount) : -Number(row.amount)
  }
  return total
}

/**
 * Closing balances per day, oldest first.
 *
 * Loose (the chart): one entry per snapshot in the window that holds at
 * least one of the ids, summing those it holds. Strict (the backtest): one
 * entry for every day of the window, null unless the snapshot is usable and
 * holds every id, so a balance is never compared with a partial one.
 *
 * @param {object[]} snapshots
 * @param {Iterable<string>} ids
 * @param {{from?: string, to?: string, rows?: object[], strict?: boolean}} [options] - `rows` for the next-day correction of closeOfDay
 * @returns {Array<{date: string, value: number|null}>}
 */
export function liquidHistory(snapshots, ids, { from, to, rows = [], strict = false } = {}) {
  const wanted = [...new Set(ids || [])]
  const byDate = new Map()
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const date = snapshot?.snapshot_date
    if (!isYmd(date)) continue
    if ((isYmd(from) && date < from) || (isYmd(to) && date > to)) continue
    byDate.set(date, snapshot)
  }
  // Only rows dated after a snapshot's day can change its close.
  const later = isYmd(from) ? (Array.isArray(rows) ? rows : []).filter((row) => row && row.transaction_date > from) : rows

  if (strict) {
    return eachDay(from, to).map((date) => {
      const snapshot = byDate.get(date)
      const complete = snapshot && wanted.length > 0 && snapshotUsable(snapshot) && wanted.every((id) => snapshotBalance(snapshot, id) !== null)
      return { date, value: complete ? closeOfDay(snapshot, later, wanted) : null }
    })
  }
  return [...byDate.keys()]
    .sort()
    .map((date) => ({ date, value: closeOfDay(byDate.get(date), later, wanted) }))
    .filter((point) => point.value !== null)
}

/** How many days of recorded history sit beside a forecast: half the horizon, between 7 and 15. */
export function historyWindowDays(horizonDays) {
  const half = Math.round(Number(horizonDays) / 2)
  return Number.isFinite(half) ? Math.min(HISTORY_MAX_DAYS, Math.max(HISTORY_MIN_DAYS, half)) : HISTORY_MIN_DAYS
}

// ───────────────────────────────────────────────────────────────
// The forecast
// ───────────────────────────────────────────────────────────────

const list = (value) => (Array.isArray(value) ? value : [])

/** The largest of these events; the earliest wins a tie because the list is in date order. */
function largestEvent(events) {
  return events.reduce((best, e) => (best === null || e.amount > best.amount ? e : best), null)
}

function forecastFrom(input) {
  const { today } = input
  if (!isYmd(today)) throw new Error('today must be a YYYY-MM-DD date')
  const live = input.mode !== 'replay'
  const mode = live ? 'live' : 'replay'

  // 1. What is covered. Live reads the wallets; a replay is told, because
  // the wallets table has no history.
  let cov = null
  let startBalance
  let liquidIds
  let cashIds
  if (live) {
    const wallets = list(input.wallets)
    cov = coverage(wallets, input.now ?? new Date(`${today}T12:00:00Z`))
    if (cov.covered.length === 0) return { status: 'insufficient', reason: 'no_wallets', coverage: cov }
    startBalance = cov.startBalance
    liquidIds = cov.liquidIds
    cashIds = new Set(wallets.filter((w) => w && w.type === 'cash' && w.id != null).map((w) => w.id))
  } else {
    startBalance = Number(input.startBalance) || 0
    liquidIds = new Set(input.liquidIds || [])
    cashIds = new Set(input.cashIds || [])
  }

  // 2. Rows by what they did to the covered total.
  const rows = list(input.transactions).filter((t) => t && typeof t === 'object' && isYmd(t.transaction_date) && t.transaction_date <= today)
  const prep = prepareRows(rows, { liquidIds, cashIds })

  // 10. The recorded closes of the days before today, for the chart (live only).
  const history = (horizonDays) =>
    live
      ? liquidHistory(input.snapshots, cov.coveredIds, { from: addDays(today, -historyWindowDays(horizonDays)), to: addDays(today, -1), rows })
      : []
  const since = (days) => {
    const from = addDays(today, -days)
    return (t) => t.transaction_date >= from
  }

  // 3 and 4. What repeats: bills from the untouched detector, income from its sibling.
  const bills = detectRecurring(prep.spend.filter(since(BILL_LOOKBACK_DAYS)), today).filter((c) => c.type === 'debit')
  const incomes = detectIncome(prep.income.filter(since(INCOME_LOOKBACK_DAYS)), today)

  // 5. Every dated event, less what the ledger shows already happened.
  const debts = live ? list(input.debts).filter((d) => d && typeof d === 'object') : []
  const pin = input.expectedIncome
  const pinned = live && pin && typeof pin === 'object' && isYmd(pin.date) && Number(pin.amount) > 0
  // Linked rows reach back before the ledger window; without them the ledger's own links are the best there is.
  const linkedRows = Array.isArray(input.linkedRows) ? input.linkedRows : rows
  const built = buildEvents({
    today,
    to: addDays(today, HORIZON_MAX_DAYS),
    mode,
    bills,
    incomes,
    pin: pinned ? pin : null,
    debts,
    paidByDebt: paidTotals(debts, linkedRows),
    goals: list(input.goals),
    transactions: rows,
    prep,
    liquidIds,
  })

  // 6. A usual day (D7), without anything that is forecast on its own date.
  const excludeIds = new Set(built.settledRowIds)
  const billKeys = new Set(bills.map((c) => c.key))
  const openDebts = debts.filter((d) => !d.settled)
  const owesLoan = openDebts.some((d) => !isRotating(d.kind) && d.direction !== 'owed_to_me')
  const inRotation = openDebts.some((d) => isRotating(d.kind))
  for (const t of prep.spend) {
    if (t.id == null) continue
    const debtPayment = live && (t.debt_id != null || (owesLoan && t.category === DEBT_CATEGORY.loan) || (inRotation && t.category === DEBT_CATEGORY.rotating))
    if (debtPayment || billKeys.has(billKey(t))) excludeIds.add(t.id)
  }

  let firstDate = null
  for (const t of rows) {
    if (!isValidRow(t) || (t.wallet_id && !liquidIds.has(t.wallet_id))) continue
    if (firstDate === null || t.transaction_date < firstDate) firstDate = t.transaction_date
  }

  // The last fully booked day: live, what the morning's audit covered; in a replay, the origin day itself.
  let settled = today
  if (live) {
    const given = input.settledThrough
    const earliest = addDays(today, -MAX_OPEN_DAYS)
    settled = !isYmd(given) || given >= today ? addDays(today, -1) : given < earliest ? earliest : given
  }
  const baseline = spendBaseline({ spend: prep.spend, cashSurplus: prep.cashSurplus, to: settled, firstDate, excludeIds })
  if (firstDate === null || baseline.insufficient) {
    return {
      status: 'insufficient',
      reason: 'history',
      daysOfHistory: firstDate === null ? 0 : baseline.days || 0,
      coverage: cov,
      startBalance,
      history: history(FALLBACK_DAYS),
    }
  }
  const typical = baseline.typical

  // 7. Day zero (D9). The balances hold everything up to the last booked
  // day; each day since is a spending day, less what is already recorded.
  let gone = 0
  let dayZeroSpend = 0
  let openDays = 0
  if (live) {
    const openDates = eachDay(addDays(settled, 1), today)
    const booked = new Map(openDates.map((date) => [date, 0]))
    const book = (bookedRows, sign) => {
      for (const t of bookedRows) {
        if (booked.has(t.transaction_date) && !excludeIds.has(t.id)) booked.set(t.transaction_date, booked.get(t.transaction_date) + sign * Number(t.amount))
      }
    }
    book(prep.spend, 1)
    book(prep.cashSurplus, -1)
    const stillToSpend = (date) => Math.max(0, typical - Math.max(0, booked.get(date)))
    for (const date of openDates) {
      if (date < today) gone += stillToSpend(date)
    }
    dayZeroSpend = gone + stillToSpend(today)
    openDays = openDates.length
  }

  // 8. How far to look: past the main arrival, the largest money counted on
  // in the next weeks, so a small credit two days out cannot cut the view
  // short in front of the salary.
  const lookahead = addDays(today, ARRIVAL_LOOKAHEAD_DAYS)
  const countedOn = built.events.filter((e) => e.direction === 'in' && isYmd(e.bankDate) && e.date <= lookahead)
  const mainArrival = largestEvent(countedOn)
  const mainIncome = largestEvent(countedOn.filter((e) => e.kind === 'income'))
  const incomeSource = mainIncome ? (mainIncome.source === 'pinned' ? 'pinned' : 'detected') : 'none'

  const fixedDays = Math.min(HORIZON_MAX_DAYS, Math.floor(Number(input.horizonDays)))
  const horizon =
    fixedDays >= 1
      ? { days: fixedDays, end: addDays(today, fixedDays), mode: 'fixed' }
      : chooseHorizon({ today, arrivalDate: mainArrival ? mainArrival.date : null })
  const events = built.events.filter((e) => e.date <= horizon.end)

  // 9. The projection and what is read off it.
  const days = projectBalance({ startBalance, today, horizonDays: horizon.days, events, typicalDaily: typical, sd: baseline.sd, dayZeroSpend, openDays })
  const allowance = dailyAllowance({ startBalance: startBalance - gone, today, events, horizonEnd: horizon.end, typicalDaily: typical })

  // 11. How much of this rests on rows nobody has looked at yet.
  const recent = (t) => isUnreviewed(t) && t.transaction_date >= baseline.from
  const unreviewedSpend = prep.spend.filter(recent)
  // Of the spending the usual day is built from: dated bills and debt payments are not in that figure.
  const inBaseline = sumAmounts(unreviewedSpend.filter((t) => t.transaction_date <= baseline.to && !excludeIds.has(t.id)))
  const unreviewed = {
    count: unreviewedSpend.length + prep.income.filter(recent).length,
    debitTotal: sumAmounts(unreviewedSpend),
    share: baseline.total > 0 ? Math.min(1, inBaseline / baseline.total) : 0,
  }
  const notes = new Set(cov ? cov.covered.map((w) => w.note) : [])
  const flags = [
    unreviewed.share > FORECAST_GATE.maxUnreviewedShare && 'unreviewed_heavy',
    input.truncated === true && 'history_truncated',
    incomeSource === 'none' && 'income_none',
    pinned && 'income_pinned',
    built.notCounted.lateIncome.length > 0 && 'income_late',
    (notes.has('quiet') || notes.has('never')) && 'stale_wallet',
    notes.has('by_hand') && 'by_hand_wallet',
    openDays > 1 && 'audit_behind',
  ].filter(Boolean)

  return {
    status: 'ok',
    today,
    mode,
    horizon,
    coverage: cov,
    startBalance,
    gone,
    dayZeroSpend,
    openDays,
    baseline,
    bills,
    incomes,
    events,
    arrival: mainArrival
      ? {
          date: mainArrival.date,
          amount: mainArrival.amount,
          label: mainArrival.label,
          source: mainArrival.source,
          kind: mainArrival.kind,
          lateDays: mainArrival.meta?.lateDays ?? 0,
          bankDate: mainArrival.bankDate,
        }
      : null,
    incomeSource,
    days,
    low: lowPoint(days),
    lowBand: lowPoint(days, { band: true }),
    firstNegative: firstBelowZero(days),
    allowance,
    notCounted: built.notCounted,
    quality: { unreviewed, refundsNetted: prep.refundsNetted, flags },
    history: history(horizon.days),
  }
}

/**
 * The whole forecast from what the page has loaded.
 *
 * Live (`mode: 'live'`, the default) reads the wallets for what is covered
 * and what they hold now. A replay (`mode: 'replay'`) rebuilds the forecast
 * as it would have stood at the close of `today`, from a balance and a set of
 * wallet ids it is handed, with no debts, goals or pin: those tables keep no
 * history. The backtest is made of replays.
 *
 * Never throws.
 *
 * @param {{today: string, now?: Date, mode?: 'live'|'replay', wallets?: object[], transactions: object[],
 *   debts?: object[], linkedRows?: object[], goals?: object[], expectedIncome?: object|null, snapshots?: object[],
 *   settledThrough?: string, startBalance?: number, liquidIds?: Set<string>, cashIds?: Set<string>,
 *   horizonDays?: number, truncated?: boolean}} input
 * @returns {{status: 'ok', today, mode, horizon, coverage, startBalance, gone, dayZeroSpend, openDays, baseline, bills, incomes,
 *     events, arrival, incomeSource: 'pinned'|'detected'|'none', days, low, lowBand, firstNegative, allowance, notCounted, quality, history}
 *   | {status: 'insufficient', reason: 'no_wallets', coverage}
 *   | {status: 'insufficient', reason: 'history', daysOfHistory: number, coverage, startBalance: number, history}
 *   | {status: 'error', message: string}}
 */
export function buildForecast(input) {
  try {
    return forecastFrom(input ?? {})
  } catch (error) {
    return { status: 'error', message: error instanceof Error && error.message ? error.message : String(error) }
  }
}

// ───────────────────────────────────────────────────────────────
// Backtest and gate
// ───────────────────────────────────────────────────────────────

/** An origin with no usable snapshot may move back this many days to find one. */
const BACKTEST_ORIGIN_SHIFT_DAYS = 2
/** A window is scored only when this share of its days has a balance to compare with. */
const BACKTEST_MIN_DAYS_SHARE = 0.8
/** One of its last few days has to be among them, or its end is not scored at all. */
const BACKTEST_END_DAYS = 3
/** Balances are in kobo; a difference under half of one is arithmetic, not money. */
const HALF_KOBO = 0.005

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/** The smallest of these `{date, value}` points; the earliest wins a tie. */
function lowestPoint(points) {
  return points.reduce((best, p) => (best === null || p.value < best.value ? p : best), null)
}

/** One window: the forecast as it would have stood at the close of its origin, against what the balances then did. */
function backtestWindow({ first, windowDays, usable, snapshots, rows, liquidWallets, coveredFrom }) {
  const unscored = (origin, reason, known = {}) => ({
    origin,
    end: addDays(origin, windowDays),
    valid: false,
    reason,
    startBalance: null,
    daysCompared: 0,
    predictedLow: null,
    actualLow: null,
    lowError: null,
    lowErrorDays: null,
    endError: null,
    endErrorDays: null,
    bandHit: null,
    scaleDaily: null,
    ...known,
  })

  let origin = null
  for (let shift = 0; shift <= BACKTEST_ORIGIN_SHIFT_DAYS && origin === null; shift++) {
    const candidate = addDays(first, -shift)
    if (usable.has(candidate)) origin = candidate
  }
  if (origin === null) return unscored(first, 'no_snapshot')
  const snapshot = usable.get(origin)
  const end = addDays(origin, windowDays)

  // The wallets of the window are the liquid ones the snapshot held that day:
  // one opened since is not in it, one deactivated since still is.
  const held = liquidWallets.filter((w) => snapshotBalance(snapshot, w.id) !== null)
  if (held.length === 0) return unscored(origin, 'no_wallets')
  const ids = new Set(held.map((w) => w.id))
  const cashIds = new Set(held.filter((w) => w.type === 'cash').map((w) => w.id))

  // The read was cut short and does not reach back a whole baseline before this origin.
  if (isYmd(coveredFrom) && addDays(origin, -BASELINE_DAYS) < coveredFrom) return unscored(origin, 'truncated')

  // What the app knew then: rows dated up to the origin that were already in
  // the ledger when its snapshot was written. A row with no created_at is
  // taken to have been there.
  const written = snapshotWrittenAt(snapshot)
  const known = rows.filter((t) => t.transaction_date <= origin && !(Date.parse(t.created_at) >= written))
  const startBalance = closeOfDay(snapshot, rows, ids)
  const fc = buildForecast({ mode: 'replay', today: origin, startBalance, liquidIds: ids, cashIds, transactions: known, horizonDays: windowDays })
  if (fc.status !== 'ok') return unscored(origin, 'history', { startBalance })

  // What happened: the recorded closes, with the owner's own moves to and
  // from savings put back, because those are not predicted (D8).
  const lastLeg = addDays(end, 1)
  const moves = prepareRows(rows.filter((t) => t.transaction_date <= lastLeg), { liquidIds: ids, cashIds })
    .ownMoves.filter((move) => move.date > origin)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const closes = liquidHistory(snapshots, ids, { from: addDays(origin, 1), to: end, rows, strict: true })

  const compared = []
  let moved = 0
  let next = 0
  closes.forEach((close, index) => {
    while (next < moves.length && moves[next].date <= close.date) moved += moves[next++].signed
    const day = fc.days[index + 1]
    if (close.value === null || !day || day.date !== close.date) return
    compared.push({ i: index + 1, date: close.date, value: day.value, low: day.low, high: day.high, actual: close.value - moved })
  })

  const daysCompared = compared.length
  const reachesEnd = compared.some((c) => c.i > windowDays - BACKTEST_END_DAYS)
  if (daysCompared < BACKTEST_MIN_DAYS_SHARE * windowDays || !reachesEnd) return unscored(origin, 'gaps', { startBalance, daysCompared })

  const predictedLow = lowestPoint(compared.map((c) => ({ date: c.date, value: c.value })))
  const actualLow = lowestPoint(compared.map((c) => ({ date: c.date, value: c.actual })))
  const last = compared[daysCompared - 1]
  // Positive: the forecast ran high (it promised more than there was).
  const lowError = predictedLow.value - actualLow.value
  const endError = last.value - last.actual
  const scaleDaily = Math.max(fc.baseline.typical, 1)
  const inBand = compared.filter((c) => c.actual >= c.low - HALF_KOBO && c.actual <= c.high + HALF_KOBO).length

  return {
    origin,
    end,
    valid: true,
    startBalance,
    daysCompared,
    predictedLow,
    actualLow,
    lowError,
    lowErrorDays: Math.abs(lowError) / scaleDaily,
    endError,
    endErrorDays: Math.abs(endError) / scaleDaily,
    bandHit: inBand / daysCompared,
    scaleDaily,
  }
}

/**
 * How far off the forecast would have been, replayed over the stored daily
 * balances (D12): non-overlapping windows whose origins lie 31, 61 and 91
 * days back. For each, the forecast is rebuilt from what the app knew at the
 * close of the origin day and compared, day by day, with the closes that
 * followed.
 *
 * Rows that reach the ledger days after their date still blur the actual
 * closes of those days. That is not corrected: a balance follows what the
 * bank alert stated, and deciding which late row it already held would be a
 * guess.
 *
 * @param {{today: string, wallets: object[], transactions: object[], snapshots: object[], coveredFrom?: string|null,
 *   windows?: number, windowDays?: number}} input - `coveredFrom`: the earliest date read when the ledger read was cut short
 * @returns {{windows: Array<{origin: string, end: string, valid: boolean, reason?: 'no_snapshot'|'no_wallets'|'history'|'gaps'|'truncated',
 *     startBalance: number|null, daysCompared: number, predictedLow: {date, value}|null, actualLow: {date, value}|null,
 *     lowError: number|null, lowErrorDays: number|null, endError: number|null, endErrorDays: number|null,
 *     bandHit: number|null, scaleDaily: number|null}>,
 *   valid: number, medianLowError: number|null, medianEndError: number|null, medianLowErrorDays: number|null,
 *   worstLowErrorDays: number|null, bias: number|null, biasDays: number|null, bandHit: number|null, snapshotDays: number}}
 *   errors are forecast minus actual; the aggregates are null when no window is valid
 */
export function backtestForecast({
  today,
  wallets,
  transactions,
  snapshots,
  coveredFrom = null,
  windows = BACKTEST_WINDOWS,
  windowDays = BACKTEST_WINDOW_DAYS,
} = {}) {
  const usable = new Map()
  for (const snapshot of list(snapshots)) {
    if (snapshotUsable(snapshot)) usable.set(snapshot.snapshot_date, snapshot)
  }
  const result = {
    windows: [],
    valid: 0,
    medianLowError: null,
    medianEndError: null,
    medianLowErrorDays: null,
    worstLowErrorDays: null,
    bias: null,
    biasDays: null,
    bandHit: null,
    snapshotDays: usable.size,
  }
  const length = Math.floor(Number(windowDays))
  if (!isYmd(today) || !(length >= 1)) return result

  const rows = list(transactions).filter((t) => t && typeof t === 'object' && isYmd(t.transaction_date))
  const liquidWallets = list(wallets).filter((w) => w && typeof w === 'object' && w.id != null && LIQUID_TYPES.includes(w.type))
  const count = Math.max(0, Math.floor(Number(windows)) || 0)
  for (let j = 1; j <= count; j++) {
    result.windows.push(
      backtestWindow({ first: addDays(today, -(1 + j * length)), windowDays: length, usable, snapshots: list(snapshots), rows, liquidWallets, coveredFrom }),
    )
  }

  const scored = result.windows.filter((w) => w.valid)
  result.valid = scored.length
  if (scored.length > 0) {
    result.medianLowError = median(scored.map((w) => Math.abs(w.lowError)))
    result.medianEndError = median(scored.map((w) => Math.abs(w.endError)))
    result.medianLowErrorDays = median(scored.map((w) => w.lowErrorDays))
    result.worstLowErrorDays = Math.max(...scored.map((w) => w.lowErrorDays))
    result.bias = median(scored.map((w) => w.lowError))
    result.biasDays = Math.abs(result.bias) / median(scored.map((w) => w.scaleDaily))
    result.bandHit = scored.reduce((sum, w) => sum + w.bandHit, 0) / scored.length
  }
  return result
}

/**
 * Whether the forecast has earned being shown beyond its own panel. Nothing
 * reads this yet; it is the written threshold for promoting the figure.
 *
 * @param {object} backtest - from backtestForecast
 * @param {{unreviewed?: {share: number}}} quality - from buildForecast
 * @param {typeof FORECAST_GATE} [gate]
 * @returns {{passed: boolean, reasons: string[]}} plain sentences, in a fixed order; passed when there are none
 */
export function forecastGate(backtest, quality, gate = FORECAST_GATE) {
  const reasons = []
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  const percent = (share) => Math.round(share * 100)

  const valid = number(backtest?.valid) ?? 0
  if (valid < gate.minWindows) reasons.push(`checked against ${valid} of ${gate.minWindows} months`)

  const medianLow = number(backtest?.medianLowErrorDays)
  if (medianLow !== null && medianLow > gate.maxMedianLowErrorDays) {
    reasons.push(`the lowest close was off by ${medianLow.toFixed(1)} days of usual spending (${gate.maxMedianLowErrorDays} or fewer needed)`)
  }

  const worst = number(backtest?.worstLowErrorDays)
  if (worst !== null && worst > gate.maxWorstLowErrorDays) reasons.push(`one month was off by ${worst.toFixed(1)} days of usual spending`)

  const biasDays = number(backtest?.biasDays)
  if (biasDays !== null && biasDays > gate.maxBiasDays) {
    reasons.push(`it ran ${backtest.bias > 0 ? 'high' : 'low'} by ${biasDays.toFixed(1)} days of usual spending`)
  }

  const bandHit = number(backtest?.bandHit)
  if (bandHit !== null && bandHit < gate.minBandHit) {
    reasons.push(`the usual range held on ${percent(bandHit)}% of days (${percent(gate.minBandHit)}% needed)`)
  }

  const share = number(quality?.unreviewed?.share)
  if (share !== null && share > gate.maxUnreviewedShare) reasons.push(`${percent(share)}% of recent spending is unreviewed`)

  return { passed: reasons.length === 0, reasons }
}

/**
 * The backtest as the panel words it: not checked yet, checked on one or
 * two months, or on all three.
 *
 * @returns {{kind: 'none'|'partial'|'full', months: number, lowError: number|null, endError: number|null, bias: number|null,
 *   snapshotDays: number, neededDays: number}} `neededDays`: the daily balances one month's check takes
 */
export function describeAccuracy(backtest) {
  const months = Number(backtest?.valid) || 0
  return {
    kind: months === 0 ? 'none' : months < BACKTEST_WINDOWS ? 'partial' : 'full',
    months,
    lowError: backtest?.medianLowError ?? null,
    endError: backtest?.medianEndError ?? null,
    bias: backtest?.bias ?? null,
    snapshotDays: Number(backtest?.snapshotDays) || 0,
    neededDays: BACKTEST_WINDOW_DAYS + 1,
  }
}
