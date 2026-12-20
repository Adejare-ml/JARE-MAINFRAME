import { describe, it, expect } from 'vitest'
import { legacyFigures, changedFigures, noteSeen, markNoteSeen, NOTE_KEYS } from '../src/lib/moneyNote.js'
import { monthPosition } from '../src/lib/position.js'
import { wallets, transactions, goals, TODAY, BUDGET_TARGET, EXPECTED } from './fixtures/moneyFixture.js'

const input = { wallets, rows: transactions, goals, budgetTarget: BUDGET_TARGET, today: TODAY }

describe('legacyFigures', () => {
  it('reproduces what Daily HQ showed before (tests/moneyTruth.pin.test.js)', () => {
    expect(legacyFigures({ ...input, page: 'hq' })).toEqual({ spent: 197500, income: 0, safeToSpend: 52500 })
  })

  it('reproduces what Budget showed before', () => {
    expect(legacyFigures({ ...input, page: 'budget' })).toEqual({ spent: 197500, income: 0, safeToSpend: 52500 })
  })
})

describe('changedFigures', () => {
  it('lists what moved and by how much', () => {
    const after = monthPosition(input)
    expect(changedFigures(legacyFigures({ ...input, page: 'hq' }), after)).toEqual([
      { key: 'safeToSpend', label: 'Safe to spend', before: 52500, after: EXPECTED.safeToSpend, delta: 45000 },
      { key: 'spent', label: 'Spent this month', before: 197500, after: EXPECTED.spent, delta: -45000 },
      { key: 'income', label: 'Income this month', before: 0, after: EXPECTED.income, delta: 450000 },
    ])
  })

  it('is empty when nothing moved', () => {
    expect(changedFigures({ spent: 10, income: 0, safeToSpend: 5 }, { spent: 10, income: 0, safeToSpend: 5 })).toEqual([])
  })
})

describe('seen flag', () => {
  it('reads and writes one key per page', () => {
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    expect(noteSeen('hq', storage)).toBe(false)
    markNoteSeen('hq', storage)
    expect(noteSeen('hq', storage)).toBe(true)
    expect(noteSeen('budget', storage)).toBe(false)
    expect(store.get(NOTE_KEYS.hq)).toBe('1')
  })

  it('never throws when storage does', () => {
    const broken = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    expect(noteSeen('hq', broken)).toBe(false)
    expect(() => markNoteSeen('hq', broken)).not.toThrow()
  })
})
