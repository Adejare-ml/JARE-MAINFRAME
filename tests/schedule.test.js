import { describe, it, expect } from 'vitest'
import {
  CADENCES,
  SLACK_DAYS,
  billKey,
  payeeKey,
  detectIncome,
  scheduleOccurrences,
  INCOME_MIN_OCCURRENCES,
  INCOME_MAX_OCCURRENCES,
  INCOME_AMOUNT_TOLERANCE,
  INCOME_MIN_AMOUNT,
} from '../src/lib/schedule.js'
import { detectRecurring } from '../src/lib/recurring.js'
import { PIN_ROWS, PIN_TODAY } from './fixtures/pinRows.js'

/** A credit in the shape the Routine files a salary: Cash Received, narration in the description. */
const credit = (date, amount, o = {}) => ({
  type: 'credit',
  amount,
  transaction_date: date,
  description: 'Salary',
  wallet_id: 'gt',
  category: 'Cash Received',
  ...o,
})

const series = (dates, amount = 100000, o = {}) => dates.map((d) => credit(d, amount, o))

describe('CADENCES', () => {
  it('are the three cadences detectRecurring uses', () => {
    expect(CADENCES).toEqual([
      { label: 'weekly', days: 7, slack: 2 },
      { label: 'biweekly', days: 14, slack: 3 },
      { label: 'monthly', days: 30, slack: 5 },
    ])
    expect(SLACK_DAYS).toEqual({ weekly: 2, biweekly: 3, monthly: 5 })
  })

  it('income thresholds', () => {
    expect(INCOME_MIN_OCCURRENCES).toBe(3)
    expect(INCOME_MAX_OCCURRENCES).toBe(6)
    expect(INCOME_AMOUNT_TOLERANCE).toBe(0.25)
    expect(INCOME_MIN_AMOUNT).toBe(5000)
  })
})

describe('billKey', () => {
  it('gives every row of a detected cluster that cluster\'s key', () => {
    const candidates = detectRecurring(PIN_ROWS, PIN_TODAY)
    expect(candidates).toHaveLength(5)
    for (const candidate of candidates) {
      const members = PIN_ROWS.filter((r) => !r.voided && billKey(r) === candidate.key)
      expect(members).toHaveLength(candidate.occurrences)
    }
  })

  it('is the payee, the wallet and the direction', () => {
    expect(billKey({ recipient: '  Netflix ', wallet_id: 'gt', type: 'debit' })).toBe('netflix::gt::debit')
    expect(billKey({ description: 'DSTV Compact', type: 'debit' })).toBe('dstv compact::::debit')
  })

  it('a row with no payee gives null', () => {
    expect(billKey({ wallet_id: 'gt', type: 'debit' })).toBeNull()
    expect(billKey({ recipient: '   ', description: '', wallet_id: 'gt', type: 'debit' })).toBeNull()
    expect(billKey(null)).toBeNull()
  })
})

describe('payeeKey', () => {
  it('drops the month, the year and the boilerplate', () => {
    expect(payeeKey({ recipient: 'NOVEMBER SALARY 2026 HALDEN LTD' })).toBe('salary halden ltd')
    expect(payeeKey({ description: 'NIP/TRF FROM ADEWALE T. REF 20391' })).toBe('adewale')
    expect(payeeKey({ recipient: '00123' })).toBe('')
  })

  it('is the same for every month of the same narration', () => {
    const keys = ['September salary', 'October salary', 'Nov. salary', 'SALARY DEC 2026', 'Sept salary'].map((description) =>
      payeeKey({ description }),
    )
    expect(new Set(keys)).toEqual(new Set(['salary']))
  })

  it('only removes a month that is a whole word', () => {
    expect(payeeKey({ recipient: 'Mayowa Market' })).toBe('mayowa market')
    expect(payeeKey({ recipient: 'Marchand Decor' })).toBe('marchand decor')
  })

  it('prefers the recipient and falls back to the description', () => {
    expect(payeeKey({ recipient: 'Halden Ltd', description: 'November salary' })).toBe('halden ltd')
    expect(payeeKey({ recipient: '', description: 'November salary' })).toBe('salary')
  })

  it('gives an empty string when nothing is left or nothing was given', () => {
    expect(payeeKey({})).toBe('')
    expect(payeeKey(null)).toBe('')
    expect(payeeKey({ recipient: 'TRF via USSD' })).toBe('')
  })
})

