/**
 * The migration harness: every SQL file, applied to a real Postgres, then
 * the functions exercised the way the Routine and the app call them.
 *
 * The bank-alert rules live in ingest_alert_transaction and the nightly
 * checks in reconcile_balances and snapshot_net_worth, and until this
 * existed no test executed any of them: 1,000 vitest cases guarded the
 * JavaScript and the SQL shipped blind onto the only copy of the ledger.
 * This applies every file in the README's fresh-project order (013,
 * then 001 to 012, then an account, then 014 onwards) with the Supabase
 * pieces stubbed (tests/sql/supabase-stubs.sql, tests/sql/pg_cron-stub),
 * and asserts what the functions answer and what they write. Then it
 * drives scripts/migrate.mjs against two more scratch databases: one
 * brought up to date by hand through 055 (status, baseline, apply, held
 * files, drift, a failing file) and one built from empty with --fresh.
 *
 * Needs a Postgres 16 it may create and drop a database on, reachable
 * through the usual PG* variables or DATABASE_URL, and the pg_cron stub
 * installed in that server's extension directory (the CI job does both;
 * locally see README, "Testing the SQL"). Never point it at the live
 * project: it drops and recreates the database it is told to use.
 *
 *   PGHOST=... PGPORT=... PGUSER=postgres npm run test:db
 */

import { readdirSync, readFileSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import pg from 'pg'
import { readReconcileSummary } from '../src/lib/health.js'
import * as migrate from './migrate.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIGRATIONS = join(ROOT, 'supabase', 'migrations')
const TEST_DB = process.env.JARE_TEST_DB || 'jare_migration_test'
const OWNER = '11111111-1111-4111-8111-111111111111'
const CLAIMS = JSON.stringify({ sub: OWNER, role: 'authenticated' })

const { Client } = pg

/** Admin connection string (to the maintenance database), from the env. */
function adminConfig() {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL }
  return { database: process.env.PGDATABASE || 'postgres' }
}

function testConfig(name = TEST_DB) {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL)
    url.pathname = `/${name}`
    return { connectionString: url.toString() }
  }
  return { database: name }
}

// ───────────────────────────────────────────────────────────────
// 1. Apply
// ───────────────────────────────────────────────────────────────

/** The README's fresh-project order. */
function orderedMigrations() {
  const files = readdirSync(MIGRATIONS).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort()
  const num = (f) => Number(f.slice(0, 3))
  const baseline = files.filter((f) => num(f) === 13)
  const early = files.filter((f) => num(f) >= 1 && num(f) <= 12)
  const later = files.filter((f) => num(f) >= 14)
  if (baseline.length !== 1) throw new Error('expected exactly one 013 baseline migration')
  return { baseline: baseline[0], early, later, all: files }
}

async function recreateDatabase(name = TEST_DB) {
  const admin = new Client(adminConfig())
  await admin.connect()
  try {
    const { rows } = await admin.query('select current_database() as db')
    if (rows[0].db === name) throw new Error(`the admin connection must not be to ${name} itself`)
    await admin.query(`drop database if exists ${quoteIdent(name)} with (force)`)
    await admin.query(`create database ${quoteIdent(name)}`)
  } finally {
    await admin.end()
  }
}

