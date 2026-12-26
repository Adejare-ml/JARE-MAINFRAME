/**
 * Which parts of the schema actually exist right now.
 *
 * This module exists because of a real outage. Commit 6ac350f added
 * `supabase/migrations/005_llm_categorization.sql` *and* added `explanation` to
 * TRANSACTION_LIST_COLUMNS in the same change. Cloudflare deploys the frontend
 * the moment a commit lands on main; the SQL is run by hand afterwards. So the
 * app went live asking for a column that did not exist yet, PostgREST answered
 * 42703, and because that column list is shared, Daily HQ, Budget and the Ledger
 * all died together — for days, with the only clue being a raw Postgres error
 * printed under "Couldn't load your data".
 *
 * The deploy/migration split is not going away: nothing in a Pages build has, or
 * should have, the credentials to alter the database. What has to change is the
 * consequence. A column the database has not caught up to should cost you that
 * column and a banner telling you which file to run — not the whole ledger.
 *
 * Columns only show migrations that add columns. A file that changes nothing
 * but a function (046, 047) was invisible here, which is how two of them went
 * unapplied for weeks. Since 056 the database keeps a ledger of the files it
 * has (jare_migrations, written by scripts/migrate.mjs), and probeSchema also
 * compares jare_schema_version() with the files this build was made from
 * (src/lib/migrationFiles.js), so the banner says "Database behind:
 * 057_net_position" whatever the file changes. Before 056, or before the
 * owner baselines it, the column check is the whole answer, as it was.
 */

import { MIGRATION_FILES } from './migrationFiles.js'

/**
 * Every column that arrives with a migration rather than the base schema,
 * mapped to the file that creates it.
 *
 * Add a column to a shared select list and you must add it here too. The cost
 * of forgetting is exactly the outage above; the cost of adding it is one line.
 */
