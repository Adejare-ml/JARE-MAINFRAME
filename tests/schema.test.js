import { describe, it, expect, beforeEach } from 'vitest'
import {
  GATED_COLUMNS,
  isMissingColumnError,
  isMissingTableError,
  setSchemaCapabilities,
  resetSchemaCapabilities,
  hasColumn,
  pendingMigrations,
  probeSchema,
  probeLedger,
  behindFromLedger,
  behindText,
  migrationName,
  ledgerInUse,
  setLedgerBehind,
  LEDGER_FILE,
} from '../src/lib/schema.js'
import { MIGRATION_FILES } from '../src/lib/migrationFiles.js'
import {
  transactionListColumns,
  transactionSummaryColumns,
  excludeVoided,
  excludeDrafts,
  GATED_LIST_COLUMNS,
} from '../src/lib/queries.js'

beforeEach(() => resetSchemaCapabilities())

describe('isMissingColumnError', () => {
  it('recognises the exact error that took production down', () => {
    // Verbatim from the live app: "column transactions.explanation does not exist"
    expect(
      isMissingColumnError({
        code: '42703',
        message: 'column transactions.explanation does not exist',
      }),
    ).toBe(true)
  })

  it('recognises the write-side variant', () => {
    // PostgREST reports a missing column on insert/update as PGRST204 rather
    // than a Postgres code, so matching only 42703 would let every sync insert
    // fail unhandled.
    expect(isMissingColumnError({ code: 'PGRST204' })).toBe(true)
  })

  it('matches on message alone when no code is present', () => {
    expect(isMissingColumnError({ message: 'column "voided" does not exist' })).toBe(true)
  })

  it('does not claim a missing function is a missing column', () => {
    // The two take different recovery paths, so conflating them sends the app
    // down a fallback built for the wrong problem.
    expect(
      isMissingColumnError({
        code: 'PGRST202',
        message: 'Could not find the function public.correct_transaction in the schema cache',
      }),
    ).toBe(false)
  })

  it('does not swallow unrelated failures', () => {
    // If a permission error or a dropped connection were read as "column
    // missing", the app would silently narrow every query for the session and
    // quietly show less data than exists.
    expect(isMissingColumnError({ code: '42501', message: 'permission denied' })).toBe(false)
    expect(isMissingColumnError({ message: 'Failed to fetch' })).toBe(false)
    expect(isMissingColumnError({ code: '42P01', message: 'relation "debts" does not exist' })).toBe(false)
    expect(isMissingColumnError(null)).toBe(false)
  })
})

describe('capability store', () => {
  it('treats everything as present before a probe runs', () => {
    expect(hasColumn('transactions.explanation')).toBe(true)
    expect(pendingMigrations()).toEqual([])
  })

  it('maps a missing column to the file that creates it', () => {
    setSchemaCapabilities(['transactions.explanation'])
    expect(hasColumn('transactions.explanation')).toBe(false)
    expect(pendingMigrations()).toEqual(['005_llm_categorization.sql'])
  })

  it('lists each migration once even when it owns several columns', () => {
    setSchemaCapabilities(Object.keys(GATED_COLUMNS))
    expect(pendingMigrations()).toEqual([...new Set(Object.values(GATED_COLUMNS))].sort())
  })
})

describe('gated column lists', () => {
  it('asks for explanation when the database has it', () => {
    expect(transactionListColumns()).toContain('explanation')
  })

  it('omits explanation when it is missing -- this is the outage fix', () => {
    setSchemaCapabilities(['transactions.explanation'])
    const columns = transactionListColumns()
    expect(columns).not.toContain('explanation')
    // Everything else must survive: dropping the whole list would be a
    // different way of showing nothing.
    for (const required of ['id', 'type', 'amount', 'category', 'transaction_date', 'reviewed']) {
      expect(columns).toContain(required)
    }
  })

  it('never selects raw_email, gated or not', () => {
    setSchemaCapabilities(['transactions.explanation'])
    expect(transactionListColumns()).not.toContain('raw_email')
    expect(transactionSummaryColumns()).not.toContain('raw_email')
  })

  it('leaves the summary list alone -- it names no gated column', () => {
    const before = transactionSummaryColumns()
    setSchemaCapabilities(['transactions.explanation'])
    expect(transactionSummaryColumns()).toBe(before)
  })

  it('emits a comma-separated list PostgREST can parse', () => {
    setSchemaCapabilities(['transactions.explanation'])
    // No leading, trailing or doubled commas from filtering something out.
    expect(transactionListColumns()).not.toMatch(/^,|,$|,\s*,/)
  })

  it('asks for debt_id only once 029 has run', () => {
    expect(transactionListColumns()).toContain('debt_id')
    setSchemaCapabilities(['transactions.debt_id'])
    expect(transactionListColumns()).not.toContain('debt_id')
    expect(transactionListColumns()).toContain('want_or_need')
  })
})