function quoteIdent(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsafe database name: ${name}`)
  return `"${name}"`
}

async function applyFile(client, file, dir = MIGRATIONS) {
  const sql = readFileSync(join(dir, file), 'utf8')
  try {
    await client.query(sql)
  } catch (err) {
    err.message = `${file}: ${err.message}${err.where ? `\n  where: ${err.where}` : ''}${err.hint ? `\n  hint: ${err.hint}` : ''}`
    throw err
  }
}

/**
 * The fresh-project order, by hand, as the SQL editor would. `upTo` stops
 * after that file number (the migrator checks build a database "applied by
 * hand through 055" this way).
 */
async function applyAll(client, { upTo = Infinity } = {}) {
  const order = orderedMigrations()
  const within = (f) => Number(f.slice(0, 3)) <= upTo
  await applyFile(client, 'supabase-stubs.sql', join(ROOT, 'tests', 'sql'))
  await applyFile(client, order.baseline)
  for (const f of order.early.filter(within)) await applyFile(client, f)
  // "sign in to the app once (014 needs an account to claim rows for)"
  await signIn(client)
  for (const f of order.later.filter(within)) await applyFile(client, f)
  return order.all.filter(within).length
}

async function signIn(client) {
  await client.query('insert into auth.users (id, email) values ($1, $2)', [OWNER, 'owner@example.test'])
  await client.query("select set_config('request.jwt.claims', $1, false)", [CLAIMS])
}

// ───────────────────────────────────────────────────────────────
// 2. Assertions
// ───────────────────────────────────────────────────────────────

const results = []
let client

async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`   ok    ${name}`)
  } catch (err) {
    results.push({ name, ok: false, error: err })
    console.log(`   FAIL  ${name}\n     ${String(err?.message || err).split('\n').join('\n     ')}`)
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

function eq(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

const q = async (sql, params = []) => (await client.query(sql, params)).rows
const one = async (sql, params = []) => (await q(sql, params))[0]
const num = (v) => Number(v)

/** The Routine's call, in the order the prompt fills it. */
async function ingest(args) {
  const {
    slug, msgid, type, amount, date, time = null, description = null, recipient = null,
    category = 'Uncategorized', balance = null, excerpt = null, confidence = 'HIGH',
  } = args
  const row = await one(
    'select ingest_alert_transaction($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as r',
    [slug, msgid, type, amount, date, time, description, recipient, category, balance, excerpt, confidence],
  )
  return row.r
}

const today = () => one("select (now() at time zone 'Africa/Lagos')::date::text as d").then((r) => r.d)
const daysAgo = (n) => one("select ((now() at time zone 'Africa/Lagos')::date - $1::int)::text as d", [n]).then((r) => r.d)

async function wallet(slug) {
  return one('select id, name, balance::float8 as balance, balance_as_of from wallets where source_slug = $1', [slug])
}

async function runChecks() {
  const TODAY = await today()

  await check('the pinned owner is the one account (035)', async () => {
    const row = await one('select jare_sole_owner() as id')
    eq(row.id, OWNER, 'jare_sole_owner()')
    const pinned = await one('select user_id from jare_owner')
    eq(pinned.user_id, OWNER, 'jare_owner.user_id')
  })

  await check('041 seeded the three newer banks for the owner', async () => {
    const rows = await q("select source_slug from wallets where user_id = $1 and source_slug in ('palmpay','zenith','piggyvest') order by 1", [OWNER])
    eq(rows.map((r) => r.source_slug).join(','), 'palmpay,piggyvest,zenith', 'seeded slugs')
  })

  // GTBank and OPay were made by hand on the live project; make them here.
  await client.query(
    `insert into wallets (user_id, name, type, balance, source_slug, alert_sender)
     values ($1, 'GTBank', 'bank', 0, 'gtbank', 'gens@gtbank.com'),
            ($1, 'OPay', 'mobile', 0, 'opay', 'no-reply@opay-nigeria.com')`,
    [OWNER],
  )

  await check('a stated-balance debit is recorded HIGH, reviewed, and sets the wallet balance', async () => {
    const r = await ingest({ slug: 'gtbank', msgid: 'm1', type: 'debit', amount: 2500, date: TODAY, time: '09:00:00', description: 'POS purchase', recipient: 'SHOPRITE', category: 'Feeding / Groceries', balance: 97500 })
    eq(r.inserted, true, 'inserted')
    eq(r.reviewed, true, 'reviewed')
    eq(r.category, 'Feeding / Groceries', 'category')
    const w = await wallet('gtbank')
    eq(w.balance, 97500, 'wallet balance')
    eq(w.balance_as_of, `${TODAY}T09:00:00`, 'balance_as_of')
    const t = await one("select transaction_id, source, reviewed, confidence from transactions where alert_message_id = 'm1' or transaction_id = 'CLA-m1'")
    eq(t.transaction_id, 'CLA-m1', 'transaction_id')
    eq(t.source, 'gtbank', 'source')
  })

  await check('the same Gmail message a second time is a duplicate, whatever else it says', async () => {
    const r = await ingest({ slug: 'gtbank', msgid: 'm1', type: 'credit', amount: 999, date: TODAY, balance: 1 })
    eq(r.inserted, false, 'inserted')
    eq(r.reason, 'duplicate', 'reason')
    eq((await wallet('gtbank')).balance, 97500, 'balance untouched')
  })

  await check('a credit is recorded like a debit and the balance follows it forward', async () => {
    const r = await ingest({ slug: 'gtbank', msgid: 'm2', type: 'credit', amount: 50000, date: TODAY, time: '10:00:00', description: 'Salary', recipient: 'ACME LTD', category: 'Salary', balance: 147500 })
    eq(r.inserted, true, 'inserted')
    eq((await wallet('gtbank')).balance, 147500, 'balance followed the later alert')
  })

  await check('an older stated balance never moves the wallet backwards', async () => {
    const r = await ingest({ slug: 'gtbank', msgid: 'm0', type: 'debit', amount: 100, date: await daysAgo(1), time: '08:00:00', description: 'Stamp duty', category: 'Bank Charges', balance: 97600 })
    eq(r.inserted, true, 'inserted')
    eq((await wallet('gtbank')).balance, 147500, 'balance kept the newer alert')
  })

  await check('an alert that states no balance moves the wallet by its amount (balance_derived)', async () => {
    await client.query("update wallets set balance = 10000 where source_slug = 'palmpay'")
    const r = await ingest({ slug: 'palmpay', msgid: 'p1', type: 'debit', amount: 1500, date: TODAY, time: '11:00:00', description: 'Transfer Successful', recipient: 'BOLT', category: 'Transport' })
    eq(r.inserted, true, 'inserted')
    assert(r.flags.includes('balance_derived'), `flags: ${JSON.stringify(r.flags)}`)
    eq((await wallet('palmpay')).balance, 8500, 'balance derived')
  })

  await check('bad input is refused with a reason, never an error', async () => {
    eq((await ingest({ slug: 'gtbank', msgid: 'x1', type: 'withdrawal', amount: 10, date: TODAY })).reason, 'refused', 'bad type')
    eq((await ingest({ slug: 'gtbank', msgid: 'x2', type: 'debit', amount: -5, date: TODAY })).reason, 'refused', 'negative amount')
    eq((await ingest({ slug: 'gtbank', msgid: '', type: 'debit', amount: 5, date: TODAY })).reason, 'refused', 'no message id')
  })

  await check('an unknown category, a huge amount and a stale date all land in review as LOW', async () => {
    const r1 = await ingest({ slug: 'gtbank', msgid: 'm3', type: 'debit', amount: 300, date: TODAY, time: '10:30:00', category: 'Not A Category', balance: 147200 })
    eq(r1.category, 'Uncategorized', 'unknown category')
    eq(r1.reviewed, false, 'unknown category waits for review')
    assert(r1.flags.some((f) => f.startsWith('unknown_category:')), `flags: ${JSON.stringify(r1.flags)}`)
    const r2 = await ingest({ slug: 'gtbank', msgid: 'm4', type: 'debit', amount: 6000000, date: TODAY, category: 'Rent', balance: 147200 })
    eq(r2.reviewed, false, 'large amount waits for review')
    assert(r2.flags.includes('large_amount'), `flags: ${JSON.stringify(r2.flags)}`)
    const r3 = await ingest({ slug: 'gtbank', msgid: 'm5', type: 'debit', amount: 20, date: await daysAgo(20), category: 'Bank Charges', balance: 147180 })
    assert(r3.flags.includes('stale_date'), `flags: ${JSON.stringify(r3.flags)}`)
    // m4 states no time, so on a day that already has a timed balance it
    // does not move it (036: never backwards, and midnight is earlier than
    // 10:30); m5 is older than the wallet's balance_as_of. 147,200 stands.
    eq((await wallet('gtbank')).balance, 147200, 'neither the untimed nor the stale alert moves the balance')
  })

  await check('a transfer to a third party is not a transfer; to one of my own names it is (036/038)', async () => {
    const r1 = await ingest({ slug: 'gtbank', msgid: 'm6', type: 'debit', amount: 5000, date: TODAY, time: '11:00:00', recipient: 'MAMA KITCHEN', category: 'Transfer Out', balance: 142200 })
    eq(r1.category, 'Uncategorized', 'third party')
    eq(r1.reviewed, false, 'third party waits for review')
    assert(r1.flags.includes('third_party_transfer:Transfer Out'), `flags: ${JSON.stringify(r1.flags)}`)
    await client.query("update jare_owner set own_names = array['DANIEL ADEJARE']")
    const r2 = await ingest({ slug: 'gtbank', msgid: 'm7', type: 'debit', amount: 5000, date: TODAY, time: '11:10:00', recipient: 'OPAY DANIEL ADEJARE', category: 'Transfer Out', balance: 137200 })
    eq(r2.category, 'Transfer Out', 'own name')
    eq(r2.reviewed, true, 'own name is HIGH')
  })

  await check("the owner's category rule files the alert on arrival (038)", async () => {
    await client.query(
      "insert into category_rules (user_id, trigger_field, trigger_value, action_category, priority) values ($1, 'recipient', 'netflix', 'Subscriptions', 0)",
      [OWNER],
    )
    const r = await ingest({ slug: 'gtbank', msgid: 'm8', type: 'debit', amount: 4400, date: TODAY, time: '11:20:00', recipient: 'NETFLIX.COM', category: 'Uncategorized', balance: 132800 })
    eq(r.category, 'Subscriptions', 'rule category')
    assert(r.flags.some((f) => f.startsWith('rule:')), `flags: ${JSON.stringify(r.flags)}`)
  })

  await check('a repayment to a tracked debt is linked and filed as Loan Repayment (039)', async () => {
    await client.query(
      "insert into debts (user_id, direction, kind, counterparty, principal, match_payee) values ($1, 'i_owe', 'loan', 'OKash', 45000, 'okash')",
      [OWNER],
    )
    const r = await ingest({ slug: 'gtbank', msgid: 'm9', type: 'debit', amount: 15000, date: TODAY, time: '11:30:00', recipient: 'OKASH NIGERIA', category: 'Uncategorized', balance: 117800 })
    eq(r.category, 'Loan Repayment', 'category')
    assert(r.debt_id, 'debt_id set')
    const d = await one('select counterparty from debts where id = $1', [r.debt_id])
    eq(d.counterparty, 'OKash', 'linked debt')
  })

  await check('a QuickLog entry is matched by its later bank alert instead of a second row (039)', async () => {
    const w = await wallet('gtbank')
    const before = w.balance
    const m = await one(
      "select log_manual_transaction($1, $2, 'debit', 1000, 'Data / Airtime', 'MTN top-up', null, $3::date, '12:00:00'::time, null) as r",
      ['test-1', w.id, TODAY],
    )
    eq(m.r.inserted, true, 'manual inserted')
    eq((await wallet('gtbank')).balance, before - 1000, 'manual moved the wallet')
    const r = await ingest({ slug: 'gtbank', msgid: 'm10', type: 'debit', amount: 1000, date: TODAY, time: '12:01:00', recipient: 'MTN', category: 'Data / Airtime', balance: before - 1000 })
    eq(r.reason, 'matched manual entry', 'reason')
    const n = await one("select count(*)::int as n from transactions where wallet_id = $1 and amount = 1000 and transaction_date = $2", [w.id, TODAY])
    eq(n.n, 1, 'one row, not two')
    const linked = await one("select alert_message_id from transactions where transaction_id = 'MAN-test-1'")
    eq(linked.alert_message_id, 'm10', 'manual row carries the message id')
  })

  await check('an unrelated alert of the same amount no longer swallows a QuickLog that names another payee (046)', async () => {
    // Until 046 the match ignored the payee, so this POS alert vanished into
    // the airtime row and the POS spend never reached the ledger.
    const w = await wallet('gtbank')
    await client.query(
      "select log_manual_transaction($1, $2, 'debit', 1000, 'Data / Airtime', 'Airtel top-up', null, $3::date, '13:00:00'::time, null)",
      ['test-2', w.id, TODAY],
    )
    const r = await ingest({ slug: 'gtbank', msgid: 'm11', type: 'debit', amount: 1000, date: TODAY, time: '13:30:00', recipient: 'SHOPRITE POS', category: 'Feeding / Groceries', balance: w.balance - 2000 })
    eq(r.inserted, true, 'a new row, not a match')
    const airtel = await one("select alert_message_id from transactions where transaction_id = 'MAN-test-2'")
    eq(airtel.alert_message_id, null, 'the airtime row is untouched')
    const r2 = await ingest({ slug: 'gtbank', msgid: 'm12', type: 'debit', amount: 1000, date: TODAY, time: '13:45:00', recipient: 'AIRTEL NG', category: 'Data / Airtime', balance: w.balance - 2000 })
    eq(r2.reason, 'matched manual entry', 'the Airtel alert matches the Airtel row')
    const after = await one("select alert_message_id from transactions where transaction_id = 'MAN-test-2'")
    eq(after.alert_message_id, 'm12', 'stamped with its own alert')
  })

  await check('a QuickLog with no note still matches any alert of its amount (046)', async () => {
    const w = await wallet('gtbank')
    await client.query(
      "select log_manual_transaction($1, $2, 'debit', 750, 'Miscellaneous', null, null, $3::date, '14:00:00'::time, null)",
      ['test-3', w.id, TODAY],
    )
    const r = await ingest({ slug: 'gtbank', msgid: 'm13', type: 'debit', amount: 750, date: TODAY, time: '14:10:00', recipient: 'ANY SHOP', category: 'Feeding / Groceries', balance: w.balance - 750 })
    eq(r.reason, 'matched manual entry', 'blank note matches')
  })

  await check('an alert from a bank the owner does not track is refused and names the nearest slug, without minting an account (055)', async () => {
    const r = await ingest({ slug: 'gt-bank', msgid: 'k0', type: 'debit', amount: 20, date: TODAY, description: 'typo', balance: 1 })
    eq(r.inserted, false, 'inserted')
    eq(r.discovered, false, 'a refusal notes nothing')
    eq(r.nearest, 'gtbank', 'nearest known slug')
    const n = await one("select count(*)::int as n from discovered_accounts where slug in ('gtbank', 'gt-bank')")
    eq(n.n, 0, 'no junk discovered account')
  })

  await check('the explicit note creates the discovered account; Track makes the wallet and the next alert lands (043)', async () => {
    const noted = (await one("select note_discovered_account('kuda', 'Kuda <no-reply@kuda.com>', 'Kuda', 52000, $1::date, 'k1') as r", [TODAY])).r
    eq(noted.noted, true, 'noted')
    const d = await one("select id, status, last_balance::float8 as last_balance, times_seen, asked_at, snooze_until from discovered_accounts where slug = 'kuda'")
    eq(d.status, 'new', 'status')
    eq(d.last_balance, 52000, 'last balance')
    eq(d.asked_at, null, 'asked_at starts null (055)')
    eq(d.snooze_until, null, 'snooze_until starts null (055)')
    const a = await one('select adopt_discovered_account($1, $2, $3) as r', [d.id, 'Kuda', 'bank'])
    assert(a.r && (a.r.ok !== false), `adopt: ${JSON.stringify(a.r)}`)
    const r2 = await ingest({ slug: 'kuda', msgid: 'k1', type: 'credit', amount: 20000, date: TODAY, description: 'Kuda credit', balance: 52000 })
    eq(r2.inserted, true, 'after Track the alert lands')
    eq((await wallet('kuda')).balance, 52000, 'tracked wallet balance')
  })

  await check('a statement mail for a tracked slug keeps the balance on the wallet, forward only (055)', async () => {
    const r = (await one("select note_discovered_account('kuda', null, null, 60000, $1::date, 'k2') as r", [TODAY])).r
    eq(r.noted, false, 'not a new account')
    eq(r.reason, 'already a wallet', 'reason')
    // Same day as the timed alert above: 036's rule, a day-dated statement never overrides it.
    eq(r.balance_noted, false, 'same-day statement does not override a timed alert')
    eq((await wallet('kuda')).balance, 52000, 'balance kept')
    await client.query("update wallets set balance_as_of = $1 where source_slug = 'kuda'", [`${await daysAgo(3)}T09:00:00`])
    const r2 = (await one("select note_discovered_account('kuda', null, null, 60000, $1::date, 'k3') as r", [await daysAgo(1)])).r
    eq(r2.balance_noted, true, 'a newer statement is kept')
    eq((await wallet('kuda')).balance, 60000, 'balance from the statement')
    // Put the wallet back where its alerts left it: a statement balance with
    // no alert behind it is exactly the disagreement reconcile reports.
    await client.query("update wallets set balance = 52000, balance_as_of = $1 where source_slug = 'kuda'", [`${TODAY}T00:00:00`])
  })

  await check('record_sync_run stores the run, caps the summary at 500, and stamps the mailbox cursor on an ok audit', async () => {
    await client.query("insert into integrations (user_id, service) values ($1, 'gmail') on conflict do nothing", [OWNER]).catch(() => {})
    const long = 'x'.repeat(700)
    const r = await one("select record_sync_run('claude-audit', true, $1) as id", [long])
    assert(r.id, 'run id')
    const row = await one('select job, ok, length(summary) as len from sync_runs where id = $1', [r.id])
    eq(row.job, 'claude-audit', 'job')
    eq(num(row.len), 500, 'summary cap')
    const cursor = await one("select last_checked from integrations where service = 'gmail'")
    assert(cursor && cursor.last_checked, 'last_checked stamped')
  })

  await check("reconcile_balances agrees with a clean ledger, in the words health.js parses", async () => {
    const r = (await one('select reconcile_balances() as r')).r
    assert(typeof r.summary === 'string', 'summary')
    const report = readReconcileSummary(r.summary)
    assert(report, `health.js could not read: ${r.summary}`)
    eq(report.drifts.length, 0, `drifts in: ${r.summary}`)
    const run = await one("select ok, summary from sync_runs where job = 'reconcile' order by finished_at desc limit 1")
    eq(run.summary, r.summary, 'recorded summary')
  })

  await check('reconcile_balances names a wallet whose consecutive alerts do not chain (a missed alert)', async () => {
    // Zenith: 100,000 stated, then a 5,000 debit that claims 80,000 left.
    await ingest({ slug: 'zenith', msgid: 'z1', type: 'credit', amount: 100000, date: await daysAgo(3), time: '09:00:00', description: 'Salary', category: 'Salary', balance: 100000 })
    await ingest({ slug: 'zenith', msgid: 'z2', type: 'debit', amount: 5000, date: await daysAgo(2), time: '09:00:00', description: 'POS', category: 'Feeding / Groceries', balance: 80000 })
    const r = (await one('select reconcile_balances() as r')).r
    eq(r.ok, false, 'ok')
    const report = readReconcileSummary(r.summary)
    assert(report && report.gaps.some((g) => g.startsWith('Zenith')), `gaps: ${JSON.stringify(report?.gaps)} in: ${r.summary}`)
    assert(/missed alert\(s\) around/.test(r.summary), 'the phrase the Routine prompt searches for')
  })

  await check('reconcile carries a no-balance alert and a manual entry between two stated balances (047)', async () => {
    // OPay: 10,000 stated; a PalmPay-style no-balance debit of 1,500 and a
    // QuickLog of 2,000 in between; then 6,500 stated. 040 called the 6,500 a gap.
    await ingest({ slug: 'opay', msgid: 'o1', type: 'credit', amount: 10000, date: await daysAgo(3), time: '09:00:00', description: 'Wallet funded', category: 'Transfer In', balance: 10000 })
    await ingest({ slug: 'opay', msgid: 'o2', type: 'debit', amount: 1500, date: await daysAgo(2), time: '09:00:00', description: 'Transfer Successful', recipient: 'BOLT', category: 'Transport' })
    const w = await wallet('opay')
    await client.query(
      "select log_manual_transaction($1, $2, 'debit', 2000, 'Feeding / Groceries', 'Market', null, $3::date, '12:00:00'::time, null)",
      ['test-o3', w.id, await daysAgo(2)],
    )
    await ingest({ slug: 'opay', msgid: 'o4', type: 'debit', amount: 1000, date: await daysAgo(1), time: '09:00:00', description: 'Transfer Successful', recipient: 'BOLT', category: 'Transport', balance: 5500 })
    const r = (await one('select reconcile_balances() as r')).r
    const report = readReconcileSummary(r.summary)
    assert(report, `health.js could not read: ${r.summary}`)
    assert(!report.gaps.some((g) => g.startsWith('OPay')), `OPay reported as a gap: ${r.summary}`)
    assert(!report.drifts.some((g) => g.startsWith('OPay')), `OPay reported as a drift: ${r.summary}`)
  })

  await check('reconcile names a wallet whose alerts never state a balance, and caps a long gap list (047)', async () => {
    await ingest({ slug: 'piggyvest', msgid: 'pv1', type: 'credit', amount: 5000, date: await daysAgo(1), time: '09:00:00', description: 'has been added to your Flex', category: 'Savings Transfer' })
    // GTBank: seven more stated balances that each break the chain.
    for (let d = 0; d < 7; d++) {
      await ingest({ slug: 'gtbank', msgid: `gap${d}`, type: 'debit', amount: 10, date: await daysAgo(9 - d), time: '08:00:00', description: 'Charge', category: 'Bank Charges', balance: 90000 - d * 1000 })
    }
    const r = (await one('select reconcile_balances() as r')).r
    assert(/unverifiable \(no stated balance\): [^;]*PiggyVest/.test(r.summary), `PiggyVest not named: ${r.summary}`)
    assert(Array.isArray(r.unverified) && r.unverified.includes('PiggyVest'), 'unverified in the result')
    assert(/GTBank: \d+ missed alert\(s\) around [^;]* and \d+ more day\(s\)/.test(r.summary), `gap list not capped: ${r.summary}`)
    assert(r.summary.length <= 500, `summary is ${r.summary.length} characters`)
    const report = readReconcileSummary(r.summary)
    assert(report.gaps.some((g) => g.startsWith('GTBank')), 'health.js still reads the capped gap line')
    assert(report.other.some((o) => o.startsWith('unverifiable')), 'health.js reads the unverifiable note as a plain note')
  })

  await check('snapshot_net_worth writes one dated row and records its run (037)', async () => {
    const r = (await one('select snapshot_net_worth() as r')).r
    assert(r && r.ok !== false, `snapshot: ${JSON.stringify(r)}`)
    const row = await one('select count(*)::int as n from wallet_snapshots where user_id = $1', [OWNER])
    assert(row.n >= 1, 'snapshot row')
    const run = await one("select ok from sync_runs where job = 'snapshot-net-worth' order by finished_at desc limit 1")
    eq(run.ok, true, 'run ok')
  })

  await check('snapshot_net_worth fills net position beside an unchanged total_balance (057)', async () => {
    const gtb = await wallet('gtbank')
    // Earlier checks leave debts of their own; measure on top of them.
    const base = await one('select i_owe::float8 as i_owe, owed_to_me::float8 as owed, in_cycles::float8 as cycles from jare_debt_totals($1)', [OWNER])
    const [loan] = await q(
      "insert into debts (user_id, direction, kind, counterparty, principal, amount_paid) values ($1, 'i_owe', 'loan', 'Chuka', 100000, 20000) returning id",
      [OWNER],
    )
    await q("insert into debts (user_id, direction, kind, counterparty, principal, amount_paid) values ($1, 'owed_to_me', 'loan', 'Bisi', 25000, 0)", [OWNER])
    await q("insert into debts (user_id, direction, kind, counterparty, contribution, cycle_size, cycle_position) values ($1, 'i_owe', 'ajo', 'Market ajo', 10000, 6, 3)", [OWNER])
    await q("insert into debts (user_id, direction, kind, counterparty, principal, settled) values ($1, 'i_owe', 'loan', 'Paid off', 50000, true)", [OWNER])
    // Linked repayments: one counts; a voided one and a credit do not.
    await q(
      `insert into transactions (user_id, wallet_id, type, amount, source, transaction_id, category, transaction_date, debt_id, voided)
       values ($1, $2, 'debit', 10000, 'manual', 'db057-a', 'Loan Repayment', $3, $4, false),
              ($1, $2, 'debit', 5000, 'manual', 'db057-b', 'Loan Repayment', $3, $4, true),
              ($1, $2, 'credit', 7000, 'manual', 'db057-c', 'Loan Repayment', $3, $4, false)`,
      [OWNER, gtb.id, TODAY, loan.id],
    )
    const r = (await one("select snapshot_net_worth($1::date) as r", ['2001-01-01'])).r
    assert(r.ok, `snapshot: ${JSON.stringify(r)}`)
    const row = await one(
      `select total_balance::float8 as total, i_owe::float8 as i_owe, owed_to_me::float8 as owed, in_cycles::float8 as cycles, net_position::float8 as net
         from wallet_snapshots where user_id = $1 and snapshot_date = '2001-01-01'`,
      [OWNER],
    )
    const balances = await one('select coalesce(sum(balance), 0)::float8 as s from wallets where user_id = $1 and is_active is true', [OWNER])
    eq(row.total, balances.s, 'total_balance is still the active wallets summed')
    eq(row.i_owe - base.i_owe, 70000, 'i_owe: 100,000 less 20,000 typed and 10,000 linked')
    eq(row.owed - base.owed, 25000, 'owed_to_me')
    eq(row.cycles - base.cycles, 30000, 'in_cycles: three rounds of 10,000')
    eq(row.net, row.total - row.i_owe + row.owed + row.cycles, 'net_position')
    eq(Number(r.net_position), row.net, 'the function answers what it wrote')
    // Rows written before 057 keep null rather than a made-up figure.
    const nullable = await one("select is_nullable from information_schema.columns where table_name = 'wallet_snapshots' and column_name = 'net_position'")
    eq(nullable.is_nullable, 'YES', 'net_position nullable')
  })

  await check('year_recaps: one row per owner per year, read by the owner only, written by nobody signed in (058)', async () => {
    // The script's upsert, as the service key sends it.
    const upsert = (sentence, model) =>
      q(
        `insert into year_recaps (user_id, year, through, figures, sentences, model)
         values ($1, 2026, '2026-12-20', $2, $3, $4)
         on conflict (user_id, year) do update
           set through = excluded.through, figures = excluded.figures, sentences = excluded.sentences,
               model = excluded.model, drafted_at = now()`,
        [OWNER, JSON.stringify({ spent: 618000 }), JSON.stringify([{ sentence, cites: 'spent' }]), model],
      )
    await upsert('first draft', 'nvidia')
    await upsert('second draft', null)
    const rows = await q('select sentences, model, figures from year_recaps where user_id = $1 and year = 2026', [OWNER])
    eq(rows.length, 1, 'rows for one year')
    eq(rows[0].sentences[0].sentence, 'second draft', 're-drafting replaces the year')
    eq(rows[0].model, null, 'model')
    eq(Number(rows[0].figures.spent), 618000, 'figures kept')

    const other = '44444444-4444-4444-8444-444444444444'
    await client.query('insert into auth.users (id, email) values ($1, $2)', [other, 'year-stranger@example.test'])
    try {
      await client.query('set role authenticated')
      try {
        eq((await one('select count(*)::int as n from year_recaps')).n, 1, 'the owner reads their year')
        let blocked = false
        try {
          await client.query("insert into year_recaps (year, through) values (2025, '2025-12-20')")
        } catch {
          blocked = true
        }
        assert(blocked, 'the browser could write year_recaps')
        await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: other, role: 'authenticated' })])
        eq((await one('select count(*)::int as n from year_recaps')).n, 0, 'year_recaps rows visible to a stranger')
      } finally {
        await client.query('reset role')
        await client.query("select set_config('request.jwt.claims', $1, false)", [CLAIMS])
      }
      await client.query('set role anon')
      let anonBlocked = false
      try {
        await client.query('select count(*) from year_recaps')
      } catch {
        anonBlocked = true
      } finally {
        await client.query('reset role')
      }
      assert(anonBlocked, 'anon read year_recaps')
    } finally {
      await client.query('delete from auth.users where id = $1', [other])
      await client.query('delete from year_recaps where user_id = $1', [OWNER])
    }
  })

  await check('the two pg_cron schedules exist as the migrations wrote them', async () => {
    const rows = await q('select jobname, schedule from cron.job order by jobname')
    eq(rows.map((r) => `${r.jobname}@${r.schedule}`).join(' '), 'reconcile-balances@30 10 * * * snapshot-net-worth@0 10 * * *', 'cron jobs')
  })

  await check('the browser roles cannot call the audit functions, and can call the manual-entry RPCs (044)', async () => {
    const fns = [
      ['ingest_alert_transaction(text, text, text, numeric, date, time, text, text, text, numeric, text, text)', false],
      ['record_sync_run(text, boolean, text, timestamptz)', false],
      ['reconcile_balances(integer)', false],
      ['snapshot_net_worth(date)', false],
      ['log_manual_transaction(text, uuid, text, numeric, text, text, text, date, time, uuid)', true],
      ['correct_transaction(uuid, text, numeric, date, text, text, text, boolean)', true],
      ['log_wallet_transfer(text, uuid, uuid, numeric, text, text, text, date, time)', true],
    ]
    for (const [sig, authenticatedMay] of fns) {
      const anon = await one("select has_function_privilege('anon', $1, 'execute') as ok", [sig])
      eq(anon.ok, false, `anon may execute ${sig}`)
      const auth = await one("select has_function_privilege('authenticated', $1, 'execute') as ok", [sig])
      eq(auth.ok, authenticatedMay, `authenticated may execute ${sig}`)
    }
  })

  await check('every table in public has row level security on, with at least one policy', async () => {
    const rows = await q(`
      select c.relname, c.relrowsecurity, (select count(*) from pg_policy p where p.polrelid = c.oid)::int as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' order by 1`)
    const noRls = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)
    eq(noRls.join(','), '', 'tables without RLS')
    // jare_owner (035) and jare_migrations (056) are revoked from every API
    // role and have no policy on purpose: no browser reads either directly.
    const closed = ['jare_owner', 'jare_migrations']
    const noPolicy = rows.filter((r) => r.relrowsecurity && r.policies === 0 && !closed.includes(r.relname)).map((r) => r.relname)
    eq(noPolicy.join(','), '', 'tables with RLS but no policy')
  })

  // ── Diet (048-050), added for the Diet module, Phase 1 ──────────────────
  // These run as the signed-in owner (role authenticated, the owner's
  // claims), the way the browser calls them, so RLS and the grants are
  // part of what is tested. Expected figures come from the 049 seed:
  // egg 155 kcal / 12.6 g protein per 100 g, boiled plantain 116 / 0.8,
  // Beans pot 802.772 kcal / 45.87 g protein per portion.
  const asOwner = async (fn) => {
    await client.query('set role authenticated')
    try {
      return await fn()
    } finally {
      await client.query('reset role')
    }
  }
  const foodId = async (name) => (await one('select id from foods where lower(name) = $1', [name])).id
  const logDiet = async (clientId, meal, items) =>
    (await one('select log_diet_meal($1, $2::jsonb, $3::jsonb) as r', [clientId, JSON.stringify(meal), JSON.stringify(items)])).r

  await check('log_diet_meal prices a saved meal from its foods and sums the meal, once per client id (048, 049)', async () => {
    await asOwner(async () => {
      const saved = await one("select id, items from saved_meals where name = '3 boiled eggs + 1 plantain'")
      assert(saved, 'the 049 saved meal is missing')
      // The client sends only references and amounts, plus a figure it has
      // no business sending; the database prices the items itself.
      const items = saved.items.map((i) => ({ ...i, kcal: 9999 }))
      const meal = { eaten_at: '2026-11-09T07:00:00Z', meal_slot: 'breakfast', source: 'saved', saved_meal_id: saved.id }
      const first = await logDiet('db-test-saved-1', meal, items)
      eq(first.inserted, true, 'inserted')
      // 233 (150 g egg) + 209 (180 g plantain); 18.9 + 1.4 g protein
      eq(first.kcal, 442, 'kcal')
      eq(Number(first.protein_g), 20.3, 'protein_g')
      const again = await logDiet('db-test-saved-1', meal, items)
      eq(again.inserted, false, 'a retry inserts nothing')
      eq(again.reason, 'duplicate', 'reason')
      const n = await one("select count(*)::int as n from meal_logs where client_id = 'db-test-saved-1'")
      eq(n.n, 1, 'meal_logs rows for one client id')
    })
  })

  await check('a Beans pot portion logs at 803 kcal and 45.9 g protein, and the day is the sum of its items (048, 049)', async () => {
    await asOwner(async () => {
      const recipe = await one("select id from recipes where name = 'Beans pot'")
      const r = await logDiet('db-test-pot-1', { eaten_at: '2026-11-09T12:30:00Z', meal_slot: 'lunch' }, [
        { recipe_id: recipe.id, portions: 1 },
        { food_id: await foodId('orange'), grams: 130 },
        { name: 'Zobo from the office', grams: 350, kcal: 160, carbs_g: 39.5 },
      ])
      // 803 + 61 (130 g orange) + 160 (kept: no food behind it)
      eq(r.kcal, 1024, 'kcal')
      const pot = await one("select grams, kcal, protein_g from meal_items where meal_id = $1 and recipe_id is not null", [r.id])
      eq(pot.kcal, 803, 'pot kcal')
      eq(Number(pot.protein_g), 45.9, 'pot protein')
      eq(Number(pot.grams), 300.8, 'pot grams (raw weight / 5; no cooked weight recorded)')

      // The Daily Sheet's done-criterion, against the database: the day's
      // total in diet_daily_totals equals the sum of every item that day.
      const items = await one(
        `select sum(i.kcal)::int as kcal, sum(i.protein_g) as protein_g from meal_items i
           join meal_logs l on l.id = i.meal_id where l.eaten_on = '2026-11-09'`,
      )
      const day = await one("select kcal, protein_g, meals from diet_daily_totals where eaten_on = '2026-11-09'")
      eq(day.kcal, items.kcal, 'view kcal vs sum of items')
      eq(Number(day.protein_g), Number(items.protein_g), 'view protein vs sum of items')
      eq(day.kcal, 442 + 1024, 'day kcal')
      eq(day.meals, 2, 'meals that day')

      // Editing grams re-prices the item and re-sums the meal.
      await client.query("update meal_items set grams = 260 where meal_id = $1 and name = 'Orange'", [r.id])
      const edited = await one('select kcal from meal_logs where id = $1', [r.id])
      eq(edited.kcal, 803 + 122 + 160, 'after editing the orange to 260 g')
    })
  })

  await check('a late meal is filed under its Lagos day, and the 7-day average skips unlogged days (048)', async () => {
    await asOwner(async () => {
      // 23:30 UTC on the 11th is 00:30 on the 12th in Lagos.
      const late = await logDiet('db-test-late-1', { eaten_at: '2026-11-11T23:30:00Z', meal_slot: 'snacks' }, [
        { food_id: await foodId('groundnuts, roasted'), grams: 30 },
      ])
      const row = await one('select eaten_on::text as d, kcal from meal_logs where id = $1', [late.id])
      eq(row.d, '2026-11-12', 'eaten_on')
      eq(row.kcal, 176, 'kcal of 30 g groundnuts')
      // Logged days: the 9th (1,551 after the edit above) and the 12th (176).
      // The 10th and 11th are unlogged and must not count as zero.
      const avg = await one("select days_logged::int as n, kcal from diet_7day_average where eaten_on = '2026-11-12'")
      eq(avg.n, 2, 'days logged in the window')
      eq(avg.kcal, Math.round((442 + 1085 + 176) / 2), 'average kcal')
    })
  })

  await check('old Meals rows are copied into meal_logs with the same calories, once (050)', async () => {
    await asOwner(async () => {
      await client.query(
        `select log_meal('db-test-legacy-1', '[{"name":"Jollof rice","calories":600,"protein_g":12,"grams":400},
                                              {"name":"Akara","calories":80,"quantity":3}]'::jsonb,
                         '2026-11-01'::date, '13:15'::time, 'lunch', 'from the old page', 'text')`,
      )
      await client.query(`select log_meal('db-test-legacy-2', '[{"name":"Coke","calories":210}]'::jsonb, '2026-11-01'::date, null, 'snack')`)
    })
    // The migration runs as postgres, from the SQL editor; twice, to prove
    // a re-run copies nothing twice.
    await applyFile(client, '050_diet_backfill.sql')
    await applyFile(client, '050_diet_backfill.sql')
    const logs = await q(
      `select l.meal_slot, l.source, l.kcal, l.raw_text, to_char(l.eaten_at at time zone 'Africa/Lagos', 'HH24:MI') as t,
              (select count(*)::int from meal_items i where i.meal_id = l.id) as items
         from meal_logs l join meals m on m.id = l.legacy_meal_id
        where m.client_id like 'db-test-legacy-%' order by l.kcal desc`,
    )
    eq(logs.length, 2, 'copied meals')
    eq(logs[0].kcal, 840, 'jollof meal kcal (600 + 3 x 80)')
    eq(logs[0].items, 2, 'jollof meal items')
    eq(logs[0].t, '13:15', 'Lagos time kept')
    eq(logs[0].source, 'text', 'source')
    eq(logs[0].raw_text, 'from the old page', 'note carried into raw_text')
    eq(logs[1].meal_slot, 'snacks', "'snack' becomes 'snacks'")
    eq(logs[1].t, '12:00', 'no time kept: noon')
    const akara = await one("select grams, kcal, estimates->'legacy_042'->>'name' as orig from meal_items where name = 'Akara'")
    eq(akara.kcal, 240, 'akara x3')
    eq(akara.orig, 'Akara', 'original item kept under estimates.legacy_042')
  })

  // ── Diet, Phase 2 (051): pantry updates from a sentence, and flags ──────
  const applyPantry = async (clientId, updates, raw = null) =>
    (await one('select apply_pantry_updates($1, $2::jsonb, $3) as r', [clientId, JSON.stringify(updates), raw])).r

  await check('apply_pantry_updates: bought, used, finished, and a retry that applies nothing twice (051)', async () => {
    await asOwner(async () => {
      const beans = await foodId('brown beans, dry')
      const egg = await foodId('egg, boiled')
      const bought = await applyPantry('db-test-pantry-1', [
        { action: 'bought', name: 'beans', food_id: beans, quantity: 2, unit: 'kg', cost_naira: 3000 },
        { action: 'bought', name: 'eggs', food_id: egg, quantity: 30, unit: 'eggs', cost_naira: 5400 },
      ], 'bought 2 kg beans for 3,000 and a crate of eggs for 5,400')
      eq(bought.applied, 2, 'applied')
      const row = await one("select quantity, unit, cost_naira, finished from pantry_items where food_id = $1", [beans])
      eq(Number(row.quantity), 2, 'beans quantity')
      eq(Number(row.cost_naira), 3000, 'beans cost')

      const again = await applyPantry('db-test-pantry-1', [
        { action: 'bought', name: 'beans', food_id: beans, quantity: 2, unit: 'kg', cost_naira: 3000 },
        { action: 'bought', name: 'eggs', food_id: egg, quantity: 30, unit: 'eggs', cost_naira: 5400 },
      ])
      eq(again.applied, 0, 'a retry applies nothing')
      eq(again.duplicates, 2, 'duplicates')
      const n = await one('select count(*)::int as n from pantry_items where food_id = $1', [beans])
      eq(n.n, 1, 'beans rows after a retry')

      const used = await applyPantry('db-test-pantry-2', [{ action: 'used', name: 'eggs', food_id: egg, quantity: 3 }])
      eq(used.results[0].outcome, 'reduced', 'used outcome')
      eq(Number((await one('select quantity from pantry_items where food_id = $1', [egg])).quantity), 27, 'eggs left')

      // "eggs finished", matched by name with no food id.
      const done = await applyPantry('db-test-pantry-3', [{ action: 'finished', name: 'Eggs' }])
      eq(done.results[0].outcome, 'finished', 'finished outcome')
      eq((await one('select finished from pantry_items where food_id = $1', [egg])).finished, true, 'eggs finished')

      const nothing = await applyPantry('db-test-pantry-4', [{ action: 'finished', name: 'garri' }])
      eq(nothing.results[0].outcome, 'recorded', 'finishing something not in the pantry changes nothing')
      const events = await one("select count(*)::int as n from pantry_events where client_id like 'db-test-pantry-%'")
      eq(events.n, 5, 'ledger rows')
    })
  })

  await check('log_diet_meal stores the parser flags and marks the meal for review (051)', async () => {
    await asOwner(async () => {
      const r = await logDiet('db-test-text-1', { meal_slot: 'lunch', source: 'text', raw_text: 'mama put rice and stew' }, [
        { food_id: await foodId('white rice, boiled'), grams: 300, estimates: { claude_text: { grams: 300 } } },
        { name: 'Mama put stew', grams: 120, kcal: 180, flagged: true, flag_reason: 'Not in your foods list' },
      ])
      const meal = await one('select source, raw_text, needs_review, kcal from meal_logs where id = $1', [r.id])
      eq(meal.source, 'text', 'source')
      eq(meal.needs_review, true, 'needs_review')
      eq(meal.kcal, 390 + 180, 'kcal')
      const flagged = await one("select flagged, flag_reason, estimates from meal_items where meal_id = $1 and name = 'Mama put stew'", [r.id])
      eq(flagged.flagged, true, 'flagged')
      eq(flagged.flag_reason, 'Not in your foods list', 'flag_reason')
      const rice = await one("select estimates->'claude_text'->>'grams' as g from meal_items where meal_id = $1 and food_id is not null", [r.id])
      eq(rice.g, '300', 'the model estimate kept beside the final numbers')
    })
  })

  // ── Diet, Phase 3 (052): photos, per-model estimates, replacing items ──
  await check('meal-photos: the owner may write only inside their own folder, and the bucket is private (052)', async () => {
    const bucket = await one("select public from storage.buckets where id = 'meal-photos'")
    eq(bucket.public, false, 'bucket public')
    await asOwner(async () => {
      await client.query("insert into storage.objects (bucket_id, name) values ('meal-photos', $1)", [`${OWNER}/2026/11/a.jpg`])
      let refused = false
      try {
        await client.query("insert into storage.objects (bucket_id, name) values ('meal-photos', '22222222-2222-4222-8222-222222222222/2026/11/b.jpg')")
      } catch {
        refused = true
      }
      assert(refused, "the owner wrote into another account's folder")
      const mine = await one("select count(*)::int as n from storage.objects where bucket_id = 'meal-photos'")
      eq(mine.n, 1, 'objects the owner can see')
    })
  })

  await check('meal_estimates holds one row per model per meal, and diet_replace_items swaps the items in one go (052)', async () => {
    await asOwner(async () => {
      const r = await logDiet('db-test-photo-1', { meal_slot: 'lunch', source: 'photo', status: 'auto' }, [{ food_id: await foodId('white rice, boiled'), grams: 250 }])
      await client.query("insert into meal_estimates (meal_id, model_key, model_id, status, answer, latency_ms) values ($1, 'claude', 'claude-sonnet-5-5', 'ok', '{\"items\": []}', 6100)", [r.id])
      await client.query("insert into meal_estimates (meal_id, model_key, status, reason) values ($1, 'ollama', 'error', 'laptop off') on conflict (meal_id, model_key) do update set status = 'skipped'", [r.id])
      let dup = false
      try {
        await client.query("insert into meal_estimates (meal_id, model_key, status, answer) values ($1, 'claude', 'ok', '{}')", [r.id])
      } catch {
        dup = true
      }
      assert(dup, 'a second claude estimate for one meal was accepted')

      const out = (await one('select diet_replace_items($1, $2::jsonb, $3::jsonb) as r', [
        r.id,
        JSON.stringify([
          { food_id: await foodId('white rice, boiled'), grams: 200, estimates: { claude: { grams: 250 }, nvidia: { grams: 180 } } },
          { name: 'Chicken, grilled', grams: 120, kcal: 250, protein_g: 30, flagged: true, flag_reason: 'Only Claude saw this' },
        ]),
        JSON.stringify({ status: 'confirmed', meal_slot: 'dinner' }),
      ])).r
      eq(out.status, 'confirmed', 'status')
      eq(out.kcal, 260 + 250, 'kcal re-summed from the new items')
      const meal = await one('select meal_slot, needs_review, (select count(*)::int from meal_items where meal_id = $1) as n from meal_logs where id = $1', [r.id])
      eq(meal.meal_slot, 'dinner', 'slot')
      eq(meal.n, 2, 'items after replacing')
      eq(meal.needs_review, true, 'a flagged item marks the meal for review')
    })
    // The edge function's service role does the same for the worker's re-merge.
    await client.query('set role service_role')
    try {
      const m = await one("select id from meal_logs where client_id = 'db-test-photo-1'")
      const res = (await one("select diet_replace_items($1, $2::jsonb) as r", [m.id, JSON.stringify([{ name: 'Rice', grams: 100, kcal: 130 }])])).r
      eq(res.kcal, 130, 'service role re-merge kcal')
      const owner = await one('select user_id::text as u from meal_items where meal_id = $1', [m.id])
      eq(owner.u, OWNER, "replaced items keep the meal's owner")
    } finally {
      await client.query('reset role')
    }
  })

  await check('a sealed photo meal cannot be edited or deleted by the owner, only by the service role (054)', async () => {
    const r = await asOwner(() => logDiet('db-test-photo-seal', { meal_slot: 'lunch', source: 'photo', status: 'auto' }, [{ food_id: null, name: 'Jollof rice', grams: 300, kcal: 520 }]))
    await client.query('set role service_role')
    try {
      await client.query("update meal_logs set status = 'confirmed' where id = $1", [r.id])
    } finally {
      await client.query('reset role')
    }
    const refused = async (sql, params) => {
      try {
        await asOwner(() => client.query(sql, params))
        return false
      } catch (err) {
        return /cannot be (changed|deleted)/.test(err.message)
      }
    }
    assert(await refused('update meal_items set grams = 100, kcal = 170 where meal_id = $1', [r.id]), 'owner shrank a sealed item')
    assert(await refused('delete from meal_items where meal_id = $1', [r.id]), 'owner removed a sealed item')
    assert(await refused("insert into meal_items (meal_id, name, grams, kcal) values ($1, 'x', 1, 1)", [r.id]), 'owner added to a sealed meal')
    assert(await refused('delete from meal_logs where id = $1', [r.id]), 'owner deleted a sealed photo meal')
    assert(await refused("update meal_logs set eaten_on = eaten_on - 1 where id = $1", [r.id]), 'owner moved a sealed photo meal to another day')
    assert(await refused("update meal_logs set source = 'text' where id = $1", [r.id]), 'owner relabelled a sealed photo meal')
    assert(await refused('select diet_replace_items($1, $2::jsonb)', [r.id, JSON.stringify([{ name: 'Rice', grams: 50, kcal: 65 }])]), 'diet_replace_items edited a sealed meal')
    // What changes no calorie stays writable.
    await asOwner(() => client.query("update meal_logs set meal_slot = 'dinner', verdict = 'over', reason = 'r' where id = $1", [r.id]))
    const after = await one('select kcal, meal_slot from meal_logs where id = $1', [r.id])
    eq(after.kcal, 520, 'kcal after the refused edits')
    eq(after.meal_slot, 'dinner', 'slot is still the owner\'s to set')
    // An unsealed one ('auto', from the old flow) may only be accepted.
    const old = await asOwner(() => logDiet('db-test-photo-auto', { meal_slot: 'lunch', source: 'photo', status: 'auto' }, [{ name: 'Beans', grams: 200, kcal: 230 }]))
    assert(await refused("update meal_logs set status = 'edited' where id = $1", [old.id]), 'owner set an auto photo meal to edited')
    await asOwner(() => client.query("update meal_logs set status = 'confirmed' where id = $1", [old.id]))
    // A meal typed in is unaffected.
    const typed = await asOwner(() => logDiet('db-test-typed-free', { meal_slot: 'lunch', source: 'text' }, [{ name: 'Bread', grams: 100, kcal: 265 }]))
    await asOwner(() => client.query('delete from meal_logs where id = $1', [typed.id]))
    // The service role may still remove it (cleanup, the table editor's equivalent).
    await client.query('set role service_role')
    try {
      await client.query('delete from meal_logs where id = any($1)', [[r.id, old.id]])
    } finally {
      await client.query('reset role')
    }
  })

  await check('a second account sees no Diet rows, through the tables or the views (048)', async () => {
    const other = '33333333-3333-4333-8333-333333333333'
    await client.query('insert into auth.users (id, email) values ($1, $2)', [other, 'diet-stranger@example.test'])
    await client.query('set role authenticated')
    await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: other, role: 'authenticated' })])
    try {
      for (const t of ['meal_logs', 'meal_items', 'foods', 'recipes', 'saved_meals', 'diet_settings', 'pantry_items', 'pantry_events', 'meal_estimates', 'diet_daily_totals', 'diet_7day_average']) {
        const seen = await one(`select count(*)::int as n from ${t}`)
        eq(seen.n, 0, `${t} rows visible to a stranger`)
      }
      // And the stranger cannot price an item off the owner's foods: the
      // food is invisible, so the item keeps only what was sent.
      const ownerFood = '00000000-0000-4000-8000-000000000000'
      const r = await logDiet('db-test-stranger-1', { meal_slot: 'lunch' }, [{ food_id: ownerFood, name: 'x', grams: 100, kcal: 5 }])
      eq(r.kcal, 5, 'stranger meal kcal')
      // Nor replace the owner's items (052): the owner's meal is invisible.
      const ownerMeal = (await client.query("select id from meal_logs limit 1")).rows[0]
      eq(ownerMeal?.id ?? null, (await one("select id from meal_logs where client_id = 'db-test-stranger-1'")).id, 'the only meal a stranger sees is their own')
      const photo = await one("select count(*)::int as n from storage.objects where bucket_id = 'meal-photos'")
      eq(photo.n, 0, "the owner's photos visible to a stranger")
    } finally {
      await client.query('reset role')
      await client.query("select set_config('request.jwt.claims', $1, false)", [CLAIMS])
      await client.query('delete from meal_logs where user_id = $1', [other])
      await client.query('delete from auth.users where id = $1', [other])
    }
  })

  // The learn function writes with the owner's own token and upserts on
  // (user_id, topic_key), so asking again refreshes one row.
  await check('learning_topics keeps one row per topic for the owner and none for a stranger (059)', async () => {
    const put = (topic, key, source = 'nvidia') =>
      client.query(
        `insert into learning_topics (topic, topic_key, explanation, videos, explanation_source, video_source, model)
         values ($1, $2, '{"title": "t"}', '{"source": "search", "items": []}', $3, 'search', 'm')
         on conflict (user_id, topic_key) do update
           set topic = excluded.topic, explanation = excluded.explanation, videos = excluded.videos,
               explanation_source = excluded.explanation_source, video_source = excluded.video_source,
               model = excluded.model, created_at = now()
         returning user_id`,
        [topic, key, source],
      )
    await asOwner(async () => {
      eq((await put('KV cache', 'kv cache')).rows[0].user_id, OWNER, 'user_id from auth.uid()')
      await put('kv  cache', 'kv cache', 'claude')
      const rows = await q("select topic, explanation_source from learning_topics where topic_key = 'kv cache'")
      eq(rows.length, 1, 'rows for one topic')
      eq(rows[0].explanation_source, 'claude', 'the second answer replaced the first')
      let refused = false
      try {
        await put('x', 'x')
      } catch {
        refused = true
      }
      assert(refused, 'a one-character topic was accepted')
    })
    const other = '44444444-4444-4444-8444-444444444444'
    await client.query('insert into auth.users (id, email) values ($1, $2)', [other, 'learn-stranger@example.test'])
    await client.query('set role authenticated')
    await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: other, role: 'authenticated' })])
    try {
      eq((await one('select count(*)::int as n from learning_topics')).n, 0, 'learning_topics rows visible to a stranger')
      let blocked = false
      try {
        await client.query("insert into learning_topics (user_id, topic, topic_key, explanation, explanation_source, video_source) values ($1, 'kv cache', 'kv cache', '{}', 'nvidia', 'search')", [OWNER])
      } catch {
        blocked = true
      }
      assert(blocked, "a stranger wrote a row as the owner")
    } finally {
      await client.query('reset role')
      await client.query("select set_config('request.jwt.claims', $1, false)", [CLAIMS])
      await client.query('delete from learning_topics')
      await client.query('delete from auth.users where id = $1', [other])
    }
  })

  // 060: the learn function stores 'gemini' when Gemini found the videos and
  // YouTube's oEmbed confirmed them; anything else is still refused.
  await check('learning_topics takes a gemini video_source and still refuses an unknown one (060)', async () => {
    const put = (key, videoSource) =>
      client.query(
        `insert into learning_topics (topic, topic_key, explanation, videos, explanation_source, video_source, model)
         values ($1, $1, '{"title": "t"}', '{"source": "gemini", "items": []}', 'claude', $2, 'claude-haiku-5-5')`,
        [key, videoSource],
      )
    try {
      await asOwner(async () => {
        await put('gemini probe', 'gemini')
        eq((await one("select video_source from learning_topics where topic_key = 'gemini probe'")).video_source, 'gemini', 'video_source')
        let refused = false
        try {
          await put('made up probe', 'a model that made it up')
        } catch {
          refused = true
        }
        assert(refused, 'an unknown video_source was accepted')
      })
    } finally {
      await client.query('delete from learning_topics')
    }
  })

  await check('a second account cannot read or write the owner rows through RLS', async () => {
    const other = '22222222-2222-4222-8222-222222222222'
    await client.query('insert into auth.users (id, email) values ($1, $2)', [other, 'stranger@example.test'])
    await client.query("set role authenticated")
    await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: other, role: 'authenticated' })])
    try {
      const seen = await one('select count(*)::int as n from transactions')
      eq(seen.n, 0, 'rows visible to a stranger')
      const w = await one('select count(*)::int as n from wallets')
      eq(w.n, 0, 'wallets visible to a stranger')
      let blocked = false
      try {
        await client.query("update wallets set balance = 0")
        const still = await q('select 1 from wallets')
        blocked = still.length === 0
      } catch {
        blocked = true
      }
      assert(blocked, 'stranger could update wallets')
    } finally {
      await client.query('reset role')
      await client.query("select set_config('request.jwt.claims', $1, false)", [CLAIMS])
      await client.query('delete from auth.users where id = $1', [other])
    }
  })
}

