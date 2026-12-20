/**
 * When recurring money is next expected.
 *
 * Two things the forecast needs that src/lib/recurring.js does not give it,
 * kept here so that file stays exactly as it is (the Upcoming bills card and
 * the reminders read it, and tests/recurring.pin.test.js pins its bytes):
 *
 * - detectIncome: recurring credits. detectRecurring cannot find a salary: it
 *   skips every transfer category, and the Routine files a salary as
 *   `Cash Received`; it also keys on the exact payee text, and a salary's
 *   narration changes every month ("November salary").
 * - scheduleOccurrences: the dated occurrences of a bill or an income inside a
 *   window, with one rule for what "late" means.
 *
 * Pure. Imports ./dayMath.js only.
 */

import { isYmd, dayNumber, addDays, diffDays, addMonthsClamped } from './dayMath.js'

/** The same three cadences detectRecurring uses (recurring.js lines 30 to 34). One table for detection and lateness. */
export const CADENCES = [
  { label: 'weekly', days: 7, slack: 2 },
  { label: 'biweekly', days: 14, slack: 3 },
  { label: 'monthly', days: 30, slack: 5 },
]

export const SLACK_DAYS = { weekly: 2, biweekly: 3, monthly: 5 }

export const INCOME_MIN_OCCURRENCES = 3
export const INCOME_MAX_OCCURRENCES = 6
export const INCOME_AMOUNT_TOLERANCE = 0.25
export const INCOME_MIN_AMOUNT = 5000

/** How close the days of month must sit for a monthly income to have a pay day. */
const ANCHOR_SPREAD_DAYS = 3

/** An anchored next date is never this close to the last arrival: that would be the same pay day again. */
const ANCHOR_MIN_GAP_DAYS = 15

const MAX_OCCURRENCES_LISTED = 100

const MONTH_WORDS = new Set([
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june',
  'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november',
  'dec', 'december',
])

/** Words a bank puts in every narration; they say nothing about who paid. */
const BOILERPLATE_WORDS = new Set([
  'the', 'and', 'for', 'from', 'nip', 'trf', 'transfer', 'payment', 'ref', 'via', 'ussd', 'web', 'mob',
  'mobile', 'app', 'inward', 'outward', 'credit', 'alert',
])

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function payeeText(t) {
  const text = t?.recipient || t?.description || ''
  return typeof text === 'string' ? text : String(text)
}

/**
 * The key detectRecurring gives a row's cluster: `${who}::${wallet_id || ''}::${type}`,
 * who = (recipient || description).trim().toLowerCase(); null when who is empty.
 */
export function billKey(t) {
  const who = payeeText(t).trim().toLowerCase()
  if (!who) return null
  return `${who}::${t.wallet_id || ''}::${t.type}`
}

/**
 * A payee string with months, digits, punctuation and bank boilerplate
 * removed. '' when nothing is left.
 *
 * 'NOVEMBER SALARY 2026 HALDEN LTD' gives 'salary halden ltd', so the same
 * employer has the same key every month.
 */
export function payeeKey(t) {
  return payeeText(t)
    .toLowerCase()
    .split(/[^\p{L}\p{M}]+/u)
    .filter((word) => word.length >= 3 && !MONTH_WORDS.has(word) && !BOILERPLATE_WORDS.has(word))
    .join(' ')
}

/**
 * The first cadence every gap fits, allowing one gap of about twice the
 * cadence (one missed cycle). That gap is halved, so the medians taken from
 * the result describe a single cycle.
 * @returns {{cadence: object, gaps: number[], missedCycles: 0|1}|null}
 */
function fitCadence(gaps) {
  for (const cadence of CADENCES) {
    const normal = []
    let missedCycles = 0
    let fits = true
    for (const gap of gaps) {
      if (Math.abs(gap - cadence.days) <= cadence.slack) {
        normal.push(gap)
      } else if (missedCycles === 0 && Math.abs(gap - 2 * cadence.days) <= 2 * cadence.slack) {
        missedCycles = 1
        normal.push(gap / 2)
      } else {
        fits = false
        break
      }
    }
    if (fits) return { cadence, gaps: normal, missedCycles }
  }
  return null
}

function dayOfMonth(ymd) {
  return Number(ymd.slice(8, 10))
}

/**
 * Recurring credits. The caller passes rows it already considers income;
 * category is not looked at.
 *
 * @param {object[]} rows
 * @param {string} today - YYYY-MM-DD; later rows are ignored
 * @param {{minAmount?: number}} [options]
 * @returns {Array<{key: string, label: string, type: 'credit', amount: number,
 *   interval: 'weekly'|'biweekly'|'monthly', occurrences: number, lastDate: string, nextExpected: string,
 *   stepDays: number, anchorDay: number|null, lateDays: number, missedCycles: 0|1}>} largest amount first
 */
