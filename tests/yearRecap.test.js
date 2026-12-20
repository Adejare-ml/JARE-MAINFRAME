import { describe, it, expect } from 'vitest'
import {
  yearRecap,
  yearFrom,
  recapPeriod,
  showOnDailyHQ,
  savedItAll,
  FLAT_PRICE_ROUGH,
  TOP_CATEGORIES,
} from '../src/lib/yearRecap.js'
import { monthPosition } from '../src/lib/position.js'
import { wallets, transactions, THROUGH, YEAR, EXPECTED } from './fixtures/yearFixture.js'

const recap = () => yearRecap({ wallets, rows: transactions, year: YEAR, through: THROUGH })
const live = transactions.filter((t) => !t.voided)

describe('yearRecap on the year fixture', () => {
  it('covers 1 January to the given day, inclusive', () => {
    const r = recap()
    expect(r.year).toBe(2026)
    expect(r.from).toBe('2026-01-01')
    expect(r.through).toBe('2026-12-20')
    expect(r.days).toBe(EXPECTED.days)
  })

  it('totals spent, income and net the shared way', () => {
    const r = recap()
    expect(r.spent).toBe(EXPECTED.spent)
    expect(r.income).toBe(EXPECTED.income)
    expect(r.net).toBe(EXPECTED.net)
    expect(r.movedAside).toBe(EXPECTED.movedAside)
    expect(r.refundsNetted).toBe(EXPECTED.refundsNetted)
  })

  it('reports every month to the last one, and a month with no rows as no data, not zero', () => {
    const r = recap()
    expect(r.months.map((m) => m.month)).toEqual([
      '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06',
      '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
    ])
    for (const m of r.months) {
      if (EXPECTED.monthSpent[m.month] != null) {
        expect(m.hasData).toBe(true)
        expect(m.spent).toBe(EXPECTED.monthSpent[m.month])
        expect(m.income).toBe(EXPECTED.monthIncome[m.month])
      } else {
        expect(m.hasData).toBe(false)
        expect(m.spent).toBeNull()
        expect(m.income).toBeNull()
      }
    }
    expect(r.months[0].label).toBe('January')
    expect(r.months[11].partial).toBe(true)
    expect(r.months[0].partial).toBe(false)
    expect(r.monthsWithData).toBe(4)
  })

  it('stops at the month of the last day: a recap through 15 March has three months', () => {
    const r = yearRecap({ wallets, rows: transactions, year: 2026, through: '2026-03-15' })
    expect(r.months.map((m) => m.month)).toEqual(['2026-01', '2026-02', '2026-03'])
    // The Jumia refund (14 Mar) still nets the charge; the dining on the 20th is after.
    expect(r.months[2].spent).toBe(100000)
    expect(r.spent).toBe(222000)
  })

  it('ranks the categories by spend, with their share', () => {
    const r = recap()
    expect(r.topCategories.map((c) => [c.category, c.total])).toEqual(EXPECTED.categories.slice(0, TOP_CATEGORIES))
    expect(r.topCategories[0].share).toBeCloseTo(300000 / 618000, 10)
    expect(r.topCategories.reduce((s, c) => s + c.total, 0)).toBeLessThanOrEqual(r.spent)
  })

  it('names the biggest single expense', () => {
    const b = recap().biggest
    expect(b).toMatchObject({ amount: 250000, category: 'Pharmacy', date: '2026-06-15', description: 'Surgery deposit', recipient: 'Reddington Hospital' })
  })

  it('names the most expensive month, and the calmest among the complete ones', () => {
    const r = recap()
    expect(r.priciestMonth).toMatchObject({ month: '2026-06', label: 'June', spent: 253000 })
    expect(r.calmestMonth).toMatchObject({ month: '2026-03', label: 'March', spent: 108000 })
  })

  it('does not call the month still running the calmest', () => {
    const quiet = [...transactions.filter((t) => t.transaction_date < '2026-12-01'), { id: 'z', type: 'debit', amount: 100, transaction_date: '2026-12-02', category: 'Transport', wallet_id: 'cash' }]
    const r = yearRecap({ wallets, rows: quiet, year: 2026, through: THROUGH })
    expect(r.months[11].spent).toBe(100)
    expect(r.calmestMonth.month).toBe('2026-03')
  })

  it('counts the transactions that counted, and the average a day', () => {
    const r = recap()
    expect(r.transactionCount).toBe(EXPECTED.transactionCount)
    expect(r.expenseCount).toBe(EXPECTED.expenseCount)
    expect(r.perDay.days).toBe(354)
    expect(r.perDay.from).toBe('2026-01-01')
    expect(r.perDay.amount).toBeCloseTo(618000 / 354, 6)
  })

  it('averages from the first month with data when the ledger starts later in the year', () => {
    const late = transactions.filter((t) => t.transaction_date >= '2026-06-01')
    const r = yearRecap({ wallets, rows: late, year: 2026, through: THROUGH })
    expect(r.perDay.from).toBe('2026-06-01')
    expect(r.perDay.days).toBe(203)
    expect(r.perDay.amount).toBeCloseTo((253000 + 135000) / 203, 6)
  })

  it('reads a ledger that starts partway through a month as a partial month, never the calmest', () => {
    const late = transactions.filter((t) => t.transaction_date >= '2026-06-15')
    const r = yearRecap({ wallets, rows: late, year: 2026, through: THROUGH })
    const june = r.months[5]
    expect(june).toMatchObject({ hasData: true, partial: true, startsOn: '2026-06-15', spent: 250000 })
    expect(r.months[11].startsOn).toBeUndefined()
    expect(r.calmestMonth).toBeNull()
    expect(r.priciestMonth.month).toBe('2026-06')
    expect(r.perDay.from).toBe('2026-06-15')
    expect(r.perDay.days).toBe(189)
    expect(r.perDay.amount).toBeCloseTo(385000 / 189, 6)
  })

  it('reads an empty year as no data at all, never a fault', () => {
    const r = yearRecap({ wallets, rows: [], year: 2026, through: THROUGH })
    expect(r.spent).toBe(0)
    expect(r.monthsWithData).toBe(0)
    expect(r.months.every((m) => m.hasData === false)).toBe(true)
    expect(r.biggest).toBeNull()
    expect(r.priciestMonth).toBeNull()
    expect(r.calmestMonth).toBeNull()
    expect(r.perDay).toBeNull()
    expect(r.savedItAll).toBeNull()
  })

  it('ignores rows outside the year, voided ones and rows in another year passed by mistake', () => {
    const extra = [
      { id: 'n1', type: 'debit', amount: 99999, transaction_date: '2027-01-02', category: 'Rent', wallet_id: 'gtb' },
      { id: 'n2', type: 'debit', amount: 88888, transaction_date: '2025-11-02', category: 'Rent', wallet_id: 'gtb' },
    ]
    expect(yearRecap({ wallets, rows: [...transactions, ...extra], year: 2026, through: THROUGH }).spent).toBe(EXPECTED.spent)
  })
})

