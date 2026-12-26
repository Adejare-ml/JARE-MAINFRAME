/**
 * Getting your data out.
 *
 * Until this existed, the only copy of every transaction, goal and debt was
 * the one in the database, and the only way to see it outside the app was
 * the Supabase dashboard. Pure on purpose: rows in, text out. The browser
 * parts -- the Blob, the download click -- live in ExportData.jsx.
 */

import { isMissingTableError } from './schema.js'

/**
 * Every table you own, in the order they are worth reading. `integrations`
 * is left out on purpose: it holds a Google token, and a backup file that
 * leaks a credential is worse than an incomplete one. `raw_email` is dropped
 * from the CSV for the reason queries.js never selects it -- kilobytes of
 * bank email per row -- but kept in the JSON bundle, which exists to be a
 * complete copy.
 */
export const EXPORT_TABLES = [
  { name: 'transactions', order: 'transaction_date', csvOmit: ['raw_email'] },
  { name: 'wallets', order: 'created_at' },
  { name: 'goals', order: 'target_date' },
  { name: 'debts', order: 'created_at' },
  { name: 'projects', order: 'month' },
  { name: 'milestones', order: 'created_at' },
  { name: 'repairs', order: 'created_at' },
  { name: 'category_rules', order: 'priority' },
  // The owner's own categories (030) and the pinned owner with the names
  // the ingest function matches on (035/036): a restore without them files
  // every custom category as Uncategorized and loses the transfer logic.
  { name: 'categories', order: 'created_at' },
  { name: 'jare_owner', order: 'pinned_at' },
  { name: 'category_budgets', order: 'category' },
  { name: 'category_corrections', order: 'created_at' },
  { name: 'wallet_snapshots', order: 'snapshot_date' },
  { name: 'week_recaps', order: 'week_start' },
  // The Year in review's sentences and the figures they came from (058).
  { name: 'year_recaps', order: 'year' },
  { name: 'day_briefs', order: 'brief_date' },
  { name: 'knowledge_gaps', order: 'created_at' },
  { name: 'user_settings', order: 'key' },
  { name: 'sync_failures', order: 'last_failed_at' },
  { name: 'sync_runs', order: 'finished_at' },
  // Meals logged from a photo (042). The thumbnail is a few kilobytes of
  // base64 per row: kept in the JSON bundle, dropped from the CSV, for the
  // same reason as transactions.raw_email.
  { name: 'meals', order: 'eaten_on', csvOmit: ['thumbnail'] },
  // Accounts the audit found in the mail and what was decided about them
  // (043). A restore without them asks every question again.
  { name: 'discovered_accounts', order: 'first_seen_at' },
  // The Diet module (048), which replaces meals above (kept: 050 copies it,
  // and a restore should have both). The 042 thumbnails carried into
  // meal_logs are dropped from the CSV for the same reason as meals'.
  // Added for the Diet module, Phase 1 (docs/diet-module.md).
  { name: 'diet_settings', order: 'created_at' },
  { name: 'foods', order: 'name' },
  { name: 'recipes', order: 'name' },
  { name: 'recipe_ingredients', order: 'created_at' },
  { name: 'saved_meals', order: 'sort_order' },
  { name: 'meal_logs', order: 'eaten_at', csvOmit: ['thumbnail'] },
  { name: 'meal_items', order: 'created_at' },
  { name: 'weight_logs', order: 'logged_at' },
  { name: 'pantry_items', order: 'bought_at' },
  // What each confirmed pantry update changed (051), Diet module Phase 2.
  { name: 'pantry_events', order: 'created_at' },
  // Every model's answer for each photo meal (052), Diet module Phase 3.
  { name: 'meal_estimates', order: 'created_at' },
  // Topics asked on the Learn page, with the explanation and the videos
  // found (059). Cheap to keep, and a restore spares the model calls.
  { name: 'learning_topics', order: 'created_at' },
]

/**
 * Tables that exist and are left out on purpose, each with its reason. A
 * table that is in neither list is a mistake: tests/export.test.js reads
 * every `create table` in supabase/migrations and fails on the omission,
 * because buildBundle reports only tables whose read failed and an absent
 * name was silent for four migrations.
 */
