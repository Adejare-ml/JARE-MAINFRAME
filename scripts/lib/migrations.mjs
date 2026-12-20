/**
 * What the migration ledger says, as pure functions.
 *
 * scripts/migrate.mjs reads the repository's supabase/migrations folder and
 * the database's jare_migrations table (migration 056), then asks this
 * module what is applied, what is pending, what the ledger knows that the
 * repository does not, which applied files have changed since, and what an
 * apply may run. No database and no file system here, so every rule is
 * tested in tests/migrations.test.js; the real Postgres paths are in
 * scripts/db-test.mjs.
 *
 * The rules that matter, and why:
 *
 * - The ledger has to be seeded before anything runs. The live database was
 *   brought up to date by hand, and an apply against an empty ledger would
 *   re-run every file. 002 and 009 break on re-run (README, "Setup"), so an
 *   empty ledger is refused, and --baseline marks files applied without
 *   running them.
 * - Nothing at or below the highest baselined file runs unless it is named
 *   with --force. A file numbered below the baseline that the ledger does
 *   not know is far more likely a gap in the baseline than a file that
 *   needs running.
 * - Files run in filename order, each in its own transaction, and the run
 *   stops at the first failure.
 */

import { createHash } from 'node:crypto'

/** The migration that creates the ledger. It seeds its own row. */
export const LEDGER_FILE = '056_migration_ledger.sql'

/** What migrate.mjs writes in applied_by for a file marked, not run. */
export const BASELINE_BY = 'baseline'

/** The same filter scripts/db-test.mjs uses. */
export const MIGRATION_FILE = /^\d{3}_.*\.sql$/

/** @param {string} name */
export function isMigrationFile(name) {
  return MIGRATION_FILE.test(name)
}

/** The leading number of a migration filename: '046_x.sql' -> 46. */
export function fileNumber(name) {
  const m = /^(\d{3})/.exec(String(name || ''))
  return m ? Number(m[1]) : NaN
}

/**
 * sha256 of the file's text, with line endings normalised so a checkout
 * on Windows does not read as drift.
 *
 * @param {string} text
 */
