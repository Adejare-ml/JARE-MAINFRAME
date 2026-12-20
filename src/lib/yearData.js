/**
 * The Year in review's reads, against a Supabase client passed in: the
 * panel passes the browser's, scripts/year-recap.mjs the service-role one
 * with the owner named. The arithmetic is src/lib/yearRecap.js.
 *
 * A year is a few thousand rows, past PostgREST's silent 1000-row cap, so
 * the ledger is read in pages of 1000 the way the forecast reads it
 * (src/lib/forecastData.js): newest first, so a read cut off at the cap
 * loses the oldest rows and says how far back it reached, never the most
 * recent. Only the columns the year needs, gated ones when they exist.
 */
import { hasColumn } from './schema.js'
import { excludeVoided } from './queries.js'
import { yearFrom } from './yearRecap.js'

export const YEAR_PAGE_SIZE = 1000
/** Twenty thousand rows: about fifty a day for a year. */
export const YEAR_MAX_PAGES = 20

/** What yearRecap reads: the summary columns and what pairs a refund. */
export function yearColumns() {
  const cols = ['id', 'type', 'amount', 'category', 'wallet_id', 'transaction_date', 'recipient', 'description']
  if (hasColumn('transactions.voided')) cols.push('voided')
  return cols.join(', ')
}

function byDateThenId(a, b) {
  if (a.transaction_date !== b.transaction_date) return a.transaction_date < b.transaction_date ? -1 : 1
  const x = String(a.id)
  const y = String(b.id)
  return x < y ? -1 : x > y ? 1 : 0
}

/**
 * Wallets and the year's ledger, oldest first.
 * @param {object} client - a Supabase client
 * @param {{year: number, through: string, ownerId?: string|null}} options -
 *   `ownerId` for the service key, which sees every account's rows
 * @returns {Promise<{wallets: object[], rows: object[], truncated: boolean, coveredFrom: string|null}>}
 */
export async function loadYearInputs(client, { year, through, ownerId = null }) {
  const owned = (query) => (ownerId ? query.eq('user_id', ownerId) : query)
  const columns = yearColumns()
  const since = yearFrom(year)

  const walletsRead = owned(client.from('wallets').select('id, type, is_active'))

  const seen = new Map()
  let truncated = false
  for (let page = 0; page < YEAR_MAX_PAGES; page++) {
    const from = page * YEAR_PAGE_SIZE
    const to = from + YEAR_PAGE_SIZE - 1
    const { data, error } = await excludeVoided(owned(client.from('transactions').select(columns)))
      .gte('transaction_date', since)
      .lte('transaction_date', through)
      .order('transaction_date', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to)
    if (error) throw error
    const rows = data || []
    for (const row of rows) if (row && row.id != null && !seen.has(row.id)) seen.set(row.id, row)
    if (rows.length < YEAR_PAGE_SIZE) break
    if (page === YEAR_MAX_PAGES - 1) truncated = true
  }

  const { data: wallets, error: walletError } = await walletsRead
  if (walletError) throw walletError

  const rows = [...seen.values()].sort(byDateThenId)
  return { wallets: wallets || [], rows, truncated, coveredFrom: truncated && rows.length ? rows[0].transaction_date : null }
}

/**
 * The stored recap for a year (058), or null: before the migration, before
 * the first run, or when the read fails. The numbers never depend on it;
 * only the few sentences under them do.
 * @param {object} client
 * @param {number} year
 */
export async function loadYearRecapRow(client, year) {
  if (!hasColumn('year_recaps.year')) return null
  try {
    const { data, error } = await client.from('year_recaps').select('sentences, model, drafted_at, through').eq('year', year).maybeSingle()
    if (error) {
      console.warn('Could not load the year recap:', error.message || error)
      return null
    }
    return data || null
  } catch (err) {
    console.warn('Could not load the year recap:', err?.message || err)
    return null
  }
}
