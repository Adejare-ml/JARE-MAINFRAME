import { walletSource } from './walletRouting.js'
import { hasColumn } from './schema.js'
import { isValidDate } from './normalize.js'

/**
 * Shared Supabase query helpers for transactions.
 *
 * Three things every list query here gets right, which `select('*')` did not:
 *
 * 1. `raw_email` is never selected. It holds bank email bodies, and pulling it
 *    into a list view means every page load drags kilobytes per row over a
 *    mobile connection to render a number and a label.
 * 2. Rows are bounded and filtered in Postgres, not in the browser. Fetching
 *    the whole table and calling `.filter()` on it is invisible at 13 rows and
 *    painful at 5,000.
 * 3. Columns that arrive with a migration are dropped from the list when the
 *    database has not caught up. This is not hypothetical tidiness: naming one
 *    such column unconditionally is what took Daily HQ, Budget and the Ledger
 *    down together. See src/lib/schema.js.
 */

/**
 * Columns a list view wants but only gets after a migration has been run.
 *
 * Every value here must also be a key in GATED_COLUMNS in schema.js, which is
 * what maps it to the file the user has to run -- and, more importantly, what
 * the startup probe actually asks the database about. A column listed here and
 * missing there is silently inert: the probe never checks it, `hasColumn`
 * always answers true, and the query goes out naming a column that may not
 * exist. That drift happened once with `voided` and would have reproduced the
 * outage; a test in tests/schema.test.js now fails if the two disagree.
 *
 * Exported for that test.
 */
export const GATED_LIST_COLUMNS = {
  explanation: 'transactions.explanation',
  voided: 'transactions.voided',
  debt_id: 'transactions.debt_id',
}

const BASE_LIST_COLUMNS = [
  'id',
  'type',
  'amount',
  'currency',
  'source',
  'category',
  'description',
  'recipient',
  'note',
  'explanation',
  'want_or_need',
  'wallet_id',
  'transaction_date',
  'transaction_time',
  'transaction_id',
  'available_balance',
  'confidence',
  'reviewed',
  'debt_id',
  'created_at',
]

const BASE_SUMMARY_COLUMNS = [
  'id',
  'type',
  'amount',
  'category',
  'wallet_id',
  'transaction_date',
  'voided',
]

/** Drop any column the database does not have yet. */
function available(columns) {
  return columns.filter((c) => !GATED_LIST_COLUMNS[c] || hasColumn(GATED_LIST_COLUMNS[c])).join(', ')
}

/**
 * Order a goals query by slot, but only if `slot` exists.
 *
 * Same trap as the transaction column list, in a different shape: ordering by a
 * column the database does not have is a 42703 that takes the whole page down.
 * Without 003 the goals still load, just in creation order -- which is what the
 * app did before slots existed.
 *
 * @param {object} query - a supabase query builder on `goals`
 */
export function orderGoalsBySlot(query) {
  const ordered = hasColumn('goals.slot')
    ? query.order('slot', { ascending: true, nullsFirst: false })
    : query
  return ordered.order('created_at', { ascending: true })
}

/**
 * Everything a list or summary view needs. Deliberately excludes raw_email.
 *
 * A function rather than a constant because the answer depends on the live
 * schema, which is not known until the probe runs. Call it at query time, not
 * at module scope.
 */
export function transactionListColumns() {
  return available(BASE_LIST_COLUMNS)
}

/** Just enough to add up. `category` is here because the month totals must
 *  exclude transfer categories (Savings Transfer, Cash Withdrawal, Cash
 *  Received) -- without it, moving money to PiggyVest reads as spending it. */
export function transactionSummaryColumns() {
  return available(BASE_SUMMARY_COLUMNS)
}

/**
 * The summary list plus who the money went to -- what recurring.js groups
 * on. UpcomingBills selected the summary list for its first months in
 * production and detected nothing, because every payee read as blank.
 */
export function transactionRecurrenceColumns() {
  return available([...BASE_SUMMARY_COLUMNS, 'recipient', 'description'])
}

export const PAGE_SIZE = 50