export const EXPORT_EXCLUDED = {
  integrations: 'holds the Google token; a backup that leaks a credential is worse than an incomplete one',
  push_subscriptions: 'endpoint, p256dh and auth are the device\'s push credentials; a phone re-subscribes in one tap',
  jare_migrations: 'which migration files the database has (056): a fact about the schema, not the owner\'s data, and closed to the browser',
  mobile_telemetry_events: 'operational phone sync/latency diagnostics (061); auto-pruned after 30 days',
}

/** PostgREST answers at most this many rows per request, whatever you ask. */
export const PAGE_SIZE = 1000

/** So Excel opens the file as UTF-8 and shows ₦ rather than Ã¢â€šÂ¦. */
export const BOM = '﻿'

/**
 * The column set across every row, in first-seen order, minus `omit` --
 * rows from one table can differ in keys when a column is null on some and
 * absent on none, but jsonb rows and healed tables have taught this app not
 * to trust the first row alone.
 */
export function columnsFor(rows = [], omit = []) {
  const skip = new Set(omit)
  const seen = new Set()
  const columns = []
  for (const row of rows || []) {
    if (!row || typeof row !== 'object') continue
    for (const key of Object.keys(row)) {
      if (skip.has(key) || seen.has(key)) continue
      seen.add(key)
      columns.push(key)
    }
  }
  return columns
}

/**
 * One CSV cell. Strings starting with = + - @ get a leading apostrophe so a
 * spreadsheet shows them rather than running them as a formula (a
 * recipient named "=HYPERLINK(...)" is the classic); numbers are numbers,
 * so a negative amount is not touched.
 */
export function csvCell(value) {
  if (value == null) return ''
  let text
  if (typeof value === 'string') {
    text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  } else if (typeof value === 'object') {
    text = JSON.stringify(value)
  } else {
    text = String(value)
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * RFC 4180: comma-separated, CRLF line endings, quotes doubled inside
 * quoted fields, a header row first. BOM-prefixed (see BOM).
 *
 * @param {object[]} rows
 * @param {string[]} [columns] - defaults to columnsFor(rows)
 * @returns {string}
 */
export function toCsv(rows = [], columns = columnsFor(rows)) {
  const lines = [columns.map(csvCell).join(',')]
  for (const row of rows || []) {
    if (!row) continue
    lines.push(columns.map((c) => csvCell(row[c])).join(','))
  }
  return BOM + lines.join('\r\n') + '\r\n'
}

/**
 * Read a whole table a page at a time. PostgREST caps a response at 1000
 * rows silently -- an export that asked once would look complete and be
 * missing everything past the first thousand.
 *
 * The page function must order by a column with ties broken by `id`:
 * ranges over a sort with many equal keys (every transaction of one day,
 * every rule at priority 0) are not stable between requests, and rows
 * would be skipped or doubled across the page boundary.
 *
 * @param {(from: number, to: number) => Promise<{data: object[]|null, error: object|null}>} page - runs `.range(from, to)`
 * @returns {Promise<object[]>}
 */
export async function fetchAll(page) {
  const rows = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1)
    if (error) throw error
    const chunk = data || []
    rows.push(...chunk)
    if (chunk.length < PAGE_SIZE) return rows
  }
}

/**
 * Every table into one object. A table the database does not have yet (a
 * migration not run) is recorded under `skipped`, not fatal -- a backup that
 * refuses to run because one optional table is absent is no backup.
 *
 * @param {Array<{name: string}>} tables
 * @param {(table: {name: string}) => Promise<object[]>} fetchTable
 * @param {{exportedAt?: Date}} [options]
 */
export async function buildBundle(tables, fetchTable, { exportedAt = new Date() } = {}) {
  const bundle = { exported_at: exportedAt.toISOString(), app: 'jare-mainframe', tables: {}, skipped: [] }
  for (const table of tables) {
    try {
      bundle.tables[table.name] = await fetchTable(table)
    } catch (err) {
      bundle.skipped.push({
        table: table.name,
        reason: isMissingTableError(err) ? 'table does not exist yet (migration not run)' : err?.message || String(err),
      })
    }
  }
  return bundle
}

/** `jare-transactions-2026-09-22.csv`, `jare-mainframe-2026-09-22.json`. */
export function filenameFor(table, ext, date = new Date()) {
  const day = date.toISOString().slice(0, 10)
  return table ? `jare-${table}-${day}.${ext}` : `jare-mainframe-${day}.${ext}`
}