export function checksum(text) {
  return createHash('sha256').update(String(text).replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

/** @param {string[]} names */
export function sortFiles(names) {
  return names.filter(isMigrationFile).slice().sort()
}

/**
 * The README's fresh-project order: 013 (the schema baseline) first, then
 * every other file in filename order.
 *
 * @param {string[]} names
 */
export function freshOrder(names) {
  const sorted = sortFiles(names)
  return [...sorted.filter((f) => fileNumber(f) === 13), ...sorted.filter((f) => fileNumber(f) !== 13)]
}

/**
 * Which files a --baseline argument names.
 *
 *   all-through-055   every repository file numbered 001 to 055
 *   046,047           those numbers (each must match exactly one file)
 *   046_payee_aware_manual_match.sql,047_reconcile_carry.sql
 *
 * Throws with a plain reason on anything else: an empty or unknown spec is
 * refused rather than read as "nothing" or "everything".
 *
 * @param {string|undefined|null} spec
 * @param {string[]} repoFiles
 * @returns {string[]} filenames, sorted
 */
export function parseBaselineSpec(spec, repoFiles) {
  const text = String(spec ?? '').trim()
  if (!text) throw new Error('--baseline needs an explicit list: all-through-NNN, or comma-separated numbers or filenames')
  const files = sortFiles(repoFiles)

  const through = /^(?:all-)?through-(\d{3})$/i.exec(text)
  if (through) {
    const last = Number(through[1])
    const picked = files.filter((f) => fileNumber(f) <= last)
    if (!files.some((f) => fileNumber(f) === last)) throw new Error(`no migration numbered ${through[1]} in the repository`)
    return picked
  }

  const picked = new Set()
  for (const raw of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (/^\d{3}$/.test(raw)) {
      const matches = files.filter((f) => f.startsWith(`${raw}_`))
      if (matches.length !== 1) throw new Error(`${raw} matches ${matches.length} files; name the file instead`)
      picked.add(matches[0])
    } else if (files.includes(raw)) {
      picked.add(raw)
    } else if (files.includes(`${raw}.sql`)) {
      picked.add(`${raw}.sql`)
    } else {
      throw new Error(`${raw} is not a migration file in the repository`)
    }
  }
  if (picked.size === 0) throw new Error('--baseline named no files')
  return [...picked].sort()
}

/**
 * Compare the repository with the ledger.
 *
 * @param {object} input
 * @param {Array<{name: string, checksum: string}>} input.files - repository files
 * @param {Array<{filename: string, checksum: string|null, applied_by?: string|null}>|null} input.ledger
 *   jare_migrations rows, or null when the table does not exist yet
 * @returns {{
 *   installed: boolean,
 *   applied: string[],
 *   pending: string[],
 *   unknown: string[],
 *   drift: string[],
 *   unchecked: string[],
 *   baselinedThrough: number|null,
 *   belowBaseline: string[],
 *   empty: boolean,
 * }}
 */
export function computeStatus({ files, ledger }) {
  const repo = new Map((files || []).filter((f) => isMigrationFile(f.name)).map((f) => [f.name, f.checksum]))
  const rows = ledger || []
  const recorded = new Map(rows.map((r) => [r.filename, r]))

  const names = sortFiles([...repo.keys()])
  const applied = names.filter((n) => recorded.has(n))
  const pending = names.filter((n) => !recorded.has(n))
  const unknown = [...recorded.keys()].filter((n) => !repo.has(n)).sort()
  const drift = applied.filter((n) => recorded.get(n).checksum != null && recorded.get(n).checksum !== repo.get(n))
  const unchecked = applied.filter((n) => recorded.get(n).checksum == null)

  const baselined = rows.filter((r) => r.applied_by === BASELINE_BY).map((r) => fileNumber(r.filename)).filter(Number.isFinite)
  const baselinedThrough = baselined.length ? Math.max(...baselined) : null
  const belowBaseline = baselinedThrough == null ? [] : pending.filter((n) => fileNumber(n) <= baselinedThrough)

  // Empty: nothing recorded but the ledger's own row. An apply from here
  // would run every file, which on a live database is the danger itself.
  const empty = rows.filter((r) => r.filename !== LEDGER_FILE).length === 0

  return { installed: ledger != null, applied, pending, unknown, drift, unchecked, baselinedThrough, belowBaseline, empty }
}

/**
 * What --apply may run, in order, and why anything is held back.
 *
 * @param {ReturnType<typeof computeStatus>} status
 * @param {{force?: string[], fresh?: boolean}} [options]
 *   force: filenames below the baseline the owner has explicitly allowed;
 *   fresh: a new, empty project, applied in the fresh-project order
 * @returns {{run: string[], refused: string|null, held: string[]}}
 */
export function planApply(status, { force = [], fresh = false } = {}) {
  if (fresh) {
    if (!status.empty) return { run: [], refused: '--fresh is only for a new project: the ledger already records files', held: [] }
    return { run: freshOrder(status.pending), refused: null, held: [] }
  }
  if (!status.installed || status.empty) {
    return {
      run: [],
      refused:
        'the ledger is empty, so an apply would run every file again (002 and 009 break on a re-run). ' +
        'Mark what the database already has first: --baseline all-through-NNN (README, "Migrations"). ' +
        'On a brand-new project, --apply --fresh.',
      held: [],
    }
  }
  const allowed = new Set(force)
  const held = status.belowBaseline.filter((n) => !allowed.has(n))
  const run = sortFiles(status.pending.filter((n) => !held.includes(n)))
  return { run, refused: null, held }
}

/**
 * What --baseline will write: the named files the ledger does not have yet.
 *
 * @param {ReturnType<typeof computeStatus>} status
 * @param {string[]} named - from parseBaselineSpec
 */
export function planBaseline(status, named) {
  const already = new Set(status.applied)
  return { mark: named.filter((n) => !already.has(n)), already: named.filter((n) => already.has(n)) }
}

/** A list of filenames, short: the first few, then "and N more". */
export function listFiles(names, max = 8) {
  if (names.length <= max) return names.join(', ')
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`
}

/**
 * The status as lines of plain text. Filenames and counts only: never a
 * row of the owner's data.
 *
 * @param {ReturnType<typeof computeStatus>} s
 * @returns {string[]}
 */
export function formatStatus(s) {
  const lines = []
  if (!s.installed) {
    lines.push(`The ledger (jare_migrations, ${LEDGER_FILE}) is not installed yet.`)
    lines.push(`${s.pending.length} repository file(s) are not recorded. Baseline before applying: --baseline all-through-NNN.`)
    return lines
  }
  lines.push(`${s.applied.length} applied, ${s.pending.length} pending.`)
  if (s.baselinedThrough != null) lines.push(`Baselined through ${String(s.baselinedThrough).padStart(3, '0')}.`)
  if (s.pending.length) lines.push(`Pending: ${listFiles(s.pending)}`)
  if (s.belowBaseline.length) lines.push(`Held (at or below the baseline, never run without --force): ${listFiles(s.belowBaseline)}`)
  if (s.unknown.length) lines.push(`In the ledger but not in the repository: ${listFiles(s.unknown)}`)
  if (s.drift.length) lines.push(`Changed since applied (checksum drift; not re-run): ${listFiles(s.drift)}`)
  if (s.unchecked.length) lines.push(`Recorded by hand without a checksum: ${listFiles(s.unchecked)}`)
  if (s.empty) lines.push('The ledger records nothing but itself: baseline before applying.')
  return lines
}
