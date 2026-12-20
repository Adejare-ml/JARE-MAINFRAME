import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import {
  LEDGER_FILE,
  BASELINE_BY,
  checksum,
  fileNumber,
  freshOrder,
  parseBaselineSpec,
  computeStatus,
  planApply,
  planBaseline,
  formatStatus,
  listFiles,
} from '../scripts/lib/migrations.mjs'

const REPO = ['001_a.sql', '002_b.sql', '009_c.sql', '013_base.sql', '046_d.sql', '047_e.sql', '055_f.sql', LEDGER_FILE, '057_g.sql']
const files = (names = REPO) => names.map((name) => ({ name, checksum: `sum-${name}` }))
const row = (filename, applied_by = 'migrate.mjs', sum = `sum-${filename}`) => ({ filename, checksum: sum, applied_by })
const baselined = (names) => names.map((n) => row(n, BASELINE_BY))

describe('fileNumber and checksum', () => {
  it('reads the leading number', () => {
    expect(fileNumber('046_payee_aware_manual_match.sql')).toBe(46)
    expect(Number.isNaN(fileNumber('README.md'))).toBe(true)
  })

  it('is stable across line endings and changes with the text', () => {
    expect(checksum('a\nb\n')).toBe(checksum('a\r\nb\r\n'))
    expect(checksum('a')).not.toBe(checksum('b'))
    expect(checksum('a')).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('freshOrder', () => {
  it('puts the 013 schema baseline first, the rest in filename order', () => {
    expect(freshOrder(['002_b.sql', '014_x.sql', '013_base.sql', '001_a.sql'])).toEqual(['013_base.sql', '001_a.sql', '002_b.sql', '014_x.sql'])
  })
})

describe('parseBaselineSpec', () => {
  it('reads all-through-NNN as every file up to and including it', () => {
    expect(parseBaselineSpec('all-through-055', REPO)).toEqual(['001_a.sql', '002_b.sql', '009_c.sql', '013_base.sql', '046_d.sql', '047_e.sql', '055_f.sql'])
    expect(parseBaselineSpec('through-002', REPO)).toEqual(['001_a.sql', '002_b.sql'])
  })

  it('reads a comma list of numbers, names with or without .sql', () => {
    expect(parseBaselineSpec('047, 046_d.sql,055_f', REPO)).toEqual(['046_d.sql', '047_e.sql', '055_f.sql'])
  })

  it('refuses an empty spec rather than reading it as nothing or everything', () => {
    expect(() => parseBaselineSpec('', REPO)).toThrow(/explicit list/)
    expect(() => parseBaselineSpec(undefined, REPO)).toThrow(/explicit list/)
    expect(() => parseBaselineSpec(' , ', REPO)).toThrow(/named no files/)
  })

  it('refuses a number or name the repository does not have', () => {
    expect(() => parseBaselineSpec('all-through-054', REPO)).toThrow(/no migration numbered 054/)
    expect(() => parseBaselineSpec('052b_diet_replace_items', REPO)).toThrow(/not a migration file/)
    expect(() => parseBaselineSpec('999', REPO)).toThrow(/matches 0 files/)
  })

  it('names exactly the files the owner baselines live today: 001 to 055 from the real folder', () => {
    const real = readdirSync('supabase/migrations')
    const picked = parseBaselineSpec('all-through-055', real)
    expect(fileNumber(picked[0])).toBe(1)
    expect(picked).toHaveLength(real.filter((f) => /^\d{3}_.*\.sql$/.test(f) && fileNumber(f) <= 55).length)
    expect(picked.every((f) => fileNumber(f) <= 55)).toBe(true)
    expect(picked).toContain('046_payee_aware_manual_match.sql')
    expect(picked).toContain('055_discovery_followups.sql')
    expect(picked).not.toContain(LEDGER_FILE)
  })
})

describe('computeStatus', () => {
  it('reports everything pending when the ledger table does not exist', () => {
    const s = computeStatus({ files: files(), ledger: null })
    expect(s.installed).toBe(false)
    expect(s.pending).toHaveLength(REPO.length)
    expect(s.empty).toBe(true)
    expect(formatStatus(s)[0]).toMatch(/not installed/)
  })

  it('after a baseline through 055 and the ledger itself, only later files are pending', () => {
    const ledger = [...baselined(REPO.slice(0, 7)), row(LEDGER_FILE)]
    const s = computeStatus({ files: files(), ledger })
    expect(s.pending).toEqual(['057_g.sql'])
    expect(s.baselinedThrough).toBe(55)
    expect(s.belowBaseline).toEqual([])
    expect(s.empty).toBe(false)
  })

  it('reports files the ledger knows and the repository does not', () => {
    const s = computeStatus({ files: files(), ledger: [row('052b_diet_replace_items.sql'), row('001_a.sql')] })
    expect(s.unknown).toEqual(['052b_diet_replace_items.sql'])
  })

  it('reports an applied file whose text changed since, and one recorded without a checksum', () => {
    const s = computeStatus({ files: files(), ledger: [row('001_a.sql', 'migrate.mjs', 'old'), row(LEDGER_FILE, 'hand', null)] })
    expect(s.drift).toEqual(['001_a.sql'])
    expect(s.unchecked).toEqual([LEDGER_FILE])
    const text = formatStatus(s).join('\n')
    expect(text).toMatch(/checksum drift.*001_a\.sql/)
    expect(text).toMatch(/without a checksum.*056_migration_ledger\.sql/)
  })

  it('holds a pending file at or below the highest baselined one', () => {
    const ledger = [...baselined(['001_a.sql', '009_c.sql', '013_base.sql', '046_d.sql', '055_f.sql']), row(LEDGER_FILE)]
    const s = computeStatus({ files: files(), ledger })
    expect(s.belowBaseline).toEqual(['002_b.sql', '047_e.sql'])
    expect(s.pending).toEqual(['002_b.sql', '047_e.sql', '057_g.sql'])
  })

  it('counts a ledger holding only its own row as empty', () => {
    expect(computeStatus({ files: files(), ledger: [row(LEDGER_FILE, 'hand', null)] }).empty).toBe(true)
    expect(computeStatus({ files: files(), ledger: [] }).empty).toBe(true)
  })
})

describe('planApply', () => {
  it('refuses on an empty or missing ledger, naming the baseline', () => {
    for (const ledger of [null, [], [row(LEDGER_FILE)]]) {
      const p = planApply(computeStatus({ files: files(), ledger }))
      expect(p.run).toEqual([])
      expect(p.refused).toMatch(/--baseline all-through-NNN/)
      expect(p.refused).toMatch(/002 and 009/)
    }
  })

  it('runs pending files in filename order', () => {
    const ledger = [...baselined(['001_a.sql', '002_b.sql', '009_c.sql', '013_base.sql', '046_d.sql'])]
    const p = planApply(computeStatus({ files: files(), ledger }))
    expect(p.refused).toBeNull()
    expect(p.run).toEqual(['047_e.sql', '055_f.sql', LEDGER_FILE, '057_g.sql'])
  })

  it('never runs a file at or below the baseline unless it is forced by name', () => {
    const ledger = [...baselined(['001_a.sql', '009_c.sql', '013_base.sql', '055_f.sql']), row(LEDGER_FILE)]
    const s = computeStatus({ files: files(), ledger })
    const p = planApply(s)
    expect(p.held).toEqual(['002_b.sql', '046_d.sql', '047_e.sql'])
    expect(p.run).toEqual(['057_g.sql'])
    const forced = planApply(s, { force: ['046_d.sql'] })
    expect(forced.run).toEqual(['046_d.sql', '057_g.sql'])
    expect(forced.held).toEqual(['002_b.sql', '047_e.sql'])
  })

  it('on a fresh project runs 013 first, and only while the ledger is empty', () => {
    const p = planApply(computeStatus({ files: files(), ledger: [row(LEDGER_FILE)] }), { fresh: true })
    expect(p.run[0]).toBe('013_base.sql')
    expect(p.run).toHaveLength(REPO.length - 1)
    const later = planApply(computeStatus({ files: files(), ledger: [row('013_base.sql')] }), { fresh: true })
    expect(later.refused).toMatch(/new project/)
  })
})

describe('planBaseline', () => {
  it('marks only what the ledger does not have', () => {
    const s = computeStatus({ files: files(), ledger: [row('001_a.sql')] })
    expect(planBaseline(s, ['001_a.sql', '002_b.sql'])).toEqual({ mark: ['002_b.sql'], already: ['001_a.sql'] })
  })
})

describe('listFiles', () => {
  it('shortens a long list', () => {
    expect(listFiles(['a', 'b', 'c'], 2)).toBe('a, b and 1 more')
    expect(listFiles(['a'])).toBe('a')
  })
})
