/**
 * Debt and rotating-savings maths.
 *
 * Ajo and esusu are the reason this module exists. A contribution logs as an
 * ordinary expense, and no amount of reading the ledger tells you which round
 * you are in or when the pot reaches you -- twelve identical debits look the
 * same whether the payout is next month or in September.
 */

export const DIRECTIONS = [
  { value: 'i_owe', label: 'I owe' },
  { value: 'owed_to_me', label: 'Owed to me' },
]

/** `icon` is a glyph name for <Icon> (src/components/ui/Icon.jsx). */
export const KINDS = [
  { value: 'loan', label: 'Loan', icon: 'card' },
  { value: 'ajo', label: 'Ajo', icon: 'users' },
  { value: 'esusu', label: 'Esusu', icon: 'repeat' },
]

export const isRotating = (kind) => kind === 'ajo' || kind === 'esusu'

/**
 * Which ledger direction repays a debt: money leaving for what I owe, money
 * arriving for what is owed to me.
 * @returns {'debit'|'credit'}
 */
export function repayingType(debt) {
  return debt?.direction === 'owed_to_me' ? 'credit' : 'debit'
}

/**
 * The ledger rows that count as repayment of this debt: linked to it, not
 * voided, and in the repaying direction. A voided row drops out here rather
 * than needing a reversal anywhere -- that is the point of deriving the
 * total instead of bumping `amount_paid` on every payment.
 *
 * @param {object[]} rows - transactions with at least debt_id, type, amount, voided
 * @param {object} debt
 */
export function linkedPayments(rows, debt) {
  if (!debt?.id) return []
  const type = repayingType(debt)
  return (rows || []).filter(
    (row) => row?.debt_id === debt.id && !row.voided && row.type === type,
  )
}

/**
 * Everything paid on a debt: the typed baseline (`amount_paid`, what was
 * paid before the ledger link existed) plus every linked repayment row.
 *
 * @param {object} debt
 * @param {object[]} [rows] - linked transactions, any debt's; filtered here
 */
export function paidTotal(debt, rows = []) {
  const baseline = Number(debt?.amount_paid) || 0
  return linkedPayments(rows, debt).reduce((sum, row) => sum + (Number(row.amount) || 0), baseline)
}

/** paidTotal for every debt at once, keyed by id. */
export function paidTotals(debts, rows = []) {
  const out = {}
  for (const debt of debts || []) {
    if (debt?.id) out[debt.id] = paidTotal(debt, rows)
  }
  return out
}

/** The paid figure a caller supplied, or the typed one on the row. */
function paidOr(debt, paid) {
  return paid == null ? Number(debt?.amount_paid) || 0 : Number(paid) || 0
}

/**
 * What is still outstanding on a loan.
 * @param {object} debt
 * @param {number} [paid] - total paid, when derived from the ledger; defaults to `amount_paid`
 * @returns {number} never negative -- overpayment reads as settled, not as a debt owed back
 */
export function outstanding(debt, paid) {
  return Math.max(0, (Number(debt?.principal) || 0) - paidOr(debt, paid))
}

/**
 * Progress through a loan, 0..1.
 * @param {object} debt
 * @param {number} [paid] - as for outstanding
 * @returns {number|null} null when there is no principal to measure against
 */
export function repaymentProgress(debt, paid) {
  const principal = Number(debt?.principal) || 0
  if (principal <= 0) return null
  return Math.min(1, paidOr(debt, paid) / principal)
}

/**
 * Where a rotating cycle stands.
 *
 * @returns {{position: number, size: number, roundsLeft: number, contributed: number, expectedPot: number}|null}
 */
export function cycleStatus(debt) {
  if (!isRotating(debt?.kind)) return null

  const size = Number(debt.cycle_size) || 0
  if (size <= 0) return null

  const position = Math.min(Math.max(Number(debt.cycle_position) || 1, 1), size)
  const contribution = Number(debt.contribution) || 0

  return {
    position,
    size,
    roundsLeft: size - position,
    contributed: contribution * position,
    // What you take home when the pot rotates to you: everyone pays in once
    // per round, including you.
    expectedPot: contribution * size,
  }
}