// ───────────────────────────────────────────────────────────────
// 2b. The migrator (scripts/migrate.mjs) against its own scratch databases
// ───────────────────────────────────────────────────────────────

/**
 * A copy of the migrations folder, files numbered up to `upTo`, plus extra
 * files written for the test. The real folder is never touched.
 */
function scratchFolder(upTo, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jare-migrate-'))
  for (const f of readdirSync(MIGRATIONS).filter((n) => /^\d{3}_.*\.sql$/.test(n) && Number(n.slice(0, 3)) <= upTo)) {
    copyFileSync(join(MIGRATIONS, f), join(dir, f))
  }
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(dir, name), text)
  return dir
}

const LATER = {
  '057_probe_later.sql': 'create or replace function jare_probe_057() returns int language sql as $$ select 57 $$;\n',
  '058_probe_table.sql': 'create table if not exists probe_058 (id int primary key);\n',
}

async function runMigratorChecks() {
  const quiet = () => {}
  const lines = []
  const keep = (line) => lines.push(line)
  const liveName = `${TEST_DB}_ledger`
  const freshName = `${TEST_DB}_fresh`

  // A database brought up to date by hand through 055, like the live one,
  // with no ledger.
  await recreateDatabase(liveName)
  const live = new Client(testConfig(liveName))
  await live.connect()
  const lq = async (sql, params = []) => (await live.query(sql, params)).rows
  const dir = scratchFolder(56, LATER)
  try {
    await applyAll(live, { upTo: 55 })

    await check('migrator: status before the ledger exists says so, and apply refuses', async () => {
      const { status: s } = await migrate.status(live, { dir, log: quiet })
      eq(s.installed, false, 'installed')
      const r = await migrate.apply(live, { dir, log: keep, record: false })
      assert(r.refused && /baseline/.test(r.refused), `apply was not refused: ${JSON.stringify(r)}`)
      eq(r.applied.length, 0, 'files run on an empty ledger')
      eq((await lq("select to_regclass('public.jare_migrations') is null as gone"))[0].gone, true, 'a refused apply installed the ledger')
    })

    await check('migrator: an empty --baseline is refused; a dry run writes nothing', async () => {
      let refused = false
      try {
        await migrate.baseline(live, '', { dir, log: quiet })
      } catch (err) {
        refused = /explicit list/.test(err.message)
      }
      assert(refused, 'empty baseline accepted')
      await migrate.baseline(live, 'all-through-055', { dir, dryRun: true, log: quiet })
      eq((await lq("select to_regclass('public.jare_migrations') is null as gone"))[0].gone, true, 'a dry run installed the ledger')
    })

    await check('migrator: baseline all-through-055 installs the ledger and marks 001-055 without running them', async () => {
      const before = (await lq("select count(*)::int as n from pg_proc where proname = 'log_manual_transaction'"))[0].n
      const r = await migrate.baseline(live, 'all-through-055', { dir, log: quiet })
      const repoThrough55 = readdirSync(dir).filter((n) => /^\d{3}_.*\.sql$/.test(n) && Number(n.slice(0, 3)) <= 55).length
      eq(r.marked.length, repoThrough55, 'files marked')
      const rows = await lq('select filename, applied_by, checksum from jare_migrations order by filename')
      eq(rows.find((x) => x.filename === '056_migration_ledger.sql')?.applied_by, 'migrate.mjs', '056 recorded as run')
      assert(rows.every((x) => x.checksum && /^[0-9a-f]{64}$/.test(x.checksum)), 'a row without a checksum')
      eq(rows.filter((x) => x.applied_by === 'baseline').length, repoThrough55, 'baseline rows')
      // 002 re-run would add a second log_manual_transaction (README).
      eq((await lq("select count(*)::int as n from pg_proc where proname = 'log_manual_transaction'"))[0].n, before, 'log_manual_transaction overloads')
    })

    await check('migrator: after the baseline only the later files are pending, and apply runs just those', async () => {
      const { status: s } = await migrate.status(live, { dir, log: quiet })
      eq(s.pending.join(','), '057_probe_later.sql,058_probe_table.sql', 'pending')
      const r = await migrate.apply(live, { dir, log: quiet })
      eq(r.ok, true, 'ok')
      eq(r.applied.join(','), '057_probe_later.sql,058_probe_table.sql', 'applied')
      eq((await lq('select jare_probe_057() as n'))[0].n, 57, '057 ran')
      const after = await migrate.status(live, { dir, log: quiet })
      eq(after.status.pending.length, 0, 'pending after apply')
      eq((await lq("select applied_by from jare_migrations where filename = '057_probe_later.sql'"))[0].applied_by, 'migrate.mjs', 'applied_by')
      const again = await migrate.apply(live, { dir, log: quiet })
      eq(again.applied.length, 0, 'a second apply ran something')
      const run = (await lq("select ok, summary from sync_runs where job = 'migrate' order by finished_at desc limit 1"))[0]
      assert(run && run.ok === true && /2 applied/.test(run.summary), `sync_runs note: ${JSON.stringify(run)}`)
    })

    await check('migrator: the app reads the applied filenames through jare_schema_version(), anon cannot', async () => {
      await live.query('set role authenticated')
      try {
        const v = (await lq('select jare_schema_version() as v'))[0].v
        assert(Array.isArray(v) && v.includes('057_probe_later.sql') && v.includes('056_migration_ledger.sql') && v.some((f) => f.startsWith('001_')), `version: ${v.slice(0, 3)}`)
        let blocked = false
        try {
          await lq('select count(*) from jare_migrations')
        } catch {
          blocked = true
        }
        assert(blocked, 'authenticated read jare_migrations directly')
      } finally {
        await live.query('reset role')
      }
      await live.query('set role anon')
      let anonBlocked = false
      try {
        await lq('select jare_schema_version()')
      } catch {
        anonBlocked = true
      } finally {
        await live.query('reset role')
      }
      assert(anonBlocked, 'anon executed jare_schema_version()')
    })

    await check('migrator: a file at or below the baseline missing from the ledger is held, never re-run, unless forced', async () => {
      const victim = readdirSync(dir).find((n) => n.startsWith('009_'))
      await live.query('delete from jare_migrations where filename = $1', [victim])
      const { status: s } = await migrate.status(live, { dir, log: quiet })
      eq(s.belowBaseline.join(','), victim, 'held')
      const r = await migrate.apply(live, { dir, log: quiet, record: false })
      eq(r.ok, false, 'a held file reads as not ok')
      eq(r.applied.length, 0, 'ran a held file')
      const forced = await migrate.apply(live, { dir, dryRun: true, force: [victim], log: quiet })
      eq(forced.planned.join(','), victim, 'forced dry run plan')
      await migrate.baseline(live, victim.slice(0, 3), { dir, log: quiet })
    })

    await check('migrator: a row pasted by hand without a checksum takes the file\'s on the next real run', async () => {
      await live.query("update jare_migrations set checksum = null, applied_by = 'hand' where filename = '056_migration_ledger.sql'")
      eq((await migrate.status(live, { dir, log: quiet })).status.unchecked.join(','), '056_migration_ledger.sql', 'unchecked')
      await migrate.apply(live, { dir, dryRun: true, log: quiet })
      eq((await lq("select checksum from jare_migrations where filename = '056_migration_ledger.sql'"))[0].checksum, null, 'a dry run wrote a checksum')
      await migrate.apply(live, { dir, log: quiet, record: false })
      const after = (await migrate.status(live, { dir, log: quiet })).status
      eq(after.unchecked.length + after.drift.length, 0, 'unchecked or drift after adopting')
    })

    await check('migrator: a file edited after it was applied is reported as drift and not re-run', async () => {
      writeFileSync(join(dir, '057_probe_later.sql'), `${LATER['057_probe_later.sql']}-- edited later\n`)
      const { status: s, lines: out } = await migrate.status(live, { dir, log: quiet })
      eq(s.drift.join(','), '057_probe_later.sql', 'drift')
      assert(out.some((l) => /drift/.test(l) && l.includes('057_probe_later.sql')), `status lines: ${out.join(' | ')}`)
      const r = await migrate.apply(live, { dir, log: quiet, record: false })
      eq(r.applied.length, 0, 'drifted file re-run')
    })

    await check('migrator: a failing file rolls back alone and the run stops there', async () => {
      writeFileSync(join(dir, '059_probe_ok.sql'), 'create table probe_059 (id int);\n')
      writeFileSync(join(dir, '060_probe_bad.sql'), "create table probe_060 (id int);\nselect 1 / 0;\n")
      writeFileSync(join(dir, '061_probe_after.sql'), 'create table probe_061 (id int);\n')
      const r = await migrate.apply(live, { dir, log: keep })
      eq(r.ok, false, 'ok')
      eq(r.applied.join(','), '059_probe_ok.sql', 'applied before the failure')
      eq(r.failed, '060_probe_bad.sql', 'failed')
      const t = (await lq("select to_regclass('probe_059') is not null as a, to_regclass('probe_060') is not null as b, to_regclass('probe_061') is not null as c"))[0]
      eq(t.a, true, '059 kept')
      eq(t.b, false, "060's table survived its own failure")
      eq(t.c, false, '061 attempted after a failure')
      const recorded = (await lq("select array_agg(filename order by filename) as f from jare_migrations where filename like '06%'"))[0].f || []
      eq(recorded.join(','), '', 'ledger rows for 060/061')
      const run = (await lq("select ok, summary from sync_runs where job = 'migrate' order by finished_at desc limit 1"))[0]
      assert(run && run.ok === false && /060_probe_bad\.sql failed/.test(run.summary), `sync_runs note: ${JSON.stringify(run)}`)
      assert(lines.some((l) => /060_probe_bad\.sql: division by zero/.test(l)), 'the failure names the file and the error')
    })

    await check('migrator: the CLI reports status without printing the connection string or password', async () => {
      const url = cliUrl(liveName)
      const res = spawnSync(process.execPath, [join(ROOT, 'scripts', 'migrate.mjs'), '--status'], {
        env: { ...process.env, DATABASE_URL: url, PGSSLMODE: 'disable' },
        encoding: 'utf8',
      })
      eq(res.status, 0, `exit status (stderr: ${res.stderr.trim()})`)
      const out = res.stdout + res.stderr
      assert(/applied, \d+ pending/.test(out), `status output: ${out}`)
      const pass = new URL(url).password
      if (pass) assert(!out.includes(pass), 'printed the password')
      assert(!out.includes(url), 'printed the URL')
      const none = spawnSync(process.execPath, [join(ROOT, 'scripts', 'migrate.mjs'), '--status'], { env: { ...process.env, DATABASE_URL: '' }, encoding: 'utf8' })
      eq(none.status, 1, 'exit status without DATABASE_URL')
    })
  } finally {
    await live.end()
    rmSync(dir, { recursive: true, force: true })
  }

  // A brand-new project: every file from empty, in the fresh-project order.
  await recreateDatabase(freshName)
  const fresh = new Client(testConfig(freshName))
  await fresh.connect()
  const freshDir = scratchFolder(999)
  try {
    await applyFile(fresh, 'supabase-stubs.sql', join(ROOT, 'tests', 'sql'))
    await signIn(fresh)
    await check('migrator: --fresh applies every file from empty, then status shows nothing pending', async () => {
      const r = await migrate.apply(fresh, { dir: freshDir, fresh: true, log: keep, record: false })
      assert(r.ok, `fresh apply failed at ${r.failed}: ${lines.slice(-3).join(' | ')}`)
      const total = readdirSync(freshDir).filter((n) => /^\d{3}_.*\.sql$/.test(n)).length
      eq(r.applied.length + 1, total, 'files applied (plus the ledger, installed first)')
      eq(r.applied[0].slice(0, 3), '013', 'first file')
      const { status: s } = await migrate.status(fresh, { dir: freshDir, log: quiet })
      eq(s.pending.length, 0, 'pending')
      eq(s.drift.length + s.unknown.length + s.unchecked.length, 0, 'drift, unknown or unchecked')
      const again = await migrate.apply(fresh, { dir: freshDir, fresh: true, log: quiet, record: false })
      assert(/new project/.test(again.refused || ''), '--fresh on a recorded ledger was not refused')
    })
  } finally {
    await fresh.end()
    rmSync(freshDir, { recursive: true, force: true })
  }
}

