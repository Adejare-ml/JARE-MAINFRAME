/**
 * Every word the "Balance ahead" panel shows.
 *
 * The panel renders; this module decides what is said. A line is a list of
 * segments: a string, or `{money, sign?}` for an amount, which the panel
 * hands to `<Money>` so it is formatted in one place and blurs in zen mode.
 *
 * Pure, and it formats no money itself: tests and the accessible summary
 * turn a line into one string with `plainText`.
 *
 * @typedef {string | {money: number, sign?: boolean}} Seg
 */

import { formatDay, shortDay, monthName } from './dayMath.js'

const money = (amount, sign = false) => (sign ? { money: Number(amount) || 0, sign: true } : { money: Number(amount) || 0 })
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many)
const isAre = (n) => (n === 1 ? 'is' : 'are')

/** 'GTBank', 'GTBank and OPay', 'GTBank, OPay and Cash'. */
function listNames(names) {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Sentences, each a list of segments, as one line with a space between them. */
function joinSentences(sentences) {
  const line = []
  for (const sentence of sentences) {
    if (!sentence || sentence.length === 0) continue
    if (line.length > 0) line.push(' ')
    line.push(...sentence)
  }
  return line
}

/** What the backtest found, with a default for a panel that has none yet. */
function accuracyOf(accuracy) {
  return {
    kind: accuracy?.kind || 'none',
    months: Number(accuracy?.months) || 0,
    lowError: Number(accuracy?.lowError) || 0,
    endError: Number(accuracy?.endError) || 0,
    bias: Number(accuracy?.bias) || 0,
    snapshotDays: Number(accuracy?.snapshotDays) || 0,
    neededDays: Number(accuracy?.neededDays) || 31,
  }
}

// ───────────────────────────────────────────────────────────────
// Headline: what can be spent each day
// ───────────────────────────────────────────────────────────────

function headlineLabel(forecast) {
  const { allowance, horizon, today } = forecast
  if (allowance.untilKind === 'income' || allowance.untilKind === 'payout') return 'Per day until money next arrives'
  if (horizon.mode === 'monthEnd') return `Per day to the end of ${monthName(today)}`
  if (horizon.mode === 'days30') return 'Per day for the next 30 days'
  return `Per day to ${shortDay(horizon.end)}`
}

/** Line 1: what the figure is counted to, and why. */
function headlineReason(forecast) {
  const { allowance, events, baseline } = forecast
  const line = []

  // An income that is already late is drawn on the chart but never counted on.
  const late = forecast.notCounted?.lateIncome?.[0]
  if (late) line.push(`${late.label} was expected ${formatDay(late.originalDate)} and has not arrived, so this figure does not count on it. `)

  if (allowance.short) {
    line.push(`Payments due by ${shortDay(allowance.until)} come to `, money(allowance.committed), ', ', money(allowance.shortBy), ' more than is there.')
    return line
  }

  const event = allowance.untilEvent
  if (event && allowance.untilKind !== 'end') {
    const days = allowance.days
    line.push(`${days} ${plural(days, 'day')}, today included, to ${event.label}: about `, money(event.amount), `, expected ${formatDay(event.date)}.`)
    if (event.source === 'pinned') line.push(' Pinned by you.')
    const lateDays = Number(event.meta?.lateDays) || 0
    if (lateDays > 0) line.push(` It has come up to ${lateDays} ${plural(lateDays, 'day')} late before, so this lasts to ${formatDay(allowance.until)}.`)
    return line
  }

  const countedOn = (events || []).some((e) => e.direction === 'in' && e.bankDate)
  if (countedOn) {
    line.push('Money arriving before then does not cover the payments after it.')
    return line
  }
  line.push('No regular income found in the last four months. Pin the date you next expect money.')
  if (allowance.lastsUntil) line.push(' At your usual ', money(baseline.typical), ` a day this would last to ${formatDay(allowance.lastsUntil)}.`)
  return line
}

/** Line 2: how far to trust it, beside the number it qualifies. */
function headlineTrust(accuracy) {
  if (accuracy.kind === 'none') return [`Not checked against the past yet: ${accuracy.snapshotDays} of ${accuracy.neededDays} days of balances.`]
  return [`Checked on ${accuracy.months} past ${plural(accuracy.months, 'month')}: off by about `, money(accuracy.lowError), ' at the lowest close.']
}

// ───────────────────────────────────────────────────────────────
// Second figure: the lowest point, or the day under the finger
// ───────────────────────────────────────────────────────────────

/** The dated events of one day: the first by name, the rest by count. */
function eventsLine(events) {
  const list = events || []
  if (list.length === 0) return []
  const [first, ...rest] = list
  const line = [`${first.label} `, money(first.direction === 'in' ? first.amount : -first.amount, true)]
  if (rest.length > 0) line.push(` and ${rest.length} more`)
  return line
}

function restingSecond(forecast) {
  const { low, lowBand, firstNegative } = forecast
  const tone = low.value < 0 ? 'danger' : lowBand && lowBand.value < 0 ? 'warn' : 'default'
  let second = []
  if (tone === 'danger' && firstNegative) second = [`Short from ${formatDay(firstNegative.date)}.`]
  else if (tone === 'warn') second = ['A heavy week could take it below zero.']
  return {
    label: 'Lowest point',
    value: low.value,
    tone,
    lines: [[`${formatDay(low.date)}${low.beforeInflow ? ', before money arrives' : ''}.`], second],
  }
}

function scrubbedSecond(forecast, scrub) {
  const day = formatDay(scrub.date)
  if (scrub.segment === 'history') {
    return { label: `Closing balance · ${day}`, value: scrub.value, tone: 'default', lines: [[], []] }
  }
  const close = scrub.close ?? scrub.value
  if (scrub.segment === 'today') {
    // The figure is what is recorded now; tonight's close is the estimate.
    return {
      label: `Now · ${day}`,
      value: forecast.startBalance,
      tone: 'default',
      lines: [['By tonight about ', money(close), '.'], eventsLine(scrub.events)],
    }
  }
  const beforeInflow = scrub.inflow > 0 && scrub.trough < close
  return {
    label: `Forecast · ${day}`,
    value: close,
    tone: close < 0 ? 'danger' : 'default',
    lines: [
      beforeInflow ? ['Low ', money(scrub.trough), ' before money arrives.'] : ['Usually ', money(scrub.low), ' to ', money(scrub.high), '.'],
      eventsLine(scrub.events),
    ],
  }
}

// ───────────────────────────────────────────────────────────────
// Status and details
// ───────────────────────────────────────────────────────────────

const LEGEND = [
  { key: 'forecast', text: 'Forecast' },
  { key: 'band', text: 'Usual range' },
  { key: 'out', text: 'Payment due' },
  { key: 'in', text: 'Money in' },
]

const WALLET_NOTES = {
  cash: (w) => `${w.name} only changes when you do the cash check.`,
  by_hand: (w) => `${w.name} has no bank alerts, so it only changes when you log.`,
  quiet: (w) => `${w.name} has been quiet for ${w.daysSince} days, so its balance may be old.`,
  never: (w) => `${w.name} has never sent an alert.`,
}

function statusLine(forecast) {
  const names = (forecast.coverage?.covered || []).map((w) => w.name)
  const count = forecast.quality?.unreviewed?.count || 0
  const line = []
  if (names.length > 0) line.push(`Covers ${listNames(names)}.`)
  if (count > 0) line.push(`${line.length > 0 ? ' ' : ''}${count} unreviewed ${plural(count, 'row')} counted as recorded.`)
  return line
}

function detailGroups(forecast, accuracy) {
  const flags = forecast.quality?.flags || []
  const covered = forecast.coverage?.covered || []
  const excluded = forecast.coverage?.excluded || []
  const unreviewed = forecast.quality?.unreviewed || { count: 0, debitTotal: 0 }
  const not = forecast.notCounted || {}
  const groups = []

  // 1. How it did against the past.
  if (accuracy.kind === 'none') {
    groups.push([`It needs ${accuracy.neededDays} days of daily balances to check itself and has ${accuracy.snapshotDays}.`])
  } else {
    const checked = [
      `Checked against the last ${accuracy.months} ${plural(accuracy.months, 'month')}: off by about `,
      money(accuracy.lowError),
      ' at the lowest closing balance and ',
      money(accuracy.endError),
      ' at the end.',
    ]
    if (accuracy.months >= 2 && accuracy.bias !== 0) {
      checked.push(' It has tended to run ', money(Math.abs(accuracy.bias)), ` ${accuracy.bias > 0 ? 'high' : 'low'}.`)
    }
    groups.push(checked)
  }

  // 2. What that check cannot see.
  groups.push(['Your own moves to and from savings are not predicted. Alerts that arrive days late blur the check.'])

  // 3. How today is counted.
  const todayLine = ['Today counts as a full spending day, less what is already recorded.']
  if (flags.includes('audit_behind')) todayLine.push(' Bank alerts have not been read today, so yesterday is estimated too.')
  groups.push(todayLine)

  // 4. Wallets whose balance may not be current.
  const notes = covered.filter((w) => WALLET_NOTES[w.note]).map((w) => [WALLET_NOTES[w.note](w)])
  if (notes.length > 0) groups.push(joinSentences(notes))

  // 5. Wallets that are not spending money.
  const leftOut = excluded.filter((w) => w.reason === 'savings' || w.reason === 'investment').map((w) => w.name)
  if (leftOut.length > 0) groups.push([`${listNames(leftOut)} ${isAre(leftOut.length)} left out: savings and investments are not spending money.`])

  // 6. Rows nobody has reviewed yet.
  if (unreviewed.count > 0) {
    groups.push([
      `${unreviewed.count} unreviewed ${plural(unreviewed.count, 'row')} from the last 8 weeks (`,
      money(unreviewed.debitTotal),
      ` of spending) ${isAre(unreviewed.count)} counted as recorded. Reviewing them can change this.`,
    ])
  }

  // 7. What is known about and deliberately not counted.
  const notCounted = []
  for (const r of not.receivables || []) {
    notCounted.push(['Not counted: ', money(r.amount), ` ${r.label} owes you${r.date ? `, due ${formatDay(r.date)}` : ''}.`])
  }
  for (const d of not.overdueDebts || []) {
    notCounted.push(['Not counted: ', money(d.amount), ` to ${d.label}, overdue since ${formatDay(d.date)}.`])
  }
  const undated = Number(not.undatedDebts) || 0
  if (undated > 0) notCounted.push([`${undated} ${plural(undated, 'debt')} with no due date ${isAre(undated)} not counted.`])
  for (const bill of not.lapsedBills || []) notCounted.push([`${bill.label} is more than a cycle late and is not counted.`])
  for (const income of not.lapsedIncome || []) {
    notCounted.push([`${income.label} has missed two cycles and is no longer expected. Pin a date if it is still coming.`])
  }
  if (not.pinArrived) notCounted.push([`Your pinned income looks to have arrived on ${formatDay(not.pinArrived.date)}.`])
  if (not.pinExpired) notCounted.push(['Your pinned date has passed. Edit or remove the pin.'])
  if (flags.includes('history_truncated')) {
    notCounted.push(['The ledger is too long to read in full, so the check against the past may be incomplete.'])
  }
  if (notCounted.length > 0) groups.push(joinSentences(notCounted))

  return groups
}

// ───────────────────────────────────────────────────────────────
// Public
// ───────────────────────────────────────────────────────────────

/**
 * Everything the panel says for a forecast that worked.
 *
 * @param {{forecast: object, accuracy?: object, scrub?: object|null}} input - `forecast` from buildForecast with
 *   status 'ok'; `accuracy` from describeAccuracy; `scrub` the chart point under the finger, or null at rest
 * @returns {{
 *   headline: {label: string, value: number, unit: 'a day', tone: 'default'|'warn'|'danger', lines: Seg[][]},
 *   second: {label: string, value: number, tone: 'default'|'warn'|'danger', lines: [Seg[], Seg[]]},
 *   legend: Array<{key: 'forecast'|'band'|'out'|'in', text: string}>,
 *   status: Seg[], details: Seg[][], showReview: boolean, pinAction: 'Pin income'|'Edit income'}}
 */
export function describeForecastPanel({ forecast, accuracy, scrub = null }) {
  const checked = accuracyOf(accuracy)
  const { allowance } = forecast
  const flags = forecast.quality?.flags || []

  return {
    headline: {
      label: headlineLabel(forecast),
      value: allowance.perDay,
      unit: 'a day',
      tone: allowance.short ? 'danger' : allowance.tight ? 'warn' : 'default',
      lines: [headlineReason(forecast), headlineTrust(checked)],
    },
    second: scrub ? scrubbedSecond(forecast, scrub) : restingSecond(forecast),
    legend: LEGEND,
    status: statusLine(forecast),
    details: detailGroups(forecast, checked),
    showReview: (forecast.quality?.unreviewed?.count || 0) > 0,
    pinAction: flags.includes('income_pinned') ? 'Edit income' : 'Pin income',
  }
}

/** One sentence for a forecast that could not be made (status 'insufficient' or 'error'). */
export function describeForecastState(forecast) {
  if (forecast?.status === 'insufficient' && forecast.reason === 'no_wallets') return 'No active bank, mobile or cash wallet to forecast.'
  if (forecast?.status === 'insufficient' && forecast.reason === 'history') {
    const days = Number(forecast.daysOfHistory) || 0
    return `The forecast needs two weeks of transactions on these wallets. It has ${days} ${plural(days, 'day')}.`
  }
  return 'The forecast could not be worked out.'
}

/**
 * A line as one string, for tests and for accessible names.
 * @param {Seg[]} segments
 * @param {(amount: number) => string} [formatMoney] - whole-naira formatter; negatives are its business, a leading + is added here
 */
export function plainText(segments, formatMoney = (amount) => String(Math.round(amount))) {
  let out = ''
  for (const segment of segments || []) {
    if (typeof segment === 'string') out += segment
    else if (segment && typeof segment === 'object' && 'money' in segment) {
      const amount = Number(segment.money) || 0
      out += `${segment.sign && Math.round(amount) > 0 ? '+' : ''}${formatMoney(amount)}`
    }
  }
  return out
}