describe('a missing table, not just a missing column', () => {
  it('recognises both the Postgres and the PostgREST spelling', () => {
    expect(isMissingTableError({ code: '42P01' })).toBe(true)
    expect(isMissingTableError({ code: 'PGRST205' })).toBe(true)
    expect(isMissingTableError({ message: 'relation "day_briefs" does not exist' })).toBe(true)
    expect(isMissingTableError({ message: "Could not find the table 'public.day_briefs'" })).toBe(true)
  })

  it('does not confuse it with a missing column', () => {
    // They need different handling: a missing column is narrowed down one at a
    // time, a missing table takes every gated column on it at once.
    expect(isMissingTableError({ code: '42703' })).toBe(false)
    expect(isMissingColumnError({ code: '42P01' })).toBe(false)
    expect(isMissingTableError(null)).toBe(false)
  })

  it('marks every gated column on an absent table as absent', async () => {
    // Until 012 the probe logged "failed for another reason" and moved on,
    // which was survivable only while every gated column lived on a table that
    // already existed. Left alone, `hasColumn` would answer true for a table
    // that is not there and the banner would never name the file to run.
    resetSchemaCapabilities()
    const client = {
      from: (table) => ({
        select: () => ({
          limit: async () =>
            table === 'day_briefs'
              ? { error: { code: '42P01', message: 'relation "day_briefs" does not exist' } }
              : { data: [], error: null },
        }),
      }),
    }

    const absent = await probeSchema(client)
    expect(absent).toContain('day_briefs.brief_date')
    expect(absent).toContain('day_briefs.free_minutes')
    expect(pendingMigrations()).toContain('012_day_brief.sql')
    expect(hasColumn('day_briefs.brief_date')).toBe(false)
  })
})

describe('the registry stays honest', () => {
  it('names a real migration file for every gated column', () => {
    for (const [key, file] of Object.entries(GATED_COLUMNS)) {
      expect(key).toMatch(/^\w+\.\w+$/)
      expect(file).toMatch(/^\d{3}_[\w]+\.sql$/)
    }
  })

  // The guard that matters. queries.js decides which columns to drop;
  // schema.js decides which ones the startup probe asks about. A column in the
  // first and not the second is silently inert -- never probed, hasColumn
  // always true, so the query goes out naming a column that may not exist and
  // the page dies exactly as it did before. This drifted once, with `voided`,
  // and was caught by reading rather than by a failing test.
  it('probes every column the query builder is willing to drop', () => {
    for (const key of Object.values(GATED_LIST_COLUMNS)) {
      expect(Object.keys(GATED_COLUMNS)).toContain(key)
    }
  })
})

describe('excludeDrafts respects the probe', () => {
  function fakeGoalQuery() {
    const calls = []
    const builder = new Proxy({}, {
      get: (_t, prop) => (prop === 'calls' ? calls : (...args) => {
        calls.push({ method: prop, args })
        return builder
      }),
    })
    return builder
  }

  // setSchemaCapabilities takes the columns that are MISSING, so an empty list
  // is a fully migrated database.
  it('filters to active plans once migration 011 has run', () => {
    setSchemaCapabilities([])
    const q = excludeDrafts(fakeGoalQuery())
    expect(q.calls).toEqual([{ method: 'eq', args: ['plan_status', 'active'] }])
  })

  it('adds nothing before 011, when nothing can be a draft', () => {
    // Naming a column the database does not have is the 42703 that took Daily
    // HQ, Budget and the Ledger down together.
    setSchemaCapabilities(['goals.plan_status'])
    expect(excludeDrafts(fakeGoalQuery()).calls).toEqual([])
  })

  it('is what keeps a proposal off the screens', () => {
    // The planner writes drafts into `goals` while nobody is watching. "Drafted,
    // not applied" is not a property of that script -- a script can be re-run,
    // edited or misconfigured -- it is a property of every read, and this is the
    // read. If this ever silently stops filtering, a model's suggestion appears
    // on Daily HQ as a task you agreed to.
    setSchemaCapabilities([])
    const q = excludeDrafts(fakeGoalQuery())
    expect(q.calls[0].args[1]).toBe('active')
  })
})