/**
 * What "needs my attention" means, in one place.
 *
 * This predicate used to be written out at four separate call sites, which is
 * three chances for them to disagree. It also used to include
 * `category.eq.Uncategorized`; that clause is now redundant and actively
 * harmful — the sync marks a row reviewed only when both its direction and its
 * category are settled, so an Uncategorized row is always unreviewed anyway,
 * while a row you deliberately reviewed and left as Uncategorized would be
 * dragged back into the queue forever.
 */
export const NEEDS_REVIEW_FILTER = { column: 'reviewed', value: false }

/** True for a row the review queue should show. Mirrors the query predicate. */
export function needsReview(txn) {
  return txn?.reviewed === false
}

/**
 * How long the oldest row has been waiting in the review queue. The queue
 * showed a count and never an age, and seventy rows looked the same whether
 * they arrived this week or in August.
 *
 * @param {string|null|undefined} oldestDate - YYYY-MM-DD of the oldest unreviewed row
 * @param {string} today - YYYY-MM-DD
 * @returns {{days: number, label: string}|null} null when there is no such row
 */
export function queueAge(oldestDate, today) {
  if (!oldestDate || !/^\d{4}-\d{2}-\d{2}/.test(String(oldestDate))) return null
  const from = new Date(`${String(oldestDate).slice(0, 10)}T00:00:00`)
  const to = new Date(`${today}T00:00:00`)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null
  const days = Math.max(0, Math.round((to - from) / 86_400_000))
  const label =
    days === 0 ? 'oldest today' : days === 1 ? 'oldest yesterday' : days < 14 ? `oldest ${days} days ago` : `oldest ${from.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
  return { days, label }
}

/**
 * Hide voided transactions.
 *
 * Must be applied to every query that lists or totals transactions. A voided
 * row that leaks into one place and not another is worse than no void feature
 * at all: the ledger and the summary would disagree and there would be no way
 * to tell which was lying.
 *
 * `summarizeMonth` skips voided rows a second time, on the data rather than in
 * the query, so a call site that forgets this cannot corrupt the month totals.
 *
 * @param {object} query - a supabase query builder on `transactions`
 * @returns {object}
 */
export function excludeVoided(query) {
  // Before migration 006 there is nothing to exclude, and filtering on a column
  // that does not exist is a 42703 that takes the page down -- which is the
  // failure this whole capability check exists to prevent, and one this feature
  // would otherwise have caused a second time.
  if (!hasColumn('transactions.voided')) return query
  return query.eq('voided', false)
}

/**
 * The opposite view: only what has been voided, for the Ledger's Voided
 * chip -- the one way back for a void whose Undo toast has already gone.
 * Nothing before 006 can be voided, so the chip does not exist then either.
 *
 * @param {object} query - a supabase query builder on `transactions`
 * @returns {object}
 */
export function voidedOnly(query) {
  if (!hasColumn('transactions.voided')) return query
  return query.eq('voided', true)
}

/**
 * Keep proposals out of a query that is asking about your actual plan.
 *
 * The counterpart to `excludeVoided`, and load-bearing for the same reason: the
 * planner writes rows into `goals` while you are asleep, and every screen that
 * reads goals without this filter would present a model's suggestion as
 * something you had agreed to. "Drafted, not applied" is not a property of the
 * planner script -- a script can be re-run, edited or misconfigured. It is a
 * property of every read, which is why it lives here and is applied at each one
 * rather than remembered at each one.
 *
 * Before 011 nothing can be a draft, so the filter is skipped -- naming the
 * column unconditionally would be the 42703 that took Daily HQ, Budget and the
 * Ledger down together.
 *
 * @param {object} query - a supabase query builder on `goals`
 * @returns {object}
 */
export function excludeDrafts(query) {
  if (!hasColumn('goals.plan_status')) return query
  return query.eq('plan_status', 'active')
}

/**
 * The savings goals the money figures subtract: save_at_least goals of any
 * cadence whose period can include `today`. Shared by Daily HQ, Budget and
 * the forecast (forecastData.js), so all three subtract the same goals.
 * Before 009 there is no metric column: the caller skips the read.
 *
 * @param {object} client - a Supabase client
 * @param {string} today - local YYYY-MM-DD
 */
export function savingGoalsQuery(client, today) {
  const noon = new Date(`${today}T12:00:00`)
  const month = startOfMonth(noon)
  const week = startOfWeek(noon)
  return excludeDrafts(
    client
      .from('goals')
      .select('*')
      .eq('metric', 'save_at_least')
      .in('period', ['daily', 'weekly', 'monthly'])
      .gte('target_date', week < month ? week : month),
  )
}

/**
 * Format a Date as the YYYY-MM-DD that `transaction_date` stores.
 * Uses local time: "this month" should mean the user's month, not UTC's.
 *
 * @param {Date} date
 * @returns {string}
 */
export function toDateOnly(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** First day of the month containing `date`, as YYYY-MM-DD. */
export function startOfMonth(date = new Date()) {
  return toDateOnly(new Date(date.getFullYear(), date.getMonth(), 1))
}

/** `days` days before `date`, as YYYY-MM-DD. */
export function daysAgo(days, date = new Date()) {
  const d = new Date(date)
  d.setDate(d.getDate() - days)
  return toDateOnly(d)
}

/**
 * Monday of the week containing `date`, as YYYY-MM-DD.
 *
 * Monday because a week that starts on Sunday puts Saturday and Sunday in
 * different weeks, and "how did my week go" is a question about Monday to
 * Sunday. `getDay()` returns 0 for Sunday, which is the off-by-one that makes
 * hand-rolled versions of this wrong for exactly one day in seven.
 *
 * Local time throughout, like every other date helper here: the UTC form made
 * Daily HQ load *yesterday's* priorities between midnight and 1am Lagos.
 *
 * The ledger's "This Week" chip uses this too, so the chip, the week review
 * and the weekly goals all agree on which days are "this week".
 *
 * @param {Date} [date]
 * @returns {string}
 */
export function startOfWeek(date = new Date()) {
  const d = new Date(date)
  const daysSinceMonday = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - daysSinceMonday)
  return toDateOnly(d)
}

/** Sunday of the week containing `date`, as YYYY-MM-DD. */
export function endOfWeek(date = new Date()) {
  const d = new Date(startOfWeek(date) + 'T00:00:00')
  d.setDate(d.getDate() + 6)
  return toDateOnly(d)
}

/** `weeks` weeks before the Monday of `date`'s week, as YYYY-MM-DD. */
export function weeksAgo(weeks, date = new Date()) {
  const d = new Date(startOfWeek(date) + 'T00:00:00')
  d.setDate(d.getDate() - weeks * 7)
  return toDateOnly(d)
}

/** Last day of the month containing `date`, as YYYY-MM-DD. */
export function endOfMonth(date = new Date()) {
  // Day 0 of the *next* month is the last day of this one, and it handles
  // February and leap years without a table of month lengths.
  return toDateOnly(new Date(date.getFullYear(), date.getMonth() + 1, 0))
}

/** The 1st of the month `n` months from `date`'s month. Day-of-month is
 *  dropped first, so the 31st shifted one month never rolls into the next. */
export function shiftMonth(date = new Date(), n = 0) {
  return new Date(date.getFullYear(), date.getMonth() + n, 1)
}

/** A `?month=YYYY-MM` value as a Date on the 1st, or null when it is not one. */
export function parseMonthParam(raw) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(raw || '').trim())
  if (!m) return null
  const month = Number(m[2])
  if (month < 1 || month > 12) return null
  return new Date(Number(m[1]), month - 1, 1)
}

/** Same calendar month as `now`, whatever the day. */
export function isCurrentMonth(date, now = new Date()) {
  return startOfMonth(date) === startOfMonth(now)
}

/** Longest search term we send. Beyond this it is a paste, not a search. */
const SEARCH_MAX = 60

/**
 * Quote a value so PostgREST reads it literally.
 *
 * PostgREST splits a filter list on commas and treats `.`, `:`, `(` and `)`
 * structurally. A search for "Rice, Chicken" would otherwise emit a second,
 * malformed condition -- 400 at best, and at worst a filter that quietly means
 * something other than what was typed. Double quotes make the value opaque;
 * inside them, `"` and `\` need escaping.
 */
function quoteFilterValue(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * The OR-conditions a free-text search expands to, or null for no search.
 *
 * Searches the three fields that hold anything a human would recognise: the
 * bank's narration, who it went to, and the note. `category` is deliberately
 * absent -- there are chips for that, and including it would make searching
 * "food" return every meal rather than the one you meant.
 *
 * @param {string} raw
 * @returns {string[] | null}
 */
export function searchConditions(raw) {
  const trimmed = String(raw || '').trim()
  // One character matches most of the ledger; that is not a search result, it
  // is a full table scan rendered as a list.
  if (trimmed.length < 2) return null

  // % and _ are LIKE wildcards, and PostgREST gives no way to pass an ESCAPE
  // clause -- so a typed % would silently turn the search into "everything".
  const cleaned = trimmed.replace(/[%_]/g, '').slice(0, SEARCH_MAX)
  if (!cleaned) return null

  const pattern = quoteFilterValue(`%${cleaned}%`)
  const conditions = [
    `description.ilike.${pattern}`,
    `recipient.ilike.${pattern}`,
    `note.ilike.${pattern}`,
  ]

  // Typing an amount should find that amount. Exact rather than fuzzy: "5000"
  // meaning "roughly five thousand" is a different feature, and a wrong one to
  // guess at.
  const asNumber = Number(cleaned.replace(/[,₦\s]/g, ''))
  if (Number.isFinite(asNumber) && asNumber > 0) {
    conditions.push(`amount.eq.${asNumber}`)
  }

  return conditions
}

/**
 * Fold several OR-groups into the single `or=` PostgREST parameter.
 *
 * Two groups have to be AND'd together -- a wallet chip *and* a search term
 * means both must hold. The obvious way, calling `.or()` twice, emits two
 * `or=` keys; postgrest-js appends rather than replaces, and nothing in the
 * PostgREST documentation says how repeated top-level logical operators
 * combine. Guessing there means a filter that silently returns the wrong rows,
 * which is the exact failure this codebase keeps finding.
 *
 * Nested `and(...)` inside one `or=` *is* documented, so distribute instead:
 *
 *     (a OR b) AND (c OR d) == (a AND c) OR (a AND d) OR (b AND c) OR (b AND d)
 *
 * Cross-product size is bounded by the callers: at most two groups, of two and
 * four conditions, so at most eight terms.
 *
 * @param {Array<string[]>} groups
 * @returns {string | null}
 */
export function combineOrGroups(groups) {
  const present = (groups || []).filter((g) => g && g.length > 0)
  if (present.length === 0) return null
  if (present.length === 1) return present[0].join(',')

  let combos = present[0].map((c) => [c])
  for (let i = 1; i < present.length; i++) {
    combos = combos.flatMap((combo) => present[i].map((c) => [...combo, c]))
  }
  return combos.map((combo) => `and(${combo.join(',')})`).join(',')
}

/**
 * Apply a named filter and an optional search to a transactions query,
 * server-side.
 *
 * These have to run in Postgres rather than on the fetched array: with
 * pagination, filtering client-side would only ever search the page already
 * loaded, so "Uncategorized" would show whatever happened to be in the most
 * recent 50 rows rather than the actual answer.
 *
 * @param {object} query - a supabase query builder on `transactions`
 * @param {string} filter - filter id, e.g. 'All' or 'wallet:<uuid>'
 * @param {object[]} wallets
 * @param {string} search - free text; ignored when shorter than two characters
 * @param {{from?: string, to?: string, type?: string}} [range] - a date range
 *   (YYYY-MM-DD, inclusive) and a direction, stacked on top of the chip
 * @returns {object} the query with the filter applied
 */
export function applyTransactionFilter(query, filter, wallets = [], search = '', range = {}) {
  // Collected rather than applied inline, because a wallet chip and a search
  // both want an OR and only one `or=` may be sent. See combineOrGroups.
  const orGroups = []

  if (filter === 'Review') {
    query = query.eq(NEEDS_REVIEW_FILTER.column, NEEDS_REVIEW_FILTER.value)
  } else if (filter === 'This Week') {
    query = query.gte('transaction_date', startOfWeek())
  } else if (filter === 'This Month') {
    query = query.gte('transaction_date', startOfMonth())
  } else if (filter === 'Needs') {
    query = query.eq('want_or_need', 'need')
  } else if (filter === 'Wants') {
    query = query.eq('want_or_need', 'want')
  } else if (filter === 'Uncategorized') {
    query = query.eq('category', 'Uncategorized')
  } else if (filter.startsWith('category:')) {
    // Exact match; category names are validated against ALL_CATEGORIES on
    // write, so no pattern escaping is needed.
    query = query.eq('category', filter.slice('category:'.length))
  } else if (filter.startsWith('wallet:')) {
    const walletId = filter.slice('wallet:'.length)
    const wallet = wallets.find((w) => w.id === walletId)
    if (wallet) {
      // Rows synced before wallets carried IDs only have `source`, so match
      // either. walletSource is imported rather than reimplemented: the two
      // must agree or the filter silently stops matching legacy rows.
      orGroups.push([`wallet_id.eq.${walletId}`, `source.eq.${walletSource(wallet)}`])
    }
  }

  // A range and a direction stack on whichever chip is active -- "Transport,
  // last quarter, money out" is one question, not three. A malformed date is
  // ignored rather than sent: PostgREST would 400 the whole page for it.
  if (isValidDate(range?.from)) query = query.gte('transaction_date', range.from)
  if (isValidDate(range?.to)) query = query.lte('transaction_date', range.to)
  if (range?.type === 'debit' || range?.type === 'credit') query = query.eq('type', range.type)

  const search_ = searchConditions(search)
  if (search_) orGroups.push(search_)

  const combined = combineOrGroups(orGroups)
  return combined ? query.or(combined) : query
}

export const SORT_OPTIONS = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'largest', label: 'Largest first' },
  { id: 'smallest', label: 'Smallest first' },
]