export function detectIncome(rows, today, { minAmount = INCOME_MIN_AMOUNT } = {}) {
  if (!Array.isArray(rows) || !isYmd(today)) return []

  // key -> date -> {date, amount, row}: rows of one day are one arrival.
  const groups = new Map()
  for (const t of rows) {
    if (!t || typeof t !== 'object' || t.type !== 'credit' || t.voided) continue
    const amount = Number(t.amount)
    if (!(amount > 0) || !Number.isFinite(amount)) continue
    const date = t.transaction_date
    if (!isYmd(date) || date > today) continue

    const key = `${payeeKey(t) || 'unnamed'}::${t.wallet_id || ''}`
    if (!groups.has(key)) groups.set(key, new Map())
    const byDay = groups.get(key)
    const held = byDay.get(date)
    if (held) {
      held.amount += amount
      held.row = t
    } else {
      byDay.set(date, { date, amount, row: t })
    }
  }

  const candidates = []

  for (const [key, byDay] of groups) {
    const occurrences = [...byDay.values()]
      .filter((o) => o.amount >= minAmount)
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .slice(-INCOME_MAX_OCCURRENCES)
    if (occurrences.length < INCOME_MIN_OCCURRENCES) continue

    const amounts = occurrences.map((o) => o.amount)
    const amountMedian = median(amounts)
    if (amounts.some((a) => Math.abs(a - amountMedian) > INCOME_AMOUNT_TOLERANCE * amountMedian)) continue

    const rawGaps = []
    for (let i = 1; i < occurrences.length; i++) rawGaps.push(diffDays(occurrences[i - 1].date, occurrences[i].date))
    const fit = fitCadence(rawGaps)
    if (!fit) continue
    const { cadence, gaps, missedCycles } = fit

    const gapMedian = median(gaps)
    const stepDays = Math.round(gapMedian)
    const last = occurrences[occurrences.length - 1]
    const next = addDays(last.date, stepDays)

    // A pay day ("the 28th") only when the days of month sit together without
    // wrapping. Pay that straddles a month end (the 31st, then the 1st) has no
    // single day of month, and a median of 31, 1, 31, 1 would invent the 16th.
    let anchorDay = null
    let nextExpected = next
    if (cadence.label === 'monthly') {
      const days = occurrences.map((o) => dayOfMonth(o.date))
      if (Math.max(...days) - Math.min(...days) <= ANCHOR_SPREAD_DAYS) {
        anchorDay = Math.round(median(days))
        const nearest = [-1, 0, 1]
          .map((k) => addMonthsClamped(next, k, anchorDay))
          .filter((date) => date && diffDays(last.date, date) >= ANCHOR_MIN_GAP_DAYS)
          .sort((a, b) => Math.abs(diffDays(next, a)) - Math.abs(diffDays(next, b)))[0]
        if (nearest) nextExpected = nearest
      }
    }

    // The latest it has been seen to arrive, measured against its own usual
    // date, and never more than the cadence's slack.
    const lateDays =
      anchorDay != null
        ? clamp(Math.max(...occurrences.map((o) => dayOfMonth(o.date) - anchorDay)), 0, cadence.slack)
        : clamp(Math.ceil(Math.max(...gaps) - gapMedian), 0, cadence.slack)

    const recipient = typeof last.row.recipient === 'string' ? last.row.recipient.trim() : ''
    const named = payeeKey(last.row)
    const label = recipient || (named ? named[0].toUpperCase() + named.slice(1) : 'Income')

    candidates.push({
      key,
      label,
      type: 'credit',
      amount: median(amounts.slice(-3)),
      interval: cadence.label,
      occurrences: occurrences.length,
      lastDate: last.date,
      nextExpected,
      stepDays,
      anchorDay,
      lateDays,
      missedCycles,
    })
  }

  return candidates.sort((a, b) => b.amount - a.amount || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * The dated occurrences of a recurring candidate (a detectRecurring bill or a
 * detectIncome credit) inside [today, to].
 *
 * Late by no more than the cadence's slack: still expected, today for money
 * out and tomorrow for money in, and flagged. Later than that: this cycle is
 * taken as skipped and the next one is listed. When even the next one is in
 * the past, the habit has lapsed and nothing is listed.
 *
 * @param {{lastDate: string, nextExpected: string, interval: string, stepDays?: number, anchorDay?: number|null}} candidate
 * @param {{today: string, to: string, lateOffset?: 0|1}} window - 0 for money out (due today), 1 for money in (not before tomorrow)
 * @returns {{occurrences: Array<{date: string, overdue: boolean, originalDate: string|null}>, missed: 0|1, lapsed: boolean}}
 */
export function scheduleOccurrences(candidate, { today, to, lateOffset = 0 } = {}) {
  const empty = { occurrences: [], missed: 0, lapsed: false }
  const nextExpected = candidate?.nextExpected
  if (!isYmd(nextExpected) || !isYmd(today) || !isYmd(to)) return empty

  const anchorDay = Number.isFinite(candidate.anchorDay) ? candidate.anchorDay : null
  // A detectRecurring bill carries no stepDays: its own last gap is the step.
  const ownGap = Number.isFinite(candidate.stepDays) ? candidate.stepDays : diffDays(candidate.lastDate, nextExpected)
  const cadenceDays = CADENCES.find((c) => c.label === candidate.interval)?.days ?? 1
  const stepDays = Math.max(1, Math.round(Number.isFinite(ownGap) ? ownGap : cadenceDays))
  const step = (date) => (anchorDay != null ? addMonthsClamped(date, 1, anchorDay) : addDays(date, stepDays))

  const late = diffDays(nextExpected, today)
  const slack = SLACK_DAYS[candidate.interval] ?? 0
  const occurrences = []
  let missed = 0
  let cursor = nextExpected

  if (late > 0 && late <= slack) {
    const date = addDays(today, lateOffset ? 1 : 0)
    if (date <= to) occurrences.push({ date, overdue: true, originalDate: nextExpected })
    cursor = step(nextExpected)
  } else if (late > slack) {
    missed = 1
    cursor = step(nextExpected)
    if (!cursor || cursor < today) return { occurrences: [], missed: 1, lapsed: true }
  }

  let listed = 0
  while (cursor && cursor <= to && listed < MAX_OCCURRENCES_LISTED) {
    occurrences.push({ date: cursor, overdue: false, originalDate: null })
    listed += 1
    const following = step(cursor)
    // A step that does not move forward would list the same day for ever.
    if (!following || dayNumber(following) <= dayNumber(cursor)) break
    cursor = following
  }

  return { occurrences, missed, lapsed: false }
}