describe('parity with monthPosition', () => {
  it("the year's total is the sum of monthPosition's spent and income across its months", () => {
    let spent = 0
    let income = 0
    for (let m = 1; m <= 12; m++) {
      const month = `2026-${String(m).padStart(2, '0')}-01`
      const rows = live.filter((t) => t.transaction_date <= THROUGH)
      const p = monthPosition({ wallets, rows, today: THROUGH, month })
      spent += p.spent
      income += p.income
      const reported = recap().months[m - 1]
      if (reported.hasData) {
        expect(reported.spent).toBe(p.spent)
        expect(reported.income).toBe(p.income)
      } else expect(p.spent).toBe(0)
    }
    expect(recap().spent).toBe(spent)
    expect(recap().income).toBe(income)
  })

  it('holds for a pairing that crosses a month end, whatever monthPosition makes of it', () => {
    const edge = [
      ...transactions,
      { id: 'e1', type: 'debit', amount: 15000, transaction_date: '2026-01-31', category: 'Uncategorized', wallet_id: 'gtb' },
      { id: 'e2', type: 'credit', amount: 15000, transaction_date: '2026-02-01', category: 'Transfer In', wallet_id: 'opay' },
    ]
    let spent = 0
    for (let m = 1; m <= 12; m++) {
      spent += monthPosition({ wallets, rows: edge.filter((t) => t.transaction_date <= THROUGH), today: THROUGH, month: `2026-${String(m).padStart(2, '0')}-01` }).spent
    }
    expect(yearRecap({ wallets, rows: edge, year: 2026, through: THROUGH }).spent).toBe(spent)
  })
})

describe('the flat, kept as a joke', () => {
  it('compares the spend with one clearly rough flat price', () => {
    expect(FLAT_PRICE_ROUGH).toBe(40000000)
    const s = recap().savedItAll
    expect(s.price).toBe(FLAT_PRICE_ROUGH)
    expect(s.share).toBeCloseTo(618000 / 40000000, 10)
    expect(s.percent).toBe(1.5)
    expect(s.text).toBe('about 1.5% of a ₦40,000,000 two-bedroom flat in Lagos')
  })

  it('reads whole percents from ten, and whole flats past one', () => {
    expect(savedItAll(5000000).text).toBe('about 13% of a ₦40,000,000 two-bedroom flat in Lagos')
    expect(savedItAll(100000).text).toBe('less than 1% of a ₦40,000,000 two-bedroom flat in Lagos')
    expect(savedItAll(52000000).text).toBe('about 1.3 two-bedroom flats in Lagos, at ₦40,000,000 each')
    expect(savedItAll(0)).toBeNull()
  })

  it('never uses an emoji', () => {
    const text = [savedItAll(618000).text, savedItAll(90000000).text].join(' ')
    expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false)
  })
})

describe('when the year is shown, and which year', () => {
  it('shows on Daily HQ from 20 December to 31 January', () => {
    expect(showOnDailyHQ('2026-12-19')).toBeNull()
    expect(showOnDailyHQ('2026-12-20')).toEqual({ year: 2026, through: '2026-12-20' })
    expect(showOnDailyHQ('2026-12-31')).toEqual({ year: 2026, through: '2026-12-31' })
    expect(showOnDailyHQ('2027-01-01')).toEqual({ year: 2026, through: '2026-12-31' })
    expect(showOnDailyHQ('2027-01-31')).toEqual({ year: 2026, through: '2026-12-31' })
    expect(showOnDailyHQ('2027-02-01')).toBeNull()
    expect(showOnDailyHQ('2026-07-04')).toBeNull()
    expect(showOnDailyHQ('nonsense')).toBeNull()
  })

  it('the scheduled run recaps this year to today, or last year whole in January', () => {
    expect(recapPeriod('2026-12-20')).toEqual({ year: 2026, through: '2026-12-20' })
    expect(recapPeriod('2027-01-03')).toEqual({ year: 2026, through: '2026-12-31' })
    expect(recapPeriod('2026-06-30')).toEqual({ year: 2026, through: '2026-06-30' })
  })

  it('reads from 14 days before 1 January, so a December refund is paired', () => {
    expect(yearFrom(2026)).toBe('2025-12-18')
  })
})
