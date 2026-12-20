/**
 * Apply supabase/migrations to the live database, and prove what is there.
 *
 *   node scripts/migrate.mjs --status
 *   node scripts/migrate.mjs --baseline all-through-055 [--dry-run]
 *   node scripts/migrate.mjs --apply [--dry-run] [--force 046_x.sql,...]
 *   node scripts/migrate.mjs --dry-run            (same as --apply --dry-run)
 *   node scripts/migrate.mjs --apply --fresh      (a brand-new project only)
 *
 * The ledger is jare_migrations (migration 056): one row per repository
 * file, with the sha256 of its text. --status compares the folder with it
 * and reports pending files, rows the repository does not have, and files
 * changed since they were applied. --baseline marks files applied without
 * running them; it needs an explicit list, and installs the ledger (runs
 * 056) first when it is missing. --apply runs pending files in filename
 * order, each in its own transaction with its ledger row, and stops at the
 * first failure. It refuses an empty ledger, and never runs a file at or
 * below the highest baselined one unless that file is named with --force:
 * 002 and 009 break on a re-run (README). The rules are pure, in
 * scripts/lib/migrations.mjs (tests/migrations.test.js); the database paths
 * are exercised against a scratch Postgres by scripts/db-test.mjs.
 *
 * Connection: DATABASE_URL, a Postgres URI with the database owner's
 * password. From GitHub Actions use the session pooler URI (Supabase ->
 * Connect -> Session pooler): runners have no IPv6 route to the direct
 * db.<ref>.supabase.co host. Prints filenames, counts and Postgres error
 * messages only: never the URL, the password or a row of data.
 *
 * Exit status: 0 when done (or nothing to do), 1 on a refusal, a failed
 * file, or a pending file held back below the baseline on a real apply.
 */

import { readdirSync, readFileSync, appendFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import pg from 'pg'
import {
  LEDGER_FILE,
  BASELINE_BY,
  checksum,
  isMigrationFile,
  sortFiles,
  parseBaselineSpec,
  computeStatus,
  planApply,
  planBaseline,
  formatStatus,
  listFiles,
} from './lib/migrations.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations')
const RUN_BY = 'migrate.mjs'

// ───────────────────────────────────────────────────────────────
// Reading
// ───────────────────────────────────────────────────────────────

/** Every migration file in the folder, with its text and checksum. */
export function readRepoFiles(dir = MIGRATIONS_DIR) {
  return sortFiles(readdirSync(dir).filter(isMigrationFile)).map((name) => {
    const text = readFileSync(join(dir, name), 'utf8')
    return { name, text, checksum: checksum(text) }
  })
}

/** jare_migrations rows, or null when the table does not exist yet. */
export async function readLedger(client) {
  const { rows } = await client.query("select to_regclass('public.jare_migrations') is not null as present")
  if (!rows[0].present) return null
  const res = await client.query('select filename, checksum, applied_by from jare_migrations order by filename')
  return res.rows
}

// ───────────────────────────────────────────────────────────────
// Writing
// ───────────────────────────────────────────────────────────────

/**
 * Run one file and record it, in one transaction. A failure rolls back the
 * file and its ledger row together and is rethrown with the file's name.
 */
async function runFile(client, file, by = RUN_BY) {
  await client.query('begin')
  try {
    await client.query(file.text)
    await client.query(
      `insert into jare_migrations (filename, checksum, applied_by) values ($1, $2, $3)
       on conflict (filename) do update set checksum = excluded.checksum, applied_by = excluded.applied_by, applied_at = now()`,
      [file.name, file.checksum, by],
    )
    await client.query('commit')
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw describeError(err, file.name)
  }
}

/** Only the parts of a Postgres error that say what went wrong, not the data it was about. */
function describeError(err, filename) {
  const parts = [`${filename}: ${err?.message || err}`]
  if (err?.code) parts.push(`  code: ${err.code}`)
  if (err?.where) parts.push(`  where: ${String(err.where).split('\n')[0]}`)
  if (err?.hint) parts.push(`  hint: ${err.hint}`)
  const out = new Error(parts.join('\n'))
  out.filename = filename
  return out
}

/** Install the ledger by running its own migration, when it is missing. */
async function ensureLedger(client, files, { dryRun, log }) {
  const ledger = await readLedger(client)
  if (ledger) return ledger
  const file = files.find((f) => f.name === LEDGER_FILE)
  if (!file) throw new Error(`the ledger is not installed and ${LEDGER_FILE} is not in the folder`)
  if (dryRun) {
    log(`would install the ledger first by running ${LEDGER_FILE}`)
    return [{ filename: LEDGER_FILE, checksum: file.checksum, applied_by: RUN_BY }]
  }
  log(`installing the ledger: ${LEDGER_FILE}`)
  await runFile(client, file)
  return readLedger(client)
}