describe('excludeVoided respects the probe', () => {
  function fakeQuery() {
    const calls = []
    const builder = new Proxy({}, {
      get: (_t, prop) => (prop === 'calls' ? calls : (...args) => {
        calls.push({ method: prop, args })
        return builder
      }),
    })
    return builder
  }

  it('filters on voided when migration 006 has run', () => {
    const q = fakeQuery()
    excludeVoided(q)
    expect(q.calls).toEqual([{ method: 'eq', args: ['voided', false] }])
  })

  it('is a no-op when the column is missing', () => {
    // Otherwise every list and total on three pages 42703s -- the same failure
    // as the original outage, arriving through migration 006 instead of 005.
    setSchemaCapabilities(['transactions.voided'])
    const q = fakeQuery()
    expect(excludeVoided(q)).toBe(q)
    expect(q.calls).toEqual([])
  })

  it('drops voided from the summary list when it is missing', () => {
    setSchemaCapabilities(['transactions.voided'])
    expect(transactionSummaryColumns()).not.toContain('voided')
    expect(transactionSummaryColumns()).toContain('amount')
  })

  it('names 006 in the banner when voided is missing', () => {
    setSchemaCapabilities(['transactions.voided'])
    expect(pendingMigrations()).toEqual(['006_transaction_void.sql'])
  })
})

describe('probeSchema', () => {
  /** A client whose `transactions`/`goals` selects fail for the named columns. */
  function fakeClient(missingColumns, { requests } = { requests: [] }) {
    return {
      from(table) {
        return {
          select(columns) {
            return {
              limit() {
                requests.push(`${table}.${columns}`)
                const asked = columns.split(',').map((c) => c.trim())
                const bad = asked.find((c) => missingColumns.includes(`${table}.${c}`))
                return Promise.resolve(
                  bad
                    ? { error: { code: '42703', message: `column ${table}.${bad} does not exist` } }
                    : { data: [], error: null },
                )
              },
            }
          },
        }
      },
    }
  }

  it('reports nothing missing when the database is up to date', async () => {
    const requests = []
    expect(await probeSchema(fakeClient([], { requests }))).toEqual([])
    expect(hasColumn('transactions.explanation')).toBe(true)
    // One request per table, no per-column follow-up. This is the common case
    // and it must stay cheap.
    //
    // Asserted against the registry rather than a literal, so adding a gated
    // column to an existing table cannot break this test and adding a whole new
    // table cannot silently multiply the requests without anyone noticing.
    const tables = new Set(Object.keys(GATED_COLUMNS).map((key) => key.split('.')[0]))
    expect(requests).toHaveLength(tables.size)
  })

  it('narrows to the exact missing column', async () => {
    const missing = await probeSchema(fakeClient(['transactions.explanation']))
    expect(missing).toEqual(['transactions.explanation'])
    expect(hasColumn('transactions.explanation')).toBe(false)
    expect(hasColumn('goals.slot')).toBe(true)
    expect(pendingMigrations()).toEqual(['005_llm_categorization.sql'])
  })

  it('assumes present when the probe fails for an unrelated reason', async () => {
    // A 500 or a dropped connection must not silently narrow every query for
    // the rest of the session -- that would show less data than exists and
    // never say why.
    const brokenClient = {
      from: () => ({
        select: () => ({
          limit: () => Promise.resolve({ error: { code: '500', message: 'Internal Server Error' } }),
        }),
      }),
    }
    expect(await probeSchema(brokenClient)).toEqual([])
    expect(hasColumn('transactions.explanation')).toBe(true)
  })
})

