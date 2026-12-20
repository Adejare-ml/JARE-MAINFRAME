/**
 * The year in review: everything spent and earned from 1 January to a given
 * day, month by month, read exactly the way every other money figure is.
 *
 * There is no new definition here. Each month is handed to monthPosition
 * (src/lib/position.js), the one money truth Daily HQ, Budget, the week
 * review and Ask already read: own-wallet moves paired, refunds netted, an
 * unpaired Cash Received on a bank or mobile wallet counted as income. The
 * year is those months added up, so the year's total is always the sum of
 * what each month's page says (tests/yearRecap.test.js holds it to that).
 * Which single rows counted as spending is asked of summarizeMonth one row
 * at a time with the month's own pairing, for the same reason.
 *
 * A month with no rows is "no data", not ₦0: the ledger may simply not
 * reach back that far, and a month that cost nothing is a different claim.
 *
 * Pure: rows and wallets in, figures out. Loading is src/lib/yearData.js,
 * the panel src/components/money/YearReview.jsx, the scheduled prose
 * scripts/year-recap.mjs.
 */
import { monthPosition, positionFrom } from './position.js'
import { summarizeMonth } from './summary.js'
import { isYmd, diffDays, monthEnd, monthName } from './dayMath.js'
import { formatNairaWhole } from './formatters.js'

/**
 * The flat in "if you had saved it all". A rough, round figure for a modest
 * two-bedroom flat in Lagos, chosen for the joke and nothing else: it is
 * not a price anyone quoted, Lagos prices vary several times over by area,
 * and the page says "roughly" beside it. Change it freely.
 */
export const FLAT_PRICE_ROUGH = 40_000_000
export const FLAT_LABEL = 'two-bedroom flat in Lagos'

/** How many categories the year names. */
export const TOP_CATEGORIES = 5

/**
 * A first month whose first row is later than this day is read as the
 * ledger starting partway through it, not as a quiet month.
 */
export const LEDGER_START_GRACE_DAYS = 7

/** Daily HQ shows the year from this day of December... */
export const SHOW_FROM_DECEMBER_DAY = 20

const pad = (n) => String(n).padStart(2, '0')

/** The first day the year's figures read: 14 days before 1 January (positionFrom), so a refund or a move across New Year is paired. */
export function yearFrom(year) {
  return positionFrom(`${year}-01-01`)
}

/**
 * Daily HQ's Year in review: from 20 December (this year, to today) to 31
 * January (last year, whole). null on any other day.
 * @param {string} today - local YYYY-MM-DD
 * @returns {{year: number, through: string}|null}
 */
export function showOnDailyHQ(today) {
  if (!isYmd(today)) return null
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const day = Number(today.slice(8, 10))
  if (month === 12 && day >= SHOW_FROM_DECEMBER_DAY) return { year, through: today }
  if (month === 1) return { year: year - 1, through: `${year - 1}-12-31` }
  return null
}

/**
 * The year a run on `today` recaps: last year, whole, in January (a late or
 * manual run after New Year); this year to today otherwise.
 * @param {string} today - local YYYY-MM-DD
 * @returns {{year: number, through: string}|null}
 */
export function recapPeriod(today) {
  if (!isYmd(today)) return null
  const year = Number(today.slice(0, 4))
  if (today.slice(5, 7) === '01') return { year: year - 1, through: `${year - 1}-12-31` }
  return { year, through: today }
}

/**
 * "If you had saved it all": the year's spend against one rough flat.
 * A playful aside; FLAT_PRICE_ROUGH says why the number is what it is.
 * @param {number} spent
 * @param {number} [price]
 * @returns {{price: number, share: number, percent: number|null, flats: number|null, text: string}|null}
 */
export function savedItAll(spent, price = FLAT_PRICE_ROUGH) {
  const amount = Number(spent) || 0
  if (amount <= 0 || !(price > 0)) return null
  const share = amount / price
  const priceText = formatNairaWhole(price)
  if (share >= 1) {
    const flats = Math.round(share * 10) / 10
    return { price, share, percent: null, flats, text: `about ${flats} ${FLAT_LABEL.replace('flat', 'flats')}, at ${priceText} each` }
  }
  const raw = share * 100
  // Trimmed to six places before rounding, so 1.545 reads 1.5 on every engine.
  const percent = raw < 1 ? null : raw < 10 ? Math.round(Number(raw.toFixed(6)) * 10) / 10 : Math.round(raw)
  const lead = percent == null ? 'less than 1%' : `about ${percent}%`
  return { price, share, percent, flats: null, text: `${lead} of a ${priceText} ${FLAT_LABEL}` }
}