/**
 * A row recorded without a checksum (056 pasted in the SQL editor seeds
 * its own row that way) takes the repository file's, so later edits show
 * as drift. Done on a real baseline or apply, never on a dry run.
 */
async function adoptChecksums(client, files, log) {
  const adopted = []
  for (const file of files) {
    const res = await client.query('update jare_migrations set checksum = $2 where filename = $1 and checksum is null', [file.name, file.checksum])
    if (res.rowCount) adopted.push(file.name)
  }
  if (adopted.length) log(`checksum recorded for ${listFiles(adopted)} (applied by hand)`)
}

/** Leave a sync_runs row for Settings -> System. Best effort, like every job's. */
async function recordRun(client, ok, summary) {
  try {
    const { rows } = await client.query("select to_regprocedure('record_sync_run(text, boolean, text, timestamptz)') is not null as present")
    if (!rows[0].present) return
    await client.query('select record_sync_run($1, $2, $3)', ['migrate', ok, summary])
  } catch {
    // A run must never fail because the note about it could not be written.
  }
}

// ───────────────────────────────────────────────────────────────
// Commands
// ───────────────────────────────────────────────────────────────

/** @returns {Promise<{status: ReturnType<typeof computeStatus>, lines: string[]}>} */
export async function status(client, { dir = MIGRATIONS_DIR, log = console.log } = {}) {
  const files = readRepoFiles(dir)
  const s = computeStatus({ files, ledger: await readLedger(client) })
  const lines = formatStatus(s)
  for (const line of lines) log(line)
  return { status: s, lines }
}

/**
 * Mark files applied without running them.
 *
 * @returns {Promise<{marked: string[], already: string[]}>}
 */
export async function baseline(client, spec, { dir = MIGRATIONS_DIR, dryRun = false, log = console.log } = {}) {
  const files = readRepoFiles(dir)
  const named = parseBaselineSpec(spec, files.map((f) => f.name))
  const ledger = await ensureLedger(client, files, { dryRun, log })
  if (!dryRun) await adoptChecksums(client, files, log)
  const plan = planBaseline(computeStatus({ files, ledger }), named)
  if (plan.already.length) log(`already recorded: ${listFiles(plan.already)}`)
  if (plan.mark.length === 0) {
    log('baseline: nothing to mark')
    return { marked: [], already: plan.already }
  }
  if (dryRun) {
    log(`would mark ${plan.mark.length} file(s) applied without running them: ${listFiles(plan.mark)}`)
    return { marked: [], already: plan.already }
  }
  const byName = new Map(files.map((f) => [f.name, f]))
  await client.query('begin')
  try {
    for (const name of plan.mark) {
      await client.query(
        'insert into jare_migrations (filename, checksum, applied_by) values ($1, $2, $3) on conflict (filename) do nothing',
        [name, byName.get(name).checksum, BASELINE_BY],
      )
    }
    await client.query('commit')
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  }
  log(`baseline: marked ${plan.mark.length} file(s) applied without running them: ${listFiles(plan.mark)}`)
  return { marked: plan.mark, already: plan.already }
}

/**
 * Run pending files in order, each in its own transaction; stop at the
 * first failure.
 *
 * @returns {Promise<{ok: boolean, applied: string[], failed: string|null, held: string[], refused: string|null, planned: string[]}>}
 */