describe('detectIncome', () => {
  it('finds a monthly salary whose narration changes each month', () => {
    const rows = [
      credit('2026-09-28', 420000, { description: 'September salary' }),
      credit('2026-10-30', 420000, { description: 'October salary' }),
      credit('2026-11-27', 455000, { description: 'November salary' }),
    ]
    expect(detectIncome(rows, '2026-12-18')).toEqual([
      {
        key: 'salary::gt',
        label: 'Salary',
        type: 'credit',
        amount: 420000,
        interval: 'monthly',
        occurrences: 3,
        lastDate: '2026-11-27',
        nextExpected: '2026-12-28',
        stepDays: 30,
        anchorDay: 28,
        lateDays: 2,
        missedCycles: 0,
      },
    ])
  })

  it('pay that straddles a month end is not anchored to mid-month', () => {
    const [c] = detectIncome(series(['2026-01-31', '2026-03-01', '2026-03-31', '2026-05-01']), '2026-05-10')
    expect(c).toMatchObject({
      interval: 'monthly',
      occurrences: 4,
      anchorDay: null,
      stepDays: 30,
      lastDate: '2026-05-01',
      nextExpected: '2026-05-31',
      lateDays: 1,
      missedCycles: 0,
    })
  })

  it('six occurrences split three and three', () => {
    const dates = ['2026-06-30', '2026-07-31', '2026-09-01', '2026-10-01', '2026-10-31', '2026-12-01']
    const [c] = detectIncome(series(dates), '2026-12-18')
    expect(c).toMatchObject({ interval: 'monthly', occurrences: 6, anchorDay: null, nextExpected: '2027-01-01', missedCycles: 0 })
  })

  it('pay on the 1st that once landed on the 30th', () => {
    const [c] = detectIncome(series(['2026-04-01', '2026-05-01', '2026-05-30']), '2026-06-10')
    expect(c).toMatchObject({ interval: 'monthly', anchorDay: null, stepDays: 30, nextExpected: '2026-06-29' })
  })

  it('a pay day that moved two days early keeps its anchor', () => {
    const [c] = detectIncome(series(['2026-09-25', '2026-10-23', '2026-11-25']), '2026-12-18')
    expect(c).toMatchObject({ interval: 'monthly', anchorDay: 25, nextExpected: '2026-12-25', lateDays: 0, missedCycles: 0 })
  })

  it('tolerates one missed cycle', () => {
    const [c] = detectIncome(series(['2026-07-27', '2026-08-27', '2026-10-27', '2026-11-27']), '2026-12-18')
    expect(c).toMatchObject({ interval: 'monthly', occurrences: 4, missedCycles: 1, anchorDay: 27, nextExpected: '2026-12-27' })
  })

  it('rejects two missed cycles', () => {
    // Two separate gaps of two months.
    expect(detectIncome(series(['2026-05-27', '2026-07-27', '2026-09-27', '2026-10-27']), '2026-12-18')).toEqual([])
    // One gap of three months.
    expect(detectIncome(series(['2026-07-27', '2026-08-27', '2026-11-27']), '2026-12-18')).toEqual([])
  })

  it('rejects amounts more than 25% apart', () => {
    const rows = [credit('2026-09-28', 100000), credit('2026-10-28', 100000), credit('2026-11-28', 126000)]
    expect(detectIncome(rows, '2026-12-18')).toEqual([])
    const close = [credit('2026-09-28', 100000), credit('2026-10-28', 100000), credit('2026-11-28', 125000)]
    expect(detectIncome(close, '2026-12-18')).toHaveLength(1)
  })

  it('takes the amount from the last three occurrences', () => {
    const rows = [
      credit('2026-08-28', 400000),
      credit('2026-09-28', 400000),
      credit('2026-10-28', 440000),
      credit('2026-11-28', 450000),
    ]
    const [c] = detectIncome(rows, '2026-12-18')
    expect(c.amount).toBe(440000)
  })

  it('sums two credits of the same day into one occurrence', () => {
    const rows = [
      credit('2026-09-28', 300000),
      credit('2026-09-28', 120000),
      credit('2026-10-28', 420000),
      credit('2026-11-28', 250000),
      credit('2026-11-28', 170000),
    ]
    const [c] = detectIncome(rows, '2026-12-18')
    expect(c).toMatchObject({ occurrences: 3, amount: 420000, interval: 'monthly', nextExpected: '2026-12-28' })
  })

  it('ignores credits under 5,000', () => {
    expect(detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28'], 4999), '2026-12-18')).toEqual([])
    expect(detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28'], 5000), '2026-12-18')).toHaveLength(1)
    // The floor is an option.
    expect(detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28'], 4999), '2026-12-18', { minAmount: 1000 })).toHaveLength(1)
  })

  it('a small credit does not break up a salary on another day', () => {
    const rows = [...series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000), credit('2026-10-10', 800)]
    const [c] = detectIncome(rows, '2026-12-18')
    expect(c).toMatchObject({ occurrences: 3, interval: 'monthly' })
  })

  it('weekly and biweekly', () => {
    const [weekly] = detectIncome(series(['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-11']), '2026-12-12')
    expect(weekly).toMatchObject({ interval: 'weekly', stepDays: 7, anchorDay: null, nextExpected: '2026-12-18', lateDays: 0 })

    const [biweekly] = detectIncome(series(['2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11']), '2026-12-12')
    expect(biweekly).toMatchObject({ interval: 'biweekly', stepDays: 14, anchorDay: null, nextExpected: '2026-12-25', lateDays: 0 })
  })

  it('reports how late an unanchored income has come, capped at the cadence slack', () => {
    const [weekly] = detectIncome(series(['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-13']), '2026-12-14')
    // Gaps 7, 7, 9: the median is 7 and the latest was 2 days over it.
    expect(weekly).toMatchObject({ interval: 'weekly', lateDays: 2 })
  })

  it('keeps only the six most recent occurrences', () => {
    const dates = ['2026-10-23', '2026-10-30', '2026-11-06', '2026-11-13', '2026-11-20', '2026-11-27', '2026-12-04', '2026-12-11']
    const [c] = detectIncome(series(dates), '2026-12-12')
    expect(c).toMatchObject({ interval: 'weekly', occurrences: 6 })
  })

  it('does not look at category: Cash Received and Transfer In rows are detected', () => {
    const received = detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000, { category: 'Cash Received' }), '2026-12-18')
    const transfer = detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000, { category: 'Transfer In' }), '2026-12-18')
    expect(received).toHaveLength(1)
    expect(transfer).toEqual(received)
  })

  it('keeps the same payee on two wallets apart', () => {
    const rows = [
      ...series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000),
      ...series(['2026-09-15', '2026-10-15', '2026-11-15'], 90000, { wallet_id: 'opay' }),
    ]
    expect(detectIncome(rows, '2026-12-18').map((c) => c.key)).toEqual(['salary::gt', 'salary::opay'])
  })

  it('largest income first', () => {
    const rows = [
      ...series(['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-11'], 30000, { recipient: 'Tutoring', description: null }),
      ...series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000, { recipient: 'Halden Ltd', description: 'salary' }),
      ...series(['2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11'], 75000, { recipient: 'Retainer Co', description: null }),
    ]
    const found = detectIncome(rows, '2026-12-12')
    expect(found.map((c) => [c.label, c.amount])).toEqual([
      ['Halden Ltd', 420000],
      ['Retainer Co', 75000],
      ['Tutoring', 30000],
    ])
    expect(found[0].key).toBe('halden ltd::gt')
  })

  it('labels a payee with no words left as Income and groups it as unnamed', () => {
    const [c] = detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28'], 50000, { description: 'TRF 00123' }), '2026-12-18')
    expect(c.key).toBe('unnamed::gt')
    expect(c.label).toBe('Income')
  })

  it('leaves out debits, voided rows, rows after today and rows with no real date', () => {
    const base = series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000)
    expect(detectIncome(base.map((r) => ({ ...r, type: 'debit' })), '2026-12-18')).toEqual([])
    expect(detectIncome(base.map((r, i) => (i === 1 ? { ...r, voided: true } : r)), '2026-12-18')).toEqual([])
    expect(detectIncome(base, '2026-11-27')).toEqual([])
    expect(detectIncome([...base.slice(0, 2), credit('2026-11-31', 420000)], '2026-12-18')).toEqual([])
  })

  it('junk and empty input give []', () => {
    expect(detectIncome([], '2026-12-18')).toEqual([])
    expect(detectIncome(null, '2026-12-18')).toEqual([])
    expect(detectIncome(undefined, '2026-12-18')).toEqual([])
    expect(detectIncome('rows', '2026-12-18')).toEqual([])
    expect(detectIncome([null, undefined, 5, 'x', {}, { type: 'credit' }, { type: 'credit', amount: 'abc', transaction_date: '2026-12-01' }], '2026-12-18')).toEqual([])
    expect(detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28']), 'not a date')).toEqual([])
    expect(detectIncome(series(['2026-09-28', '2026-10-28', '2026-11-28']), undefined)).toEqual([])
  })

  it('does not mutate its input', () => {
    const rows = series(['2026-09-28', '2026-10-28', '2026-11-28'], 420000)
    const before = JSON.stringify(rows)
    detectIncome(rows, '2026-12-18')
    expect(JSON.stringify(rows)).toBe(before)
  })
})