/**
 * When a loan reaches zero, at a flat monthly payment.
 *
 * No interest rate: these are personal loans, ajo and esusu, not bank credit
 * with a compounding balance, so principal minus a flat monthly amount is the
 * honest arithmetic rather than false precision this app has no rate to back
 * up. The payment is the caller's own plan (`debts.monthly_payment`), not
 * derived from anything else -- there is no "minimum payment" here to infer.
 *
 * @param {object} debt
 * @param {number} monthlyPayment
 * @param {Date} [now]
 * @param {number} [paid] - as for outstanding
 * @returns {{monthsRemaining: number, payoffDate: string} | null} null when
 *   there is a balance left but no payment to project it forward with
 */
export function payoffProjection(debt, monthlyPayment, now = new Date(), paid) {
  const remaining = outstanding(debt, paid)
  if (remaining <= 0) return { monthsRemaining: 0, payoffDate: dateOnly(now) }

  const payment = Number(monthlyPayment) || 0
  if (payment <= 0) return null

  const monthsRemaining = Math.ceil(remaining / payment)
  return { monthsRemaining, payoffDate: dateOnly(addMonths(now, monthsRemaining)) }
}

/**
 * `months` months after `date`, on the same day of the month or the last
 * day the target month has. `new Date(y, m + 1, 31)` from 31 January lands
 * on 3 March; this lands on 28 February, the way nextDueDate already did.
 */
export function addMonths(date, months) {
  const first = new Date(date.getFullYear(), date.getMonth() + months, 1)
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), lastDay))
}

/**
 * The open debts a ledger row could count toward: direction must match
 * (a debit repays what I owe, a credit what is owed to me), rotating
 * savings are contributions rather than repayments, and a settled debt is
 * done. Sorted by counterparty for a picker.
 *
 * @param {object[]} debts
 * @param {{type?: string}} row
 */
export function linkableDebts(debts, row) {
  if (!row?.type) return []
  return (debts || [])
    .filter((d) => d && !d.settled && !isRotating(d.kind) && repayingType(d) === row.type)
    .sort((a, b) => String(a.counterparty || '').localeCompare(String(b.counterparty || '')))
}

export const PAYOFF_STRATEGIES = [
  { value: 'snowball', label: 'Snowball', hint: 'smallest balance first' },
  { value: 'avalanche', label: 'Avalanche', hint: 'largest balance first' },
]

/** Longer than this and the plan is "not with this budget". */
export const PAYOFF_MAX_MONTHS = 120

/**
 * A payoff plan across every open loan I owe, at one monthly budget.
 *
 * Each month every debt with a `monthly_payment` gets at least that much,
 * then whatever is left of the budget goes to the first debt in the chosen
 * order; a debt that reaches zero frees its payment for the next one. No
 * interest: these are personal loans, so "avalanche" here means largest
 * balance first (the honest reading without a rate), and the two orders
 * only differ when there is more than one debt.
 *
 * @param {object[]} debts
 * @param {number} monthlyBudget
 * @param {'snowball'|'avalanche'} [strategy]
 * @param {{now?: Date, paidByDebt?: Record<string, number>}} [options]
 * @returns {{
 *   order: Array<{debt: object, outstanding: number, payoffDate: string, monthsRemaining: number, paid: number}>,
 *   months: number, totalOutstanding: number, minimums: number, budget: number, feasible: boolean, reason: string|null,
 *   schedule: Array<{month: number, allocations: Record<string, number>}>
 * }}
 */