export const GATED_COLUMNS = {
  'transactions.explanation': '005_llm_categorization.sql',
  'transactions.voided': '006_transaction_void.sql',
  'goals.slot': '003_goal_slots.sql',

  // The cadence columns all arrive together in 009, so one missing means all
  // missing. They are listed individually anyway: `hasColumn` answers per
  // column, and a select list that drops `generated` while still asking for
  // `metric` is the same 42703 by another name.
  'goals.parent_id': '009_goal_cadence.sql',
  'goals.generated': '009_goal_cadence.sql',
  'goals.target_amount': '009_goal_cadence.sql',
  'goals.metric': '009_goal_cadence.sql',
  'goals.metric_category': '009_goal_cadence.sql',
  'goals.metric_wallet_id': '009_goal_cadence.sql',

  // Where the repo verifier writes what it found. These are the one place the
  // app stores an answer it cannot recompute -- the browser has no GitHub
  // credentials -- so a goal that reads them without 010 shows an empty bar and
  // no explanation, which is the worst of both.
  'goals.verified_at': '010_repo_goals.sql',
  'goals.evidence': '010_repo_goals.sql',
  'goals.blocked_reason': '010_repo_goals.sql',

  // The planner's columns. `plan_status` is the load-bearing one: without it
  // there is no way to filter drafts out, and a proposal a model wrote while
  // you slept would appear on Daily HQ as a task you had agreed to.
  'goals.plan_status': '011_month_planner.sql',
  'goals.focus': '011_month_planner.sql',
  'goals.plan_evidence': '011_month_planner.sql',
  'goals.planned_at': '011_month_planner.sql',

  // A goal card's optional emoji. Cosmetic, but still a column the app must
  // not ask for before the migration has run -- the same 42703 as any other.
  'goals.icon': '019_goal_icon.sql',

  // A whole new table -- the user-editable half of categorization. Two keys
  // rather than one: 'trigger_field' is what the Settings screen selects on,
  // 'priority' is what the sync scripts order by, and either alone reaching a
  // database behind 020 is the same 42703/42P01 the rest of this file guards.
  'category_rules.trigger_field': '020_category_rules.sql',
  'category_rules.priority': '020_category_rules.sql',

  // What Debts.jsx needs to show a payoff date instead of just a balance.
  'debts.monthly_payment': '021_debt_monthly_payment.sql',

  // The payee the bank prints, so the ingest function can link repayments
  // to the debt itself. Behind 039 the Debts form simply omits the field.
  'debts.match_payee': '039_manual_match_debt_link.sql',

  // SafeLock-style goals: money not meant to come out early.
  'goals.locked': '022_lock_goals.sql',

  // The net-worth history behind the Budget sparkline. A database behind
  // 018 costs the sparkline only, but the banner should still name the file.
  'wallet_snapshots.total_balance': '018_wallet_snapshots.sql',
  // Net position beside net worth in the daily snapshot (057). Budget works
  // net position out live from the debts table (src/lib/position.js), so a
  // database behind 057 costs only the stored history of it; nothing
  // selects these columns unless hasColumn says they exist.
  'wallet_snapshots.net_position': '057_net_position.sql',
  'wallet_snapshots.i_owe': '057_net_position.sql',
  'wallet_snapshots.owed_to_me': '057_net_position.sql',
  'wallet_snapshots.in_cycles': '057_net_position.sql',

  // A whole table rather than a column, which is why probeSchema had to learn
  // about 42P01 above. One key is enough to make the banner name the file;
  // `free_minutes` is listed too because it is the figure the page actually
  // renders, so a partially-applied 012 is caught rather than assumed away.
  'day_briefs.brief_date': '012_day_brief.sql',
  'day_briefs.free_minutes': '012_day_brief.sql',

  // The weekly recap's storage. Same reasoning as day_briefs above: the
  // browser cannot re-derive `sentences` (a model wrote them, offline, and
  // they already passed src/lib/recapReview.js), so a database behind 023
  // must cost the recap card, not the whole week view.
  'week_recaps.week_start': '023_week_recaps.sql',
  'week_recaps.sentences': '023_week_recaps.sql',

  // Per-category budget targets. A database behind 024 must cost only the
  // envelope bars and the averages beside them, not the category breakdown
  // Budget.jsx already renders without either.
  'category_budgets.category': '024_category_budgets.sql',
  'category_budgets.target_amount': '024_category_budgets.sql',

  // Where each scheduled script leaves a note about its run, read by
  // Settings → System. A database behind 025 costs that section a notice
  // and nothing else.
  'sync_runs.job': '025_sync_runs.sql',

  // The Projects module. Both tables existed by hand before 026 with no
  // owner column and a policy that admits nobody, so `user_id` is the one
  // column guaranteed absent until the migration runs -- and a database
  // behind it shows the page a "run 026" notice rather than a locked table.
  'projects.user_id': '026_projects.sql',
  'milestones.user_id': '026_projects.sql',

  // The Repairs module, same story as 026: a hand-made table with no owner
  // column until the migration runs.
  'repairs.user_id': '027_repairs.sql',

  // The link from a repayment row to its debt. Selected by the ledger list
  // (so it is in GATED_LIST_COLUMNS too) and the reason Debts.jsx shows a
  // "Log payment" button at all; a database behind 029 keeps the typed
  // amount_paid as the whole answer.
  'transactions.debt_id': '029_debt_link.sql',

  // The user's own category names. A whole table, so a database behind 030
  // costs the Settings section a notice and leaves every picker on the
  // built-in list -- which is exactly what it showed before.
  'categories.name': '030_categories.sql',

  // One row per device that wants the morning reminder. A database behind
  // 031 costs Settings -> Reminders a notice; nothing else reads it.
  'push_subscriptions.endpoint': '031_push_subscriptions.sql',

  // Accounts the daily audit saw in the mail and the app has no wallet for.
  // A database behind 043 costs the Needs Attention line and the Settings
  // section a notice naming the file.
  'discovered_accounts.status': '043_discovered_accounts.sql',
  // "Ask again next week" as columns rather than a date computed from
  // first_seen_at (055): the reminder stamps asked_at, the owner sets a
  // snooze from the card. Behind 055 both are simply not selected.
  'discovered_accounts.asked_at': '055_discovery_followups.sql',
  'discovered_accounts.snooze_until': '055_discovery_followups.sql',
  // Meals logged from a photo. A whole table; a database behind 042 costs
  // the Meals page and the Daily HQ food card a notice naming the file.
  'meals.items': '042_meals.sql',
  // The Diet module (048), which replaces Meals: nine tables at once, so a
  // database behind 055 is missing them all. One key per table anyway,
  // because probeSchema asks table by table and each screen gates on the
  // table it reads. A database behind 048 costs the Diet page and the
  // Daily HQ diet card a notice naming the file. Added for the Diet
  // module, Phase 1 (docs/diet-module.md).
  'diet_settings.meal_split': '048_diet.sql',
  'foods.aliases': '048_diet.sql',
  'recipes.portions': '048_diet.sql',
  'recipe_ingredients.grams': '048_diet.sql',
  'saved_meals.items': '048_diet.sql',
  'meal_logs.eaten_on': '048_diet.sql',
  'meal_items.estimates': '048_diet.sql',
  'weight_logs.weight_kg': '048_diet.sql',
  'pantry_items.finished': '048_diet.sql',
  // The pantry ledger behind text and voice updates (Diet module, Phase 2).
  // A database behind 051 costs the confirm step of a pantry update a
  // notice naming the file; meals logged from text still work.
  'pantry_events.outcome': '051_diet_pantry.sql',
  // Photo logging (Diet module, Phase 3): the per-model answers and the
  // private photo bucket. A database behind 052 costs the photo button a
  // notice naming the file; every other way of logging still works.
  'meal_estimates.answer': '052_diet_photos.sql',
  // The coach's answer for a meal (Diet module, Phase 4). A database behind
  // 053 costs the coach's verdict and "What should I eat next?" a notice;
  // the verdict computed in code is still shown.
  'meal_logs.coach': '053_diet_coach.sql',
  // The Year in review's stored sentences (058). The panel works its
  // figures out from the ledger, so a database behind 058 costs only the
  // few sentences under them.
  'year_recaps.year': '058_year_recaps.sql',
  'year_recaps.sentences': '058_year_recaps.sql',
  // The Learn page's recent topics and 30-day cache (059). A database
  // behind it costs the recent list only: the learn function still answers,
  // it just cannot remember. Read by src/pages/Learn.jsx.
  'learning_topics.topic_key': '059_learning.sql',
  // Mobile client operational telemetry events (061) and unified FCM/APNs
  // push tokens on push_subscriptions (062).
  'mobile_telemetry_events.client_event_id': '061_mobile_telemetry.sql',
  'push_subscriptions.channel': '062_unified_push.sql',
}