/**
 * The order rows come back in.
 *
 * The review queue always reads by what a mistake costs, biggest first: a
 * mis-parsed ₦50,000 transfer is worth catching, a mis-categorised ₦150
 * airtime top-up is not worth scrolling for. Everything else is a ledger,
 * newest first unless asked otherwise.
 *
 * @param {object} query - a supabase query builder on `transactions`
 * @param {string} filter - the active chip
 * @param {'newest'|'oldest'|'largest'|'smallest'} [sort]
 */
export function applyTransactionSort(query, filter, sort = 'newest') {
  if (filter === 'Review') {
    return query.order('amount', { ascending: false }).order('transaction_date', { ascending: false })
  }
  if (sort === 'oldest') {
    return query.order('transaction_date', { ascending: true }).order('created_at', { ascending: true })
  }
  if (sort === 'largest') {
    return query.order('amount', { ascending: false }).order('transaction_date', { ascending: false })
  }
  if (sort === 'smallest') {
    return query.order('amount', { ascending: true }).order('transaction_date', { ascending: false })
  }
  return query.order('transaction_date', { ascending: false }).order('created_at', { ascending: false })
}

/**
 * Build the filter chips. Wallet entries come from the wallets table rather
 * than a hardcoded list, so a bank added in Settings is immediately filterable
 * and a removed one stops appearing.
 *
 * @param {object[]} wallets
 * @returns {Array<{id: string, label: string}>}
 */
export function buildFilterOptions(wallets = []) {
  const walletChips = wallets
    .filter((w) => w.is_active !== false)
    .map((w) => ({ id: `wallet:${w.id}`, label: w.name }))

  return [
    { id: 'All', label: 'All' },
    { id: 'Review', label: 'Review' },
    { id: 'This Week', label: 'This Week' },
    { id: 'This Month', label: 'This Month' },
    ...walletChips,
    { id: 'Needs', label: 'Needs' },
    { id: 'Wants', label: 'Wants' },
    { id: 'Uncategorized', label: 'Uncategorized' },
    ...(hasColumn('transactions.voided') ? [{ id: 'Voided', label: 'Voided' }] : []),
  ]
}