export function planPayoff(debts, monthlyBudget, strategy = 'snowball', { now = new Date(), paidByDebt = {} } = {}) {
  const budget = Number(monthlyBudget) || 0
  const open = (debts || [])
    .filter((d) => d && !d.settled && !isRotating(d.kind) && d.direction === 'i_owe')
    .map((d) => ({ debt: d, left: outstanding(d, paidByDebt[d.id]), minimum: Math.max(0, Number(d.monthly_payment) || 0) }))
    .filter((d) => d.left > 0)
  const totalOutstanding = open.reduce((s, d) => s + d.left, 0)
  const minimums = open.reduce((s, d) => s + Math.min(d.minimum, d.left), 0)
  const base = { order: [], months: 0, totalOutstanding, minimums, budget, schedule: [] }

  if (open.length === 0) return { ...base, feasible: true, reason: null }
  if (budget <= 0) return { ...base, feasible: false, reason: 'set a monthly amount to put toward debts' }
  if (budget < minimums) {
    return { ...base, feasible: false, reason: `the monthly payments you have set add up to more than this budget` }
  }

  const ordered = open
    .slice()
    .sort((a, b) => (strategy === 'avalanche' ? b.left - a.left : a.left - b.left) || String(a.debt.counterparty || '').localeCompare(String(b.debt.counterparty || '')))
  const state = ordered.map((d) => ({ ...d, remaining: d.left, paid: 0, doneMonth: null }))
  const schedule = []

  for (let month = 1; month <= PAYOFF_MAX_MONTHS; month++) {
    let pool = budget
    const allocations = {}
    // Minimums first, so a payment the owner promised is always honoured.
    for (const d of state) {
      if (d.remaining <= 0) continue
      const pay = Math.min(d.minimum, d.remaining, pool)
      if (pay > 0) {
        allocations[d.debt.id] = (allocations[d.debt.id] || 0) + pay
        d.remaining -= pay
        d.paid += pay
        pool -= pay
      }
    }
    // Then the rest of the budget, to the first debt still open in order.
    for (const d of state) {
      if (pool <= 0) break
      if (d.remaining <= 0) continue
      const pay = Math.min(d.remaining, pool)
      allocations[d.debt.id] = (allocations[d.debt.id] || 0) + pay
      d.remaining -= pay
      d.paid += pay
      pool -= pay
    }
    for (const d of state) if (d.remaining <= 0 && d.doneMonth == null) d.doneMonth = month
    schedule.push({ month, allocations })
    if (state.every((d) => d.remaining <= 0)) break
  }

  const feasible = state.every((d) => d.doneMonth != null)
  const months = feasible ? Math.max(...state.map((d) => d.doneMonth)) : PAYOFF_MAX_MONTHS
  return {
    ...base,
    feasible,
    reason: feasible ? null : `not within ${PAYOFF_MAX_MONTHS / 12} years at this budget`,
    months,
    schedule,
    order: state.map((d) => ({
      debt: d.debt,
      outstanding: d.left,
      paid: d.paid,
      monthsRemaining: d.doneMonth ?? PAYOFF_MAX_MONTHS,
      payoffDate: d.doneMonth == null ? null : dateOnly(addMonths(now, d.doneMonth)),
    })),
  }
}

/** Local YYYY-MM-DD, kept in this module rather than importing queries.js so
 *  debts.js stays as dependency-free as it has been since it was written. */
function dateOnly(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Days until a date, from today. Negative means overdue.
 * @param {string} dateStr - YYYY-MM-DD
 * @param {Date} [now]
 * @returns {number|null}
 */
export function daysUntil(dateStr, now = new Date()) {
  if (!dateStr) return null
  const target = new Date(`${dateStr}T00:00:00`)
  if (Number.isNaN(target.getTime())) return null

  const midnightToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target - midnightToday) / 86400000)
}

/**
 * Debts worth surfacing on Daily HQ: due or paying out inside the window, or
 * already overdue.
 *
 * @param {object[]} debts
 * @param {number} [withinDays]
 * @param {Date} [now]
 * @returns {Array<{debt: object, date: string, days: number, kind: 'due'|'payout'}>}
 */