/**
 * True when an error means "that column is not there".
 *
 * 42703 is Postgres' undefined_column, which is what a select gets. PGRST204 is
 * PostgREST's "column not found in the schema cache", which is what a write
 * gets. The message pattern is a backstop for older PostgREST builds that
 * returned no code, and is deliberately anchored on the word `column` --
 * a bare /does not exist/ also matches missing *functions*, and conflating the
 * two sends the app down a fallback path built for a different problem.
 *
 * @param {{code?: string, message?: string}} error
 * @returns {boolean}
 */
export function isMissingColumnError(error) {
  if (!error) return false
  if (error.code === '42703' || error.code === 'PGRST204') return true
  return /column .* does not exist|could not find the .* column/i.test(error.message || '')
}

/**
 * True when the whole table is absent, not just a column of it.
 *
 * A different error entirely -- 42P01 from Postgres, PGRST205 from PostgREST's
 * schema cache -- and until 012 the probe treated it as "failed for another
 * reason" and moved on. That was survivable while every gated column lived on a
 * table that already existed. It stops being survivable the moment a migration
 * introduces a table, because the probe would record nothing missing,
 * `hasColumn` would answer true, and the banner that is supposed to name the
 * file you have to run would stay silent about it.
 *
 * @param {{code?: string, message?: string}} error
 */