/** A URL for the CLI, from DATABASE_URL or the PG* variables. */
function cliUrl(name) {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL)
    url.pathname = `/${name}`
    return url.toString()
  }
  const user = encodeURIComponent(process.env.PGUSER || 'postgres')
  const pass = process.env.PGPASSWORD ? `:${encodeURIComponent(process.env.PGPASSWORD)}` : ''
  const host = process.env.PGHOST || 'localhost'
  const port = process.env.PGPORT || '5432'
  return `postgres://${user}${pass}@${host}:${port}/${name}`
}

// ───────────────────────────────────────────────────────────────
// 3. Run
// ───────────────────────────────────────────────────────────────

async function main() {
  console.log(`Migration harness on database ${TEST_DB}`)
  await recreateDatabase()
  client = new Client(testConfig())
  await client.connect()
  try {
    const count = await applyAll(client)
    console.log(`   ${count} migrations applied in the fresh-project order (013, 001-012, account, 014+)`)
    results.push({ name: 'every migration applies', ok: true })
    await runChecks()
  } finally {
    await client.end()
  }
  await runMigratorChecks()
  const failed = results.filter((r) => !r.ok)
  console.log('─'.repeat(64))
  console.log(`${results.length - failed.length} passed, ${failed.length} failed`)
  if (failed.length > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(`${err?.message || err}`)
  process.exit(1)
})