export function upcomingDebts(debts, withinDays = 7, now = new Date(), paidByDebt = {}) {
  const items = []

  for (const debt of debts || []) {
    if (debt.settled) continue
    // A loan the ledger has already repaid (linked rows, 029) is not due,
    // whatever its settled flag says; the owner just has not marked it.
    const paid = paidByDebt[debt.id]
    if (!isRotating(debt.kind) && (Number(debt.principal) || 0) > 0 && outstanding(debt, paid) <= 0) continue

    for (const [field, kind] of [['due_date', 'due'], ['payout_date', 'payout']]) {
      const date = kind === 'due' ? nextDueDate(debt, now) : debt[field]
      const days = daysUntil(date, now)
      if (days === null) continue
      // A payout whose date has passed was either received or missed; either
      // way it is history, not a reminder. A missed payment stays visible.
      if (kind === 'payout' && days < 0) continue
      if (days <= withinDays) items.push({ debt, date, days, kind })
    }
  }

  return items.sort((a, b) => a.days - b.days)
}

/**
 * The due date to remind about. A loan with a monthly payment has one every
 * month, so a due_date in the past rolls forward a month at a time until
 * it is no earlier than today's month; a one-off date stays where it is,
 * overdue included.
 */
export function nextDueDate(debt, now = new Date()) {
  const start = debt?.due_date
  if (!start || !(Number(debt?.monthly_payment) > 0)) return start || null
  const [y, m, d] = start.split('-').map(Number)
  if (!y || !m || !d) return start
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  let date = new Date(y, m - 1, d)
  for (let i = 0; i < 120 && date < today; i++) {
    const next = new Date(date.getFullYear(), date.getMonth() + 1, 1)
    const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()
    date = new Date(next.getFullYear(), next.getMonth(), Math.min(d, lastDay))
  }
  return dateOnly(date)
}

/**
 * Totals for the summary row. Rotating savings are counted at what you have
 * put in so far, not at the pot: the money is contributed, not owed.
 *
 * @param {object[]} debts
 * @param {Record<string, number>} [paidByDebt] - from paidTotals, when the
 *   ledger link is live; without it the typed amount_paid is used
 */
export function debtTotals(debts, paidByDebt = {}) {
  let iOwe = 0
  let owedToMe = 0
  let inCycles = 0

  for (const debt of debts || []) {
    if (debt.settled) continue

    if (isRotating(debt.kind)) {
      inCycles += cycleStatus(debt)?.contributed || 0
      continue
    }

    const left = outstanding(debt, paidByDebt[debt.id])
    if (debt.direction === 'i_owe') iOwe += left
    else owedToMe += left
  }

  return { iOwe, owedToMe, inCycles }
}

/**
 * Dated money movements the debts table implies inside the next `horizonDays`.
 *
 * For the balance forecast: what leaves (an instalment, a one-off repayment,
 * the next ajo contribution) and what arrives (a payout). Money owed to me is
 * never counted on; it is listed so the forecast can say so. Whether an
 * expected payment has already been made is not decided here: nothing in the
 * app advances `due_date`, so the caller checks the ledger.
 *
 * @param {object[]} debts
 * @param {{now?: Date, horizonDays?: number, paidByDebt?: Record<string, number>}} [options]
 * @returns {{
 *   events: Array<{id: string, date: string, amount: number, direction: 'in'|'out', kind: 'debt'|'ajo'|'payout',
 *     label: string, source: 'debt', certainty: 'firm', overdue: boolean, originalDate: string|null, meta: {debtId: string}}>,
 *   notCounted: {receivables: Array<{debtId: string, label: string, amount: number, date: string|null}>,
 *     overdue: Array<{debtId: string, label: string, amount: number, date: string}>, undated: number}
 * }}
 */