export function isMissingTableError(error) {
  if (!error) return false
  if (error.code === '42P01' || error.code === 'PGRST205') return true
  return /relation .* does not exist|could not find the table/i.test(error.message || '')
}

// Module-level rather than React state, and set once per session.
//
// The alternative was threading capabilities through every call site as a prop,
// which for a value that is global, immutable after startup and read inside
// plain (non-component) query builders would be ceremony for its own sake.
// `resetSchemaCapabilities` exists so tests are not order-dependent.
let missing = new Set()
let probed = false
// What the migration ledger says is missing (056), or null when the ledger
// cannot answer: not applied yet, not baselined yet, or the call failed.
let ledgerBehind = null

/** Record the probe result. Called once, by probeSchema. */
export function setSchemaCapabilities(missingKeys) {
  missing = new Set(missingKeys)
  probed = true
}

/** Forget everything, so a test starts from a known state. */
export function resetSchemaCapabilities() {
  missing = new Set()
  probed = false
  ledgerBehind = null
}

/** Record what the ledger says is missing (null: the ledger cannot say). */
export function setLedgerBehind(files) {
  ledgerBehind = Array.isArray(files) ? [...files] : null
}

/** True when the pending list comes from the migration ledger, not just columns. */
export function ledgerInUse() {
  return ledgerBehind !== null
}

/**
 * True when `<table>.<column>` can be selected.
 *
 * Optimistic before the probe finishes: a column absent from GATED_COLUMNS is
 * base schema and always present, and the app never queries before the probe
 * resolves (see probeSchema's placement in App).
 *
 * @param {string} key - e.g. 'transactions.explanation'
 */
export function hasColumn(key) {
  return !missing.has(key)
}

/**
 * The migration files that still need running, deduplicated, in order:
 * every file the ledger does not record (when it can answer), plus any
 * file whose gated column is missing, whatever the ledger says.
 */
export function pendingMigrations() {
  const fromColumns = [...missing].map((key) => GATED_COLUMNS[key]).filter(Boolean)
  return [...new Set([...fromColumns, ...(ledgerBehind || [])])].sort()
}

// ───────────────────────────────────────────────────────────────
// The migration ledger (056): what the database says it has
// ───────────────────────────────────────────────────────────────

/** The migration that creates the ledger; it records itself. */
export const LEDGER_FILE = '056_migration_ledger.sql'

/**
 * The files the app was built with that the ledger does not record.
 *
 * null, meaning "the ledger cannot say", when the answer is not a list, or
 * when the ledger records nothing but itself: 056 pasted in the SQL editor
 * before the owner has baselined (scripts/migrate.mjs --baseline) would
 * otherwise report every file from 001 as missing.
 *
 * @param {unknown} applied - jare_schema_version()'s answer
 * @param {string[]} [built] - the files the app was built with
 * @returns {string[]|null}
 */
export function behindFromLedger(applied, built = MIGRATION_FILES) {
  if (!Array.isArray(applied)) return null
  if (applied.filter((f) => f !== LEDGER_FILE).length === 0) return null
  const have = new Set(applied)
  return built.filter((f) => !have.has(f)).sort()
}

/** True when an RPC error means the function is not there (yet). */
function isMissingFunction(error) {
  if (!error) return false
  if (error.code === 'PGRST202' || error.code === '42883') return true
  return /could not find the function|function .* does not exist/i.test(error.message || '')
}

/**
 * Ask the ledger which files are applied. Never throws: before 056 the
 * function does not exist and the answer is null, silently, and the column
 * check below stays the whole answer.
 *
 * @param {object} client - the supabase client
 * @returns {Promise<string[]|null>} files behind, or null
 */
