/**
 * The forecast's reads and its one write, against a Supabase client.
 *
 * Kept apart from forecast.js so the maths stays pure and loads under plain
 * Node; this module takes the client as an argument and is tested with a fake.
 *
 * Transactions are the one required read: without them there is no forecast,
 * so a failure throws. Everything else is soft: a failed read logs a warning
 * and yields its empty value, and the forecast is built without it. Columns
 * that arrive with later migrations are asked for only when `hasColumn` says
 * they exist (src/lib/schema.js).
 */
import { hasColumn } from './schema.js'
import { excludeVoided, excludeDrafts, startOfMonth, startOfWeek } from './queries.js'
import { addDays } from './dayMath.js'
import { LOOKBACK_DAYS, SNAPSHOT_LOOKBACK_DAYS, EXPECTED_INCOME_KEY, parseExpectedIncome, serializeExpectedIncome } from './forecast.js'

export const FORECAST_PAGE_SIZE = 1000
export const FORECAST_MAX_PAGES = 8

/** The transaction columns the forecast reads, gated columns only when present. */
export function forecastColumns() {
  const cols = ['id', 'type', 'amount', 'category', 'wallet_id', 'transaction_date', 'created_at', 'recipient', 'description', 'confidence', 'reviewed']
  if (hasColumn('transactions.voided')) cols.push('voided')
  if (hasColumn('transactions.debt_id')) cols.push('debt_id')
  return cols.join(', ')
}

/** Ascending by date, then id. */
function byDateThenId(a, b) {
  if (a.transaction_date !== b.transaction_date) return a.transaction_date < b.transaction_date ? -1 : 1
  const x = String(a.id)
  const y = String(b.id)
  return x < y ? -1 : x > y ? 1 : 0
}

/**
 * The ledger since LOOKBACK_DAYS ago, newest first in pages of 1000, at most
 * 8 pages: a cut-off read loses the oldest rows, never the most recent.
 * (`fetchAll` in export.js has no page cap, so this pages by itself.)
 */
async function readTransactions(client, today) {
  const columns = forecastColumns()
  const since = addDays(today, -LOOKBACK_DAYS)
  const seen = new Map()
  let truncated = false
  for (let page = 0; page < FORECAST_MAX_PAGES; page++) {
    const from = page * FORECAST_PAGE_SIZE
    const to = from + FORECAST_PAGE_SIZE - 1
    const { data, error } = await excludeVoided(client.from('transactions').select(columns).gte('transaction_date', since))
      .order('transaction_date', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to)
    if (error) throw error
    const rows = data || []
    for (const row of rows) if (row && row.id != null && !seen.has(row.id)) seen.set(row.id, row)
    if (rows.length < FORECAST_PAGE_SIZE) break
    if (page === FORECAST_MAX_PAGES - 1) truncated = true
  }
  const transactions = [...seen.values()].sort(byDateThenId)
  const coveredFrom = truncated && transactions.length ? transactions[0].transaction_date : null
  return { transactions, truncated, coveredFrom }
}

/** A read that may fail without taking the forecast down. */
async function soft(what, run, empty) {
  try {
    const { data, error } = await run()
    if (error) {
      console.warn(`Forecast: could not read ${what}`, error.message || error)
      return empty
    }
    return data ?? empty
  } catch (err) {
    console.warn(`Forecast: could not read ${what}`, err?.message || err)
    return empty
  }
}

/**
 * Everything buildForecast and backtestForecast need beyond the wallets.
 * @param {object} client - a Supabase client
 * @param {{today: string}} options - local YYYY-MM-DD
 * @returns {Promise<{transactions, linkedRows, snapshots, debts, goals, expectedIncome, truncated: boolean, coveredFrom: string|null}>}
 */
export async function loadForecastInputs(client, { today }) {
  const noon = new Date(`${today}T12:00:00`)
  const month = startOfMonth(noon)
  const week = startOfWeek(noon)
  const goalsFrom = week < month ? week : month

  const [ledger, snapshots, debts, linkedRows, goals, setting] = await Promise.all([
    readTransactions(client, today),
    hasColumn('wallet_snapshots.total_balance')
      ? soft(
          'wallet snapshots',
          () =>
            client
              .from('wallet_snapshots')
              .select('snapshot_date, total_balance, by_wallet, created_at')
              .gte('snapshot_date', addDays(today, -SNAPSHOT_LOOKBACK_DAYS))
              .order('snapshot_date'),
          [],
        )
      : [],
    soft('debts', () => client.from('debts').select('*').eq('settled', false), []),
    hasColumn('transactions.debt_id')
      ? soft(
          'debt-linked rows',
          () =>
            client
              .from('transactions')
              .select(hasColumn('transactions.voided') ? 'id, debt_id, type, amount, voided' : 'id, debt_id, type, amount')
              .not('debt_id', 'is', null),
          [],
        )
      : [],
    hasColumn('goals.metric')
      ? soft(
          'goals',
          () =>
            excludeDrafts(
              client
                .from('goals')
                .select('*')
                .eq('metric', 'save_at_least')
                .in('period', ['daily', 'weekly', 'monthly'])
                .gte('target_date', goalsFrom),
            ),
          [],
        )
      : [],
    soft('expected income', () => client.from('user_settings').select('key, value').eq('key', EXPECTED_INCOME_KEY).maybeSingle(), null),
  ])

  return {
    transactions: ledger.transactions,
    linkedRows,
    snapshots,
    debts,
    goals,
    expectedIncome: parseExpectedIncome(setting?.value ?? null),
    truncated: ledger.truncated,
    coveredFrom: ledger.coveredFrom,
  }
}

/**
 * Store the pinned income, or remove it with null. The select-then-update-or-
 * insert of Settings.jsx's saveSetting. Throws on any error.
 * @param {object} client
 * @param {{date: string, amount: number, repeat: 'none'|'monthly'}|null} pin
 */
export async function saveExpectedIncome(client, pin) {
  if (pin == null) {
    const { error } = await client.from('user_settings').delete().eq('key', EXPECTED_INCOME_KEY)
    if (error) throw error
    return
  }
  const now = new Date().toISOString()
  const value = serializeExpectedIncome(pin)
  const { data: existing, error: readError } = await client.from('user_settings').select('id').eq('key', EXPECTED_INCOME_KEY).maybeSingle()
  if (readError) throw readError
  const { error } = existing
    ? await client.from('user_settings').update({ value, updated_at: now }).eq('id', existing.id)
    : await client.from('user_settings').insert({ key: EXPECTED_INCOME_KEY, value, updated_at: now })
  if (error) throw error
}