export function debtEvents(debts, { now = new Date(), horizonDays = 45, paidByDebt = {} } = {}) {
  /** A late ajo contribution is still expected for this long; then the round is taken as paid or skipped. */
  const AJO_LATE_DAYS = 7
  /** A missed monthly instalment shows as due today for this long (as on the Debts page). */
  const INSTALMENT_LATE_DAYS = 7
  /** A one-off loan this far past its date is no longer forecast, only listed. */
  const LOAN_LATE_DAYS = 30

  const today = dateOnly(now)
  const events = []
  const notCounted = { receivables: [], overdue: [], undated: 0 }
  const paid = paidByDebt || {}

  const push = (debt, kind, direction, date, amount, label, originalDate = null) => {
    events.push({
      id: `${kind}:${debt.id}:${originalDate || date}`,
      date,
      amount,
      direction,
      kind,
      label,
      source: 'debt',
      certainty: 'firm',
      overdue: originalDate !== null,
      originalDate,
      meta: { debtId: debt.id },
    })
  }

  for (const debt of debts || []) {
    if (!debt || debt.settled) continue
    const label = String(debt.counterparty || '').trim() || 'Debt'

    if (isRotating(debt.kind)) {
      const payoutIn = daysUntil(debt.payout_date, now)
      const pot = cycleStatus(debt)?.expectedPot || 0
      if (payoutIn !== null && payoutIn >= 0 && payoutIn <= horizonDays && pot > 0) {
        push(debt, 'payout', 'in', debt.payout_date, pot, `${label} payout`)
      }

      // One contribution only: the table stores the next date, not the cadence.
      const contribution = Number(debt.contribution) || 0
      const dueIn = daysUntil(debt.due_date, now)
      if (contribution > 0 && dueIn !== null) {
        if (dueIn < 0 && dueIn >= -AJO_LATE_DAYS) push(debt, 'ajo', 'out', today, contribution, label, debt.due_date)
        else if (dueIn >= 0 && dueIn <= horizonDays) push(debt, 'ajo', 'out', debt.due_date, contribution, label)
      }
      continue
    }

    let left = outstanding(debt, paid[debt.id])

    if (debt.direction === 'owed_to_me') {
      if (left > 0) notCounted.receivables.push({ debtId: debt.id, label, amount: left, date: debt.due_date || null })
      continue
    }

    if (left <= 0) continue
    if (!debt.due_date) {
      notCounted.undated += 1
      continue
    }

    const monthly = Number(debt.monthly_payment) || 0
    if (monthly > 0) {
      const first = nextDueDate(debt, now)
      if (daysUntil(first, now) === null) continue
      const [dueYear, dueMonth, dueDay] = debt.due_date.split('-').map(Number)
      const [firstYear, firstMonth] = first.split('-').map(Number)
      // Every instalment is counted in months from the original date, so a
      // loan due on the 31st stays on the 31st after a short month.
      const origin = new Date(dueYear, dueMonth - 1, dueDay)
      const monthsOn = (firstYear - dueYear) * 12 + (firstMonth - dueMonth)
      const instalment = (k) => dateOnly(addMonths(origin, monthsOn + k))

      // nextDueDate rolls a passed date forward, so without this a missed
      // instalment would vanish the morning after it was due.
      const prev = instalment(-1)
      const prevIn = daysUntil(prev, now)
      if (prev >= debt.due_date && prevIn !== null && prevIn < 0 && prevIn >= -INSTALMENT_LATE_DAYS) {
        const amount = Math.min(monthly, left)
        push(debt, 'debt', 'out', today, amount, label, prev)
        left -= amount
      }

      for (let k = 0; k < 120 && left > 0; k++) {
        const date = instalment(k)
        const dueIn = daysUntil(date, now)
        if (dueIn === null || dueIn > horizonDays) break
        if (dueIn < 0) continue
        const amount = Math.min(monthly, left)
        push(debt, 'debt', 'out', date, amount, label)
        left -= amount
      }
      continue
    }

    const dueIn = daysUntil(debt.due_date, now)
    if (dueIn === null) continue
    if (dueIn < -LOAN_LATE_DAYS) notCounted.overdue.push({ debtId: debt.id, label, amount: left, date: debt.due_date })
    else if (dueIn < 0) push(debt, 'debt', 'out', today, left, label, debt.due_date)
    else if (dueIn <= horizonDays) push(debt, 'debt', 'out', debt.due_date, left, label)
  }

  // Array.prototype.sort is stable, so same-day events keep the order of the debts.
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  return { events, notCounted }
}