export async function probeLedger(client) {
  if (typeof client?.rpc !== 'function') return null
  try {
    const { data, error } = await client.rpc('jare_schema_version')
    if (error) {
      if (!isMissingFunction(error)) console.warn('Migration ledger unavailable:', error.message)
      return null
    }
    return behindFromLedger(data)
  } catch (err) {
    console.warn('Migration ledger unavailable:', err?.message || err)
    return null
  }
}

/** '057_net_position.sql' -> '057_net_position', the name a person reads. */
export function migrationName(file) {
  return String(file || '').replace(/\.sql$/, '')
}

/**
 * The plain words: "Database behind: 057_net_position", or null when the
 * database is up to date. Long lists are cut after three names.
 *
 * @param {string[]} pending - filenames
 */
export function behindText(pending) {
  if (!Array.isArray(pending) || pending.length === 0) return null
  const names = pending.map(migrationName)
  const shown = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
  return `Database behind: ${shown}`
}

/** True once probeSchema has run. Lets the banner stay hidden until we know. */
export function schemaProbed() {
  return probed
}

/**
 * Ask the database which gated columns it actually has.
 *
 * One request per table in the happy path: select every gated column for that
 * table at once, and if it comes back clean they are all present. Only when
 * that fails do we pay for a request per column to find out which ones are
 * missing -- PostgREST names just the first offending column, so a combined
 * probe cannot tell us the whole answer on its own.
 *
 * `.limit(1)` rather than a count: we want PostgREST to validate the column
 * list, which it does whether or not any rows come back, and one row of two
 * columns is as cheap as a request gets.
 *
 * Never throws. A probe that fails for an unrelated reason -- offline, auth,
 * a 500 -- must not decide that columns are missing and silently narrow every
 * query for the rest of the session. In that case we assume present and let the
 * real queries report the real problem.
 *
 * Takes the client rather than importing it, so this whole module stays free of
 * import-time side effects. That is not fastidiousness: `createClient` throws
 * without its env vars, and a module that cannot be imported without a
 * configured backend cannot be unit-tested -- which is precisely how a column
 * list nobody could test in isolation reached production.
 *
 * Alongside the columns it asks the migration ledger (probeLedger), whose
 * answer pendingMigrations adds to theirs.
 *
 * @param {object} client - the supabase client
 * @returns {Promise<string[]>} the missing keys, also stored for hasColumn
 */
export async function probeSchema(client) {
  const byTable = new Map()
  for (const key of Object.keys(GATED_COLUMNS)) {
    const [table, column] = key.split('.')
    if (!byTable.has(table)) byTable.set(table, [])
    byTable.get(table).push(column)
  }

  const absent = []

  // The ledger's answer, alongside the column probe rather than after it.
  const ledger = probeLedger(client)

  await Promise.all(
    [...byTable.entries()].map(async ([table, columns]) => {
      const { error } = await client.from(table).select(columns.join(', ')).limit(1)
      if (!error) return

      // No table means no columns, and there is nothing to narrow down -- every
      // gated column on it is absent by definition. One probe answers it, and
      // skipping the per-column follow-up avoids firing a request per column
      // that can only produce the same error.
      if (isMissingTableError(error)) {
        for (const column of columns) absent.push(`${table}.${column}`)
        return
      }

      if (!isMissingColumnError(error)) {
        console.warn(`Schema probe on ${table} failed for another reason:`, error.message)
        return
      }

      // At least one is missing; find out precisely which.
      await Promise.all(
        columns.map(async (column) => {
          const { error: one } = await client.from(table).select(column).limit(1)
          if (one && isMissingColumnError(one)) absent.push(`${table}.${column}`)
        }),
      )
    }),
  )

  setSchemaCapabilities(absent)
  setLedgerBehind(await ledger)
  if (ledgerBehind && ledgerBehind.length > 0) console.warn(`${behindText(ledgerBehind)} (migration ledger).`)
  if (absent.length > 0) {
    console.warn(
      `Database is behind the app. Missing: ${absent.join(', ')}. ` +
        `Run: ${pendingMigrations().join(', ')}`,
    )
  }
  return absent
}
