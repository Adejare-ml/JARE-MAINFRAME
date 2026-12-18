/**
 * Calendar arithmetic on `YYYY-MM-DD` strings.
 *
 * Whole days only, counted in UTC, so nothing here can be moved by the
 * device's time zone or by a daylight-saving change: a day is a number, and
 * two days differ by a subtraction. No `Date` crosses a signature and `Intl`
 * is not used, so the same input gives the same string in the browser, under
 * plain Node in CI and in a test, whatever the locale.
 *
 * A date that cannot be read gives NaN (numbers), null (dates) or '' (words),
 * never an exception and never a date that looks real.
 */

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86400000
const EACH_DAY_CAP = 400

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

function isLeap(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year, month) {
  if (month === 2) return isLeap(year) ? 29 : 28
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

/** [year, month 1..12, day] of a real date in the strict form, else null. */
function parts(ymd) {
  if (typeof ymd !== 'string') return null
  const match = YMD.exec(ymd)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
  return [year, month, day]
}

/** Days since 1970-01-01 of a proleptic Gregorian date (integer arithmetic only). */
function daysFromCivil(year, month, day) {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yearOfEra = y - era * 400
  const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

/** The inverse of daysFromCivil. */
function civilFromDays(n) {
  const z = n + 719468
  const era = Math.floor(z / 146097)
  const dayOfEra = z - era * 146097
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365,
  )
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const shifted = Math.floor((5 * dayOfYear + 2) / 153)
  const day = dayOfYear - Math.floor((153 * shifted + 2) / 5) + 1
  const month = shifted < 10 ? shifted + 3 : shifted - 9
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0)
  return [year, month, day]
}

function build(year, month, day) {
  if (year < 0 || year > 9999) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** True for a real calendar date written exactly as YYYY-MM-DD. */
export function isYmd(s) {
  return parts(s) !== null
}

/** Days since the epoch (UTC); NaN when `ymd` is not a real date. */
export function dayNumber(ymd) {
  const p = parts(ymd)
  return p ? daysFromCivil(p[0], p[1], p[2]) : NaN
}

/** The date `n` days after the epoch; null when `n` is not a whole-day number in range. */
export function ymdFromDayNumber(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const [year, month, day] = civilFromDays(Math.floor(n))
  return build(year, month, day)
}

/** `ymd` plus `n` days (n may be negative); null when either is unreadable. */
export function addDays(ymd, n) {
  return ymdFromDayNumber(dayNumber(ymd) + n)
}

/** Whole days from `a` to `b`: b minus a. NaN when either is unreadable. */
export function diffDays(a, b) {
  return dayNumber(b) - dayNumber(a)
}

/** The last day of `ymd`'s month. */
export function monthEnd(ymd) {
  const p = parts(ymd)
  return p ? build(p[0], p[1], daysInMonth(p[0], p[1])) : null
}

/**
 * `months` months from `ymd`'s month, on `dayOfMonth` (its own day by
 * default), or on the last day the target month has when it is shorter.
 */
export function addMonthsClamped(ymd, months, dayOfMonth) {
  const p = parts(ymd)
  if (!p || !Number.isFinite(months)) return null
  const index = p[0] * 12 + (p[1] - 1) + Math.trunc(months)
  const year = Math.floor(index / 12)
  const month = index - year * 12 + 1
  const wanted = Number.isFinite(dayOfMonth) ? Math.max(1, Math.trunc(dayOfMonth)) : p[2]
  return build(year, month, Math.min(wanted, daysInMonth(year, month)))
}

/** Every date from `from` to `to`, both included. [] when reversed or unreadable; never more than 400. */
export function eachDay(from, to) {
  const start = dayNumber(from)
  const end = dayNumber(to)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return []
  const out = []
  for (let n = start; n <= end && out.length < EACH_DAY_CAP; n++) out.push(ymdFromDayNumber(n))
  return out
}

/**
 * The calendar date of an ISO instant as read at a fixed offset from UTC
 * (60 for Lagos). null when the instant cannot be read.
 */
export function ymdAtOffset(iso, offsetMinutes) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null
  const instant = Date.parse(iso)
  if (!Number.isFinite(instant)) return null
  return ymdFromDayNumber(Math.floor((instant + (Number(offsetMinutes) || 0) * 60000) / MS_PER_DAY))
}

/** 'Sat 26 Dec'. */
export function formatDay(ymd) {
  const p = parts(ymd)
  if (!p) return ''
  // 1 January 1970 was a Thursday.
  const weekday = (((daysFromCivil(p[0], p[1], p[2]) + 4) % 7) + 7) % 7
  return `${WEEKDAYS[weekday]} ${p[2]} ${MONTHS_SHORT[p[1] - 1]}`
}

/** '26 Dec'. */
export function shortDay(ymd) {
  const p = parts(ymd)
  return p ? `${p[2]} ${MONTHS_SHORT[p[1] - 1]}` : ''
}

/** 'December'. */
export function monthName(ymd) {
  const p = parts(ymd)
  return p ? MONTHS[p[1] - 1] : ''
}