describe('the migration ledger (056)', () => {
  const BUILT = ['001_a.sql', '046_payee_aware_manual_match.sql', '047_reconcile_carry.sql', LEDGER_FILE, '057_net_position.sql']
  const upTo056 = BUILT.slice(0, 4)

  it('names the files the build has and the ledger does not, function-only ones included', () => {
    expect(behindFromLedger(upTo056, BUILT)).toEqual(['057_net_position.sql'])
    expect(behindFromLedger(['001_a.sql', LEDGER_FILE], BUILT)).toEqual(['046_payee_aware_manual_match.sql', '047_reconcile_carry.sql', '057_net_position.sql'])
    expect(behindFromLedger(BUILT, BUILT)).toEqual([])
  })

  it('cannot say anything while the ledger records only itself (056 pasted, not yet baselined)', () => {
    expect(behindFromLedger([LEDGER_FILE], BUILT)).toBeNull()
    expect(behindFromLedger([], BUILT)).toBeNull()
    expect(behindFromLedger(null, BUILT)).toBeNull()
    expect(behindFromLedger({ files: [] }, BUILT)).toBeNull()
  })

  it('ignores files the database has and this build does not (an older deploy)', () => {
    expect(behindFromLedger([...BUILT, '058_later.sql'], BUILT)).toEqual([])
  })

  it('compares with the build\'s own list by default', () => {
    expect(behindFromLedger(MIGRATION_FILES)).toEqual([])
    expect(behindFromLedger(MIGRATION_FILES.slice(0, -1))).toEqual([MIGRATION_FILES.at(-1)])
  })

  it('says it in plain words', () => {
    expect(behindText([])).toBeNull()
    expect(behindText(['057_net_position.sql'])).toBe('Database behind: 057_net_position')
    expect(behindText(['046_a.sql', '047_b.sql'])).toBe('Database behind: 046_a, 047_b')
    expect(behindText(['1.sql', '2.sql', '3.sql', '4.sql', '5.sql'])).toBe('Database behind: 1, 2, 3 and 2 more')
    expect(migrationName('057_net_position.sql')).toBe('057_net_position')
  })

  it('adds the ledger\'s answer to the column check', () => {
    setSchemaCapabilities(['transactions.explanation'])
    setLedgerBehind(['057_net_position.sql'])
    expect(ledgerInUse()).toBe(true)
    expect(pendingMigrations()).toEqual(['005_llm_categorization.sql', '057_net_position.sql'])
    resetSchemaCapabilities()
    expect(ledgerInUse()).toBe(false)
    expect(pendingMigrations()).toEqual([])
  })

  const tablesOk = {
    from: () => ({ select: () => ({ limit: async () => ({ data: [], error: null }) }) }),
  }

  it('probeSchema reads jare_schema_version() and reports a function-only migration', async () => {
    const calls = []
    const client = {
      ...tablesOk,
      rpc: async (name) => {
        calls.push(name)
        return { data: MIGRATION_FILES.filter((f) => f !== '047_reconcile_carry.sql'), error: null }
      },
    }
    expect(await probeSchema(client)).toEqual([])
    expect(calls).toEqual(['jare_schema_version'])
    expect(ledgerInUse()).toBe(true)
    expect(pendingMigrations()).toEqual(['047_reconcile_carry.sql'])
    expect(behindText(pendingMigrations())).toBe('Database behind: 047_reconcile_carry')
  })

  it('falls back to the column check silently before 056 exists', async () => {
    const warn = console.warn
    const warned = []
    console.warn = (...args) => warned.push(args.join(' '))
    try {
      const client = {
        ...tablesOk,
        rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.jare_schema_version without parameters in the schema cache' } }),
      }
      expect(await probeSchema(client)).toEqual([])
      expect(ledgerInUse()).toBe(false)
      expect(pendingMigrations()).toEqual([])
      expect(warned).toEqual([])
    } finally {
      console.warn = warn
    }
  })

  it('never throws, and treats any other failure as "cannot say"', async () => {
    const warn = console.warn
    console.warn = () => {}
    try {
      expect(await probeLedger({ rpc: async () => { throw new Error('offline') } })).toBeNull()
      expect(await probeLedger({ rpc: async () => ({ data: null, error: { code: '500', message: 'boom' } }) })).toBeNull()
      expect(await probeLedger({})).toBeNull()
    } finally {
      console.warn = warn
    }
  })
})