describe('scheduleOccurrences', () => {
  const plain = (date) => ({ date, overdue: false, originalDate: null })

  it('lists every occurrence to the horizon', () => {
    const candidate = { lastDate: '2026-12-11', nextExpected: '2026-12-18', interval: 'weekly', stepDays: 7 }
    expect(scheduleOccurrences(candidate, { today: '2026-12-15', to: '2027-01-10' })).toEqual({
      occurrences: ['2026-12-18', '2026-12-25', '2027-01-01', '2027-01-08'].map(plain),
      missed: 0,
      lapsed: false,
    })
  })

  it('an occurrence expected today is listed as today and is not overdue', () => {
    const candidate = { lastDate: '2026-12-11', nextExpected: '2026-12-18', interval: 'weekly', stepDays: 7 }
    const { occurrences } = scheduleOccurrences(candidate, { today: '2026-12-18', to: '2026-12-25', lateOffset: 1 })
    expect(occurrences).toEqual([plain('2026-12-18'), plain('2026-12-25')])
  })

  it('an outflow late within slack is due today and flagged', () => {
    const bill = { lastDate: '2026-11-15', nextExpected: '2026-12-15', interval: 'monthly' }
    expect(scheduleOccurrences(bill, { today: '2026-12-18', to: '2027-01-31' })).toEqual({
      occurrences: [{ date: '2026-12-18', overdue: true, originalDate: '2026-12-15' }, plain('2027-01-14')],
      missed: 0,
      lapsed: false,
    })
  })

  it('an inflow late within slack is counted from tomorrow', () => {
    const income = { lastDate: '2026-11-15', nextExpected: '2026-12-15', interval: 'monthly', stepDays: 30, anchorDay: 15 }
    expect(scheduleOccurrences(income, { today: '2026-12-18', to: '2027-01-31', lateOffset: 1 })).toEqual({
      occurrences: [{ date: '2026-12-19', overdue: true, originalDate: '2026-12-15' }, plain('2027-01-15')],
      missed: 0,
      lapsed: false,
    })
  })

  it('the last day of slack still counts as late, the day after does not', () => {
    const bill = { lastDate: '2026-11-13', nextExpected: '2026-12-13', interval: 'monthly' }
    expect(scheduleOccurrences(bill, { today: '2026-12-18', to: '2026-12-31' }).occurrences[0]).toMatchObject({ overdue: true })
    expect(scheduleOccurrences(bill, { today: '2026-12-19', to: '2026-12-31' })).toMatchObject({ missed: 1 })
  })

  it('late beyond slack skips one cycle', () => {
    const candidate = { lastDate: '2026-12-08', nextExpected: '2026-12-15', interval: 'weekly', stepDays: 7 }
    expect(scheduleOccurrences(candidate, { today: '2026-12-18', to: '2027-01-05' })).toEqual({
      occurrences: ['2026-12-22', '2026-12-29', '2027-01-05'].map(plain),
      missed: 1,
      lapsed: false,
    })
  })

  it('late beyond a period is lapsed', () => {
    const landlord = detectRecurring(PIN_ROWS, PIN_TODAY).find((c) => c.label === 'Landlord')
    expect(scheduleOccurrences(landlord, { today: PIN_TODAY, to: '2026-08-22' })).toEqual({
      occurrences: [],
      missed: 1,
      lapsed: true,
    })
  })

  it('monthly with an anchor day steps by calendar month', () => {
    const candidate = { lastDate: '2026-12-31', nextExpected: '2027-01-31', interval: 'monthly', stepDays: 30, anchorDay: 31 }
    const { occurrences } = scheduleOccurrences(candidate, { today: '2027-01-10', to: '2027-04-01' })
    expect(occurrences).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'].map(plain))
  })

  it('without an anchor it steps by stepDays', () => {
    const candidate = { lastDate: '2026-12-01', nextExpected: '2027-01-01', interval: 'monthly', stepDays: 31, anchorDay: null }
    const { occurrences } = scheduleOccurrences(candidate, { today: '2026-12-18', to: '2027-03-10' })
    expect(occurrences).toEqual(['2027-01-01', '2027-02-01', '2027-03-04'].map(plain))
  })

  it('a detectRecurring bill has no stepDays and steps by its own last gap', () => {
    const dstv = detectRecurring(PIN_ROWS, PIN_TODAY).find((c) => c.label === 'DSTV Compact')
    const { occurrences, missed, lapsed } = scheduleOccurrences(dstv, { today: PIN_TODAY, to: '2026-07-31' })
    expect(occurrences).toEqual(['2026-07-13', '2026-07-20', '2026-07-27'].map(plain))
    expect(missed).toBe(0)
    expect(lapsed).toBe(false)
  })

  it('takes a detectIncome candidate as it comes', () => {
    const [salary] = detectIncome(
      [
        credit('2026-09-28', 420000, { description: 'September salary' }),
        credit('2026-10-30', 420000, { description: 'October salary' }),
        credit('2026-11-27', 455000, { description: 'November salary' }),
      ],
      '2026-12-18',
    )
    const { occurrences } = scheduleOccurrences(salary, { today: '2026-12-18', to: '2027-02-01', lateOffset: 1 })
    expect(occurrences).toEqual(['2026-12-28', '2027-01-28'].map(plain))
  })

  it('lists nothing when the next one is past the horizon', () => {
    const candidate = { lastDate: '2026-12-11', nextExpected: '2027-01-10', interval: 'monthly', stepDays: 30 }
    expect(scheduleOccurrences(candidate, { today: '2026-12-18', to: '2026-12-31' })).toEqual({ occurrences: [], missed: 0, lapsed: false })
  })

  it('never lists more than 100 and never throws on junk', () => {
    const daily = { lastDate: '2026-12-17', nextExpected: '2026-12-18', interval: 'weekly', stepDays: 0 }
    expect(scheduleOccurrences(daily, { today: '2026-12-18', to: '2028-12-18' }).occurrences).toHaveLength(100)
    for (const junk of [null, undefined, {}, { nextExpected: 'x', interval: 'monthly' }, 'candidate']) {
      expect(scheduleOccurrences(junk, { today: '2026-12-18', to: '2027-01-18' })).toEqual({ occurrences: [], missed: 0, lapsed: false })
    }
    expect(scheduleOccurrences({ lastDate: '2026-12-11', nextExpected: '2026-12-18', interval: 'weekly' }, {})).toEqual({
      occurrences: [],
      missed: 0,
      lapsed: false,
    })
  })
})