/** Every month key from January to `through`'s month. */
function monthsTo(year, through) {
  const last = Number(through.slice(5, 7))
  return Array.from({ length: last }, (_, i) => `${year}-${pad(i + 1)}`)
}

/**
 * @param {object} input
 * @param {object[]} input.wallets - every wallet, active or not
 * @param {object[]} input.rows - transactions from yearFrom(year) to `through` at least
 *   (id, type, amount, category, wallet_id, transaction_date, recipient, description, voided)
 * @param {number} input.year
 * @param {string} input.through - the last day counted, YYYY-MM-DD, in `year`
 */
export function yearRecap({ wallets = [], rows = [], year, through } = {}) {
  const y = Number(year)
  const from = `${y}-01-01`
  const end = isYmd(through) && through.slice(0, 4) === String(y) ? through : `${y}-12-31`
  const usable = (Array.isArray(rows) ? rows : []).filter((t) => t && isYmd(t.transaction_date) && t.transaction_date <= end)

  const months = []
  const byCategory = new Map()
  let spent = 0
  let income = 0
  let movedAside = 0
  let refundsNetted = 0
  let transactionCount = 0
  let expenseCount = 0
  let biggest = null

  for (const key of monthsTo(y, end)) {
    const monthStart = `${key}-01`
    const monthLast = monthEnd(monthStart)
    const to = monthLast < end ? monthLast : end
    const hasData = usable.some((t) => !t.voided && t.transaction_date >= monthStart && t.transaction_date <= to)
    const entry = { month: key, label: monthName(monthStart), from: monthStart, to, partial: to < monthLast, hasData, spent: null, income: null }
    months.push(entry)
    if (!hasData) continue

    const p = monthPosition({ wallets, rows: usable, today: end, month: monthStart })
    entry.spent = p.spent
    entry.income = p.income
    spent += p.spent
    income += p.income
    movedAside += p.movedAside
    refundsNetted += p.refundsNetted
    for (const { category, total } of p.byCategory) byCategory.set(category, (byCategory.get(category) || 0) + total)

    for (const t of p.rows) {
      const one = summarizeMonth([t], p.liquidWalletIds, p.summaryOptions)
      if (one.spent > 0) {
        expenseCount++
        transactionCount++
        if (!biggest || one.spent > biggest.amount) {
          biggest = {
            amount: one.spent,
            category: t.category || 'Uncategorized',
            date: t.transaction_date,
            description: t.description || null,
            recipient: t.recipient || null,
          }
        }
      } else if (one.income > 0) {
        transactionCount++
      }
    }
  }

  const withData = months.filter((m) => m.hasData)
  // A ledger that starts partway through its first month (the app was set
  // up in July, say) has not had that month whole: it is partial, so it
  // cannot be the calmest, and the average a day counts from its first row.
  const first = withData[0]
  if (first) {
    const earliest = usable
      .filter((t) => !t.voided && t.transaction_date >= first.from && t.transaction_date <= first.to)
      .reduce((min, t) => (t.transaction_date < min ? t.transaction_date : min), first.to)
    if (Number(earliest.slice(8, 10)) > LEDGER_START_GRACE_DAYS) {
      first.partial = true
      first.startsOn = earliest
    }
  }
  const complete = withData.filter((m) => !m.partial)
  const pick = (list, better) => list.reduce((best, m) => (!best || better(m.spent, best.spent) ? m : best), null)
  const shape = (m) => (m ? { month: m.month, label: m.label, spent: m.spent, partial: m.partial } : null)
  const priciest = pick(withData, (a, b) => a > b)
  const calmest = pick(complete, (a, b) => a < b)

  const firstDay = first ? first.startsOn || first.from : null
  const perDayFrom = firstDay && firstDay > from ? firstDay : from
  const days = diffDays(from, end) + 1
  const perDayDays = diffDays(perDayFrom, end) + 1

  return {
    year: y,
    from,
    through: end,
    days,
    spent,
    income,
    net: income - spent,
    movedAside,
    refundsNetted,
    months,
    monthsWithData: withData.length,
    topCategories: [...byCategory.entries()]
      .map(([category, total]) => ({ category, total, share: spent > 0 ? total / spent : 0 }))
      .sort((a, b) => b.total - a.total)
      .slice(0, TOP_CATEGORIES),
    biggest,
    priciestMonth: shape(priciest),
    // The calmest of the finished months: the one still running has not had
    // its chance to cost anything yet. None when it would be the priciest too.
    calmestMonth: calmest && calmest.month !== priciest?.month ? shape(calmest) : null,
    transactionCount,
    expenseCount,
    perDay: withData.length > 0 ? { amount: spent / perDayDays, days: perDayDays, from: perDayFrom } : null,
    savedItAll: savedItAll(spent),
  }
}
