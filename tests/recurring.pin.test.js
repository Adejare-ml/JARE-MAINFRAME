import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { detectRecurring } from '../src/lib/recurring.js'
import { daysUntil } from '../src/lib/debts.js'
import { PIN_ROWS, PIN_TODAY } from './fixtures/pinRows.js'

/**
 * The forecast must not change the Upcoming bills card. recurring.js is not
 * edited at all, and this file is what says so: the output on a fixed ledger,
 * the list the card would draw from it, and the file's own hash.
 */

const candidate = (key, label, category, type, amount, interval, occurrences, lastDate, nextExpected, overdue, confidence) => ({
  key, label, category, type, amount, interval, occurrences, lastDate, nextExpected, overdue, confidence,
})

const GOLDEN = [
  candidate('landlord::gt::debit', 'Landlord', 'Rent', 'debit', 52000, 'monthly', 3, '2026-05-05', '2026-06-05', true, 0.98),
  candidate('dstv compact::opay::debit', 'DSTV Compact', 'Subscriptions', 'debit', 1500, 'weekly', 4, '2026-07-06', '2026-07-13', false, 1),
  candidate('i-fitness::gt::debit', 'I-Fitness', 'Personal Care', 'debit', 8000, 'biweekly', 3, '2026-07-03', '2026-07-17', false, 1),
  candidate('halden ltd::gt::credit', 'Halden Ltd', 'Miscellaneous', 'credit', 420000, 'monthly', 3, '2026-06-26', '2026-07-26', false, 1),
  candidate('netflix::gt::debit', 'Netflix', 'Subscriptions', 'debit', 4400, 'monthly', 4, '2026-07-01', '2026-07-30', false, 0.89),
]

describe('detectRecurring is pinned', () => {
  it('detectRecurring golden output', () => {
    expect(detectRecurring(PIN_ROWS, PIN_TODAY)).toEqual(GOLDEN)
  })

  it('the Upcoming bills card would list exactly these', () => {
    // The card's own filter (UpcomingBills.jsx): debits, overdue or due inside ten days.
    const now = new Date('2026-07-08T12:00:00')
    const listed = detectRecurring(PIN_ROWS, PIN_TODAY)
      .filter((c) => c.type === 'debit')
      .filter((c) => c.overdue || (daysUntil(c.nextExpected, now) ?? 999) <= 10)
      .map((c) => [c.key, c.label, c.overdue, c.nextExpected, c.interval, c.amount])

    expect(listed).toEqual([
      ['landlord::gt::debit', 'Landlord', true, '2026-06-05', 'monthly', 52000],
      ['dstv compact::opay::debit', 'DSTV Compact', false, '2026-07-13', 'weekly', 1500],
      ['i-fitness::gt::debit', 'I-Fitness', false, '2026-07-17', 'biweekly', 8000],
    ])
  })

  it('candidates carry exactly these keys', () => {
    const keys = ['key', 'label', 'category', 'type', 'amount', 'interval', 'occurrences', 'lastDate', 'nextExpected', 'overdue', 'confidence']
    for (const c of detectRecurring(PIN_ROWS, PIN_TODAY)) {
      expect(Object.keys(c)).toEqual(keys)
    }
  })

  it('src/lib/recurring.js is byte-for-byte unchanged', () => {
    const source = readFileSync(new URL('../src/lib/recurring.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    expect(createHash('sha256').update(source, 'utf8').digest('hex')).toBe(
      '76859d0971af31e8056026bb13bee27f23ed3ff0370cca40ebccee454c5b04b9',
    )
  })
})