export async function apply(client, { dir = MIGRATIONS_DIR, dryRun = false, force = [], fresh = false, log = console.log, record = true } = {}) {
  const files = readRepoFiles(dir)
  const byName = new Map(files.map((f) => [f.name, f]))
  for (const name of force) {
    if (!byName.has(name)) throw new Error(`--force names ${name}, which is not a migration file in the repository`)
  }

  let ledger = await readLedger(client)
  if (fresh && !ledger) ledger = await ensureLedger(client, files, { dryRun, log })
  if (ledger && !dryRun) {
    await adoptChecksums(client, files, log)
    ledger = await readLedger(client)
  }
  const s = computeStatus({ files, ledger })
  const plan = planApply(s, { force, fresh })
  const result = { ok: false, applied: [], failed: null, held: plan.held, refused: plan.refused, planned: plan.run }

  if (plan.refused) {
    log(`refused: ${plan.refused}`)
    return result
  }
  if (s.drift.length) log(`changed since applied (not re-run): ${listFiles(s.drift)}`)
  if (plan.held.length) {
    log(`held: ${listFiles(plan.held)} ${plan.held.length === 1 ? 'is' : 'are'} at or below the baseline (${String(s.baselinedThrough).padStart(3, '0')}) and never run without --force <file>.`)
  }
  if (plan.run.length === 0) {
    log('nothing to apply')
    result.ok = plan.held.length === 0 || dryRun
    return result
  }
  if (dryRun) {
    log(`would apply ${plan.run.length} file(s), in this order: ${plan.run.join(', ')}`)
    result.ok = true
    return result
  }

  for (const name of plan.run) {
    const started = Date.now()
    try {
      await runFile(client, byName.get(name))
    } catch (err) {
      result.failed = name
      log(`FAILED ${err.message}`)
      log(`stopped: ${name} rolled back; ${result.applied.length} file(s) before it stay applied${plan.run.length > result.applied.length + 1 ? `, ${plan.run.length - result.applied.length - 1} not attempted` : ''}`)
      if (record) await recordRun(client, false, `${name} failed: ${String(err.message).split('\n')[0].slice(0, 300)}`)
      return result
    }
    result.applied.push(name)
    log(`applied ${name} (${Date.now() - started} ms)`)
  }
  result.ok = plan.held.length === 0
  if (record) {
    const held = plan.held.length ? `; held below the baseline: ${listFiles(plan.held, 4)}` : ''
    await recordRun(client, result.ok, `${result.applied.length} applied: ${listFiles(result.applied, 4)}${held}`)
  }
  return result
}

// ───────────────────────────────────────────────────────────────
// CLI
// ───────────────────────────────────────────────────────────────

/**
 * pg options from a DATABASE_URL. TLS for anything but a local server;
 * Supabase's certificate is not in Node's default store, so it is not
 * verified (PGSSLMODE=disable turns TLS off entirely). sslmode in the URL
 * is dropped because pg would let it override these options.
 */
export function connectionOptions(url, env = process.env) {
  const u = new URL(url)
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) u.searchParams.delete(key)
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)
  const ssl = env.PGSSLMODE === 'disable' || local ? false : { rejectUnauthorized: false }
  return { connectionString: u.toString(), ssl, application_name: 'jare-migrate' }
}

/** Anything that could carry the URL or password, blanked. */
function redact(text, url) {
  let out = String(text)
  try {
    const u = new URL(url)
    if (u.password) out = out.split(decodeURIComponent(u.password)).join('***').split(u.password).join('***')
    out = out.split(url).join('<DATABASE_URL>')
  } catch {
    // not a URL; nothing to blank
  }
  return out
}

const USAGE = `usage: node scripts/migrate.mjs [--status | --baseline <all-through-NNN|list> | --apply] [--dry-run] [--force <files>] [--fresh]`

export async function main(argv = process.argv.slice(2), env = process.env) {
  let values
  try {
    ;({ values } = parseArgs({
    args: argv,
    options: {
      status: { type: 'boolean' },
      baseline: { type: 'string' },
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      force: { type: 'string' },
      fresh: { type: 'boolean' },
      help: { type: 'boolean' },
    },
    strict: true,
    }))
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`)
    return 1
  }
  if (values.help) {
    console.log(USAGE)
    return 0
  }
  const url = env.DATABASE_URL
  if (!url) {
    console.error('DATABASE_URL is not set: nothing to connect to.')
    return 1
  }
  const dryRun = Boolean(values['dry-run'])
  const doApply = Boolean(values.apply) || (dryRun && values.baseline === undefined && !values.status)
  const force = (values.force || '').split(',').map((s) => s.trim()).filter(Boolean)

  const summary = []
  const log = (line) => {
    console.log(line)
    summary.push(line)
  }
  const client = new pg.Client(connectionOptions(url, env))
  client.on('notice', (n) => console.log(`   notice: ${n.message}`))
  let code = 0
  try {
    await client.connect()
    log(dryRun ? 'Dry run: nothing will be written.' : 'Connected.')
    if (values.baseline !== undefined) await baseline(client, values.baseline, { dryRun, log })
    if (doApply) {
      const r = await apply(client, { dryRun, force, fresh: Boolean(values.fresh), log })
      // A dry run that is refused is still a good answer: it says what to do.
      if (!r.ok && !(dryRun && r.refused)) code = 1
    }
    if (values.status || (!doApply && values.baseline === undefined) || dryRun) {
      log('--- status ---')
      await status(client, { log })
    }
  } catch (err) {
    console.error(redact(err?.message || err, url))
    code = 1
  } finally {
    await client.end().catch(() => {})
  }
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `### Migrations\n\n\`\`\`\n${redact(summary.join('\n'), url)}\n\`\`\`\n`)
    } catch {
      // the summary is a convenience
    }
  }
  return code
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code))
}
