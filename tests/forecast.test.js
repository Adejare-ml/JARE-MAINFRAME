import { describe, it, expect } from 'vitest'
import {
  LIQUID_TYPES,
  OWN_SAVING_CATEGORIES,
  BASELINE_DAYS,
  MIN_BASELINE_DAYS,
  WINSOR_PERCENTILE,
  BAND_Z,
  BILL_LOOKBACK_DAYS,
  INCOME_LOOKBACK_DAYS,
  ARRIVAL_LOOKAHEAD_DAYS,
  HORIZON_MIN_DAYS,
  HORIZON_MAX_DAYS,
  HORIZON_AFTER_ARRIVAL_DAYS,
  FALLBACK_DAYS,
  FALLBACK_MONTH_END_MIN_DAYS,
  MAX_OPEN_DAYS,
  PIN_REPLACES_WITHIN_DAYS,
  BACKTEST_WINDOW_DAYS,
  BACKTEST_WINDOWS,
  LOOKBACK_DAYS,
  SNAPSHOT_LOOKBACK_DAYS,
  LAGOS_OFFSET_MINUTES,
  EXPECTED_INCOME_KEY,
  FORECAST_GATE,
  isUnreviewed,
  percentile,
  coverage,
  prepareRows,
  spendBaseline,
  parseExpectedIncome,
  serializeExpectedIncome,
  validateExpectedIncome,
  pinnedOccurrences,
  settledThrough,
  findSettlingRow,
  buildEvents,
  chooseHorizon,
  projectBalance,
  lowPoint,
  firstBelowZero,
  dailyAllowance,
  snapshotUsable,
  closeOfDay,
  liquidHistory,
  historyWindowDays,
  buildForecast,
} from '../src/lib/forecast.js'
import { addDays } from '../src/lib/dayMath.js'
import { detectRecurring } from '../src/lib/recurring.js'
import { detectIncome } from '../src/lib/schedule.js'
import { paidTotals } from '../src/lib/debts.js'

const NOW = new Date('2026-12-18T12:00:00Z')

/** A ledger row in the shape the app stores: a reviewed HIGH debit on GTBank unless told otherwise. */
const tx = (id, date, amount, o = {}) => ({
  id,
  type: 'debit',
  amount,
  transaction_date: date,
  category: 'Feeding / Groceries',
  wallet_id: 'gt',
  recipient: `Shop ${id}`,
  description: null,
  confidence: 'HIGH',
  reviewed: true,
  ...o,
})

const WALLETS = [
  { id: 'gt', name: 'GTBank', type: 'bank', balance: 182450.75, is_active: true, alert_sender: 'gens@gtbank.com', balance_as_of: '2026-12-18T08:41:00Z' },
  { id: 'opay', name: 'OPay', type: 'mobile', balance: 23910, is_active: true, alert_sender: 'no-reply@opay-nigeria.com', balance_as_of: '2026-12-17T18:02:00Z' },
  { id: 'cash', name: 'Cash', type: 'cash', balance: 6500, is_active: true, alert_sender: null },
  { id: 'piggy', name: 'PiggyVest', type: 'savings', balance: 310000, is_active: true, alert_sender: 'no-reply@piggyvest.com', balance_as_of: '2026-12-01T09:00:00Z' },
  { id: 'risevest', name: 'Risevest', type: 'investment', balance: 95000, is_active: true },
  { id: 'old', name: 'Old Zenith', type: 'bank', balance: 1200, is_active: false, alert_sender: 'alerts@zenith.com' },
]

const LIQUID = new Set(['gt', 'opay', 'cash', 'old'])
const CASH = new Set(['cash'])
const prep = (rows) => prepareRows(rows, { liquidIds: LIQUID, cashIds: CASH })
const ids = (rows) => rows.map((r) => r.id)

describe('forecast constants', () => {
  it('are the values the spec fixes', () => {
    expect(LIQUID_TYPES).toEqual(['bank', 'mobile', 'cash'])
    expect(OWN_SAVING_CATEGORIES).toEqual(['Savings Transfer', 'Savings', 'Investment'])
    expect([BASELINE_DAYS, MIN_BASELINE_DAYS, WINSOR_PERCENTILE, BAND_Z]).toEqual([56, 14, 0.95, 1])
    expect([BILL_LOOKBACK_DAYS, INCOME_LOOKBACK_DAYS, ARRIVAL_LOOKAHEAD_DAYS]).toEqual([100, 130, 38])
    expect([HORIZON_MIN_DAYS, HORIZON_MAX_DAYS, HORIZON_AFTER_ARRIVAL_DAYS]).toEqual([14, 45, 7])
    expect([FALLBACK_DAYS, FALLBACK_MONTH_END_MIN_DAYS, MAX_OPEN_DAYS, PIN_REPLACES_WITHIN_DAYS]).toEqual([30, 10, 3, 10])
    expect([BACKTEST_WINDOW_DAYS, BACKTEST_WINDOWS, LOOKBACK_DAYS, SNAPSHOT_LOOKBACK_DAYS]).toEqual([30, 3, 225, 96])
    expect(LAGOS_OFFSET_MINUTES).toBe(60)
    expect(EXPECTED_INCOME_KEY).toBe('expected_income')
    expect(FORECAST_GATE).toEqual({
      minWindows: 3,
      maxMedianLowErrorDays: 3,
      maxWorstLowErrorDays: 7,
      maxBiasDays: 2,
      minBandHit: 0.6,
      maxUnreviewedShare: 0.25,
    })
  })

  it('isUnreviewed is true only for reviewed === false', () => {
    expect(isUnreviewed({ reviewed: false })).toBe(true)
    expect(isUnreviewed({ reviewed: true })).toBe(false)
    expect(isUnreviewed({})).toBe(false)
    expect(isUnreviewed({ reviewed: null })).toBe(false)
    expect(isUnreviewed(null)).toBe(false)
  })
})

describe('percentile', () => {
  it('is the nearest rank on 20 values', () => {
    const values = Array.from({ length: 20 }, (_, i) => (i + 1) * 10).reverse()
    // ceil(0.95 * 20) = 19: the 19th smallest.
    expect(percentile(values, 0.95)).toBe(190)
    expect(percentile(values, 0.5)).toBe(100)
    expect(percentile(values, 1)).toBe(200)
    expect(percentile(values, 0)).toBe(10)
  })

  it('is the nearest rank on 56 values', () => {
    const values = Array.from({ length: 56 }, (_, i) => i + 1)
    // ceil(0.95 * 56) = ceil(53.2) = 54.
    expect(percentile(values, 0.95)).toBe(54)
    expect(percentile(values, 0.25)).toBe(14)
  })

  it('does not sort the caller\'s array, and an empty list gives 0', () => {
    const values = [3, 1, 2]
    expect(percentile(values, 0.95)).toBe(3)
    expect(values).toEqual([3, 1, 2])
    expect(percentile([], 0.95)).toBe(0)
    expect(percentile(null, 0.95)).toBe(0)
  })
})

describe('coverage', () => {
  it('lists covered and excluded wallets', () => {
    const cov = coverage(WALLETS, NOW)
    expect(cov.covered.map((w) => [w.id, w.name, w.type, w.balance])).toEqual([
      ['gt', 'GTBank', 'bank', 182450.75],
      ['opay', 'OPay', 'mobile', 23910],
      ['cash', 'Cash', 'cash', 6500],
    ])
    expect(cov.excluded).toEqual([
      { id: 'piggy', name: 'PiggyVest', type: 'savings', reason: 'savings' },
      { id: 'risevest', name: 'Risevest', type: 'investment', reason: 'investment' },
      { id: 'old', name: 'Old Zenith', type: 'bank', reason: 'inactive' },
    ])
    expect([...cov.coveredIds]).toEqual(['gt', 'opay', 'cash'])
  })

  it('startBalance equals Budget\'s reduce over active liquid wallets', () => {
    const budget = WALLETS.filter((w) => w.is_active !== false)
      .filter((w) => ['bank', 'mobile', 'cash'].includes(w.type))
      .reduce((sum, w) => sum + (Number(w.balance) || 0), 0)
    expect(coverage(WALLETS, NOW).startBalance).toBe(budget)
    expect(coverage([{ id: 'a', type: 'bank', balance: '1500.50' }, { id: 'b', type: 'cash', balance: null }], NOW).startBalance).toBe(1500.5)
  })

  it('notes how each covered wallet learns of a change', () => {
    const wallets = [
      ...WALLETS,
      { id: 'kuda', name: 'Kuda', type: 'bank', balance: 100, is_active: true, alert_sender: null },
      { id: 'uba', name: 'UBA', type: 'bank', balance: 100, is_active: true, alert_sender: 'alerts@uba.com', balance_as_of: '2026-12-09T10:00:00Z' },
      { id: 'fcmb', name: 'FCMB', type: 'bank', balance: 100, is_active: true, alert_sender: 'alerts@fcmb.com', balance_as_of: null },
    ]
    const byId = Object.fromEntries(coverage(wallets, NOW).covered.map((w) => [w.id, w]))
    expect(byId.gt).toMatchObject({ note: null, daysSince: 0 })
    expect(byId.cash).toMatchObject({ note: 'cash', daysSince: null })
    expect(byId.kuda).toMatchObject({ note: 'by_hand', daysSince: null })
    expect(byId.uba).toMatchObject({ note: 'quiet', daysSince: 9 })
    expect(byId.fcmb).toMatchObject({ note: 'never', daysSince: null })
  })

  it('an inactive bank is excluded but its id is in liquidIds', () => {
    const cov = coverage(WALLETS, NOW)
    expect(cov.coveredIds.has('old')).toBe(false)
    expect([...cov.liquidIds]).toEqual(['gt', 'opay', 'cash', 'old'])
    expect(cov.liquidIds.has('piggy')).toBe(false)
  })

  it('no wallets, or junk, gives an empty cover', () => {
    for (const junk of [undefined, null, [], [null, 7, 'x'], 'wallets']) {
      const cov = coverage(junk, NOW)
      expect(cov.covered).toEqual([])
      expect(cov.excluded).toEqual([])
      expect(cov.startBalance).toBe(0)
      expect(cov.coveredIds.size).toBe(0)
    }
  })
})

describe('prepareRows, live shapes', () => {
  it('a Cash Received HIGH credit on a bank wallet is income', () => {
    const rows = [tx(1, '2026-11-27', 420000, { type: 'credit', category: 'Cash Received', recipient: 'Halden Ltd', description: 'November salary' })]
    const out = prep(rows)
    expect(ids(out.income)).toEqual([1])
    expect(out.cashSurplus).toEqual([])
    expect(out.ownMoves).toEqual([])
  })

  it('an unpaired Transfer In credit is income', () => {
    const out = prep([tx(1, '2026-12-02', 30000, { type: 'credit', category: 'Transfer In', recipient: 'Adewale T.' })])
    expect(ids(out.income)).toEqual([1])
    expect(out.internalIds.size).toBe(0)
  })

  it('a Transfer Out debit paired with a Transfer In credit on another liquid wallet a day later is internal', () => {
    const out = prep([
      tx(1, '2026-12-02', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(2, '2026-12-03', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ])
    expect([...out.internalIds].sort()).toEqual([1, 2])
    expect(out.spend).toEqual([])
    expect(out.income).toEqual([])
    expect(out.ownMoves).toEqual([])
  })

  it('a Transfer In credit paired with a debit that 055 rewrote to Uncategorized is internal', () => {
    const out = prep([
      tx(1, '2026-12-02', 30000, { category: 'Uncategorized', confidence: 'LOW', reviewed: false, wallet_id: 'gt' }),
      tx(2, '2026-12-02', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ])
    expect([...out.internalIds].sort()).toEqual([1, 2])
    expect(out.spend).toEqual([])
    expect(out.income).toEqual([])
  })

  it('two Uncategorized rows of equal amount do not pair', () => {
    const out = prep([
      tx(1, '2026-12-02', 30000, { category: 'Uncategorized', wallet_id: 'gt' }),
      tx(2, '2026-12-02', 30000, { type: 'credit', category: 'Uncategorized', wallet_id: 'opay' }),
    ])
    expect(out.internalIds.size).toBe(0)
    expect(ids(out.spend)).toEqual([1])
    expect(ids(out.income)).toEqual([2])
  })

  it('pairs need different wallets, the same amount to the kobo and dates a day apart at most', () => {
    const sameWallet = prep([
      tx(1, '2026-12-02', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(2, '2026-12-02', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'gt' }),
    ])
    expect(sameWallet.internalIds.size).toBe(0)

    const koboOff = prep([
      tx(1, '2026-12-02', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(2, '2026-12-02', 30000.01, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ])
    expect(koboOff.internalIds.size).toBe(0)

    const twoDays = prep([
      tx(1, '2026-12-02', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(2, '2026-12-04', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ])
    expect(twoDays.internalIds.size).toBe(0)
    expect(ids(twoDays.spend)).toEqual([1])
    expect(ids(twoDays.income)).toEqual([2])

    const creditFirst = prep([
      tx(1, '2026-12-03', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(2, '2026-12-02', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ])
    expect([...creditFirst.internalIds].sort()).toEqual([1, 2])
  })

  it('a debit takes the same-day credit before an earlier one, and each row pairs once', () => {
    const out = prep([
      tx(1, '2026-12-03', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(2, '2026-12-02', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
      tx(3, '2026-12-03', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
      tx(4, '2026-12-03', 30000, { category: 'Transfer Out', wallet_id: 'cash' }),
    ])
    // Debit 1 (first by date then id) takes credit 3 (same day); debit 4 takes what is left, credit 2.
    expect([...out.internalIds].sort()).toEqual([1, 2, 3, 4])

    const oneCredit = prep([
      tx(1, '2026-12-03', 30000, { category: 'Transfer Out', wallet_id: 'gt' }),
      tx(4, '2026-12-03', 30000, { category: 'Transfer Out', wallet_id: 'cash' }),
      tx(3, '2026-12-03', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ])
    expect([...oneCredit.internalIds].sort()).toEqual([1, 3])
    expect(ids(oneCredit.spend)).toEqual([4])
  })

  it('a Savings Transfer debit whose credit leg is on a savings wallet is an own move of negative sign', () => {
    const out = prep([
      tx(1, '2026-12-05', 50000, { category: 'Savings Transfer', wallet_id: 'gt' }),
      tx(2, '2026-12-05', 50000, { type: 'credit', category: 'Savings Transfer', wallet_id: 'piggy' }),
    ])
    expect(out.ownMoves).toEqual([{ id: 1, date: '2026-12-05', signed: -50000 }])
    expect(out.spend).toEqual([])
    expect(out.income).toEqual([])
    expect(out.internalIds.size).toBe(0)
  })

  it('money coming back from savings is an own move of positive sign, whatever the liquid leg is called', () => {
    const out = prep([
      tx(1, '2026-12-05', 50000, { category: 'Transfer Out', wallet_id: 'piggy' }),
      tx(2, '2026-12-06', 50000, { type: 'credit', category: 'Transfer In', wallet_id: 'gt' }),
    ])
    expect(out.ownMoves).toEqual([{ id: 2, date: '2026-12-06', signed: 50000 }])
    expect(out.income).toEqual([])
  })

  it('an unpaired Savings Transfer debit is an own move', () => {
    const out = prep([
      tx(1, '2026-12-05', 50000, { category: 'Savings Transfer', wallet_id: 'gt' }),
      tx(2, '2026-12-07', 8000, { type: 'credit', category: 'Investment', wallet_id: 'opay' }),
      tx(3, '2026-12-08', 2000, { category: 'Savings', wallet_id: null }),
    ])
    expect(out.ownMoves).toEqual([
      { id: 1, date: '2026-12-05', signed: -50000 },
      { id: 2, date: '2026-12-07', signed: 8000 },
      { id: 3, date: '2026-12-08', signed: -2000 },
    ])
    expect(out.spend).toEqual([])
    expect(out.income).toEqual([])
  })

  it('an unpaired Cash Withdrawal debit is spend', () => {
    const out = prep([tx(1, '2026-12-06', 20000, { category: 'Cash Withdrawal', recipient: 'ATM Ikeja' })])
    expect(ids(out.spend)).toEqual([1])
  })

  it('a Cash Withdrawal debit with its Cash Received leg on the cash wallet is internal', () => {
    const out = prep([
      tx(1, '2026-12-06', 20000, { category: 'Cash Withdrawal', wallet_id: 'gt' }),
      tx(2, '2026-12-06', 20000, { type: 'credit', category: 'Cash Received', wallet_id: 'cash' }),
    ])
    expect([...out.internalIds].sort()).toEqual([1, 2])
    expect(out.spend).toEqual([])
    expect(out.cashSurplus).toEqual([])
    expect(out.income).toEqual([])
  })

  it('an unpaired Cash Received credit on the cash wallet is cashSurplus', () => {
    const out = prep([tx(1, '2026-12-06', 1500, { type: 'credit', category: 'Cash Received', wallet_id: 'cash', recipient: null, description: 'Cash check' })])
    expect(ids(out.cashSurplus)).toEqual([1])
    expect(out.income).toEqual([])
  })

  it('a Cash Received LOW refund credit and its charge are both dropped and refundsNetted is the amount', () => {
    const out = prep([
      tx(1, '2026-12-01', 12000, { category: 'Clothing & Fashion', recipient: 'Jumia' }),
      tx(2, '2026-12-04', 12000, { type: 'credit', category: 'Cash Received', confidence: 'LOW', reviewed: false, recipient: null, description: 'Refund Jumia order' }),
      tx(3, '2026-12-04', 3000, { recipient: 'Chicken Republic' }),
    ])
    expect(ids(out.spend)).toEqual([3])
    expect(out.income).toEqual([])
    expect(out.refundsNetted).toBe(12000)
  })

  it('no refund, nothing netted', () => {
    expect(prep([tx(1, '2026-12-01', 12000)]).refundsNetted).toBe(0)
  })

  it('an unreviewed LOW transfer to a person is spend', () => {
    const out = prep([tx(1, '2026-12-11', 52000, { category: 'Uncategorized', confidence: 'LOW', reviewed: false, recipient: 'Landlord' })])
    expect(ids(out.spend)).toEqual([1])
  })

  it('rows on a savings wallet are in no list', () => {
    const out = prep([
      tx(1, '2026-12-01', 900, { wallet_id: 'piggy', category: 'Bank Charges' }),
      tx(2, '2026-12-01', 4000, { wallet_id: 'piggy', type: 'credit', category: 'Miscellaneous' }),
      tx(3, '2026-12-01', 4000, { wallet_id: 'risevest', type: 'credit', category: 'Investment' }),
    ])
    expect(out.spend).toEqual([])
    expect(out.income).toEqual([])
    expect(out.cashSurplus).toEqual([])
    expect(out.ownMoves).toEqual([])
    expect(out.internalIds.size).toBe(0)
  })

  it('rows with no wallet count as liquid', () => {
    const out = prep([
      tx(1, '2026-12-01', 900, { wallet_id: null }),
      tx(2, '2026-12-01', 4000, { wallet_id: undefined, type: 'credit', category: 'Miscellaneous' }),
    ])
    expect(ids(out.spend)).toEqual([1])
    expect(ids(out.income)).toEqual([2])
  })

  it('rows on a deactivated liquid wallet are history too', () => {
    const out = prep([tx(1, '2026-10-01', 900, { wallet_id: 'old' })])
    expect(ids(out.spend)).toEqual([1])
  })

  it('leaves out rows that are not valid', () => {
    const out = prep([
      tx(1, '2026-12-01', 900, { voided: true }),
      tx(2, '2026-12-01', 0),
      tx(3, '2026-12-01', -50),
      tx(4, '2026-12-01', 900, { type: 'transfer' }),
      tx(5, '2026-02-30', 900),
      tx(6, null, 900),
      tx(7, '2026-12-01', 'abc'),
      null,
      'row',
      tx(8, '2026-12-01', '900.50'),
    ])
    expect(ids(out.spend)).toEqual([8])
  })

  it('input rows are not mutated', () => {
    const rows = [
      tx(1, '2026-12-01', 12000, { recipient: 'Jumia' }),
      tx(2, '2026-12-04', 12000, { type: 'credit', category: 'Cash Received', recipient: null, description: 'Refund Jumia order' }),
      tx(3, '2026-12-06', 20000, { category: 'Cash Withdrawal' }),
      tx(4, '2026-12-06', 30000, { category: 'Transfer Out' }),
      tx(5, '2026-12-07', 30000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay' }),
    ]
    const before = JSON.stringify(rows)
    const order = [...rows]
    const out = prep(rows)
    expect(JSON.stringify(rows)).toBe(before)
    expect(rows).toEqual(order)
    // The lists hold the caller's own objects, not copies.
    expect(out.spend[0]).toBe(rows[2])
  })

  it('junk input gives empty lists', () => {
    for (const junk of [undefined, null, 'rows', 7]) {
      const out = prepareRows(junk, { liquidIds: LIQUID })
      expect(out.spend).toEqual([])
      expect(out.income).toEqual([])
      expect(out.refundsNetted).toBe(0)
    }
    expect(prepareRows([tx(1, '2026-12-01', 900)]).spend).toEqual([])
  })
})

describe('spendBaseline', () => {
  const TOTALS = [0, 8000, 10000, 12000, 6000, 0, 10000, 90000, 6000, 8000, 0, 12000, 6000, 8000, 10000, 0, 6000, 8000, 10000, 12000]
  const FROM = '2026-11-28'
  const TO = '2026-12-17'
  const spendOf = (totals, from = FROM) =>
    totals.flatMap((total, i) => (total > 0 ? [tx(`d${i}`, addDays(from, i), total)] : []))

  it('the worked example', () => {
    const out = spendBaseline({ spend: spendOf(TOTALS), to: TO, firstDate: FROM })
    expect(out.insufficient).toBe(false)
    expect(out.days).toBe(20)
    expect(out.from).toBe(FROM)
    expect(out.to).toBe(TO)
    expect(out.cap).toBe(12000)
    expect(out.typical).toBe(7200)
    expect(out.sd).toBeCloseTo(4118.25, 2)
    expect(out.total).toBe(222000)
  })

  it('sums several rows of a day', () => {
    const spend = [...spendOf(TOTALS.map((t) => t / 2)), ...spendOf(TOTALS.map((t) => t / 2)).map((r) => ({ ...r, id: `${r.id}b` }))]
    expect(spendBaseline({ spend, to: TO, firstDate: FROM }).typical).toBe(7200)
  })

  it('13 days is insufficient', () => {
    const out = spendBaseline({ spend: spendOf(TOTALS), to: TO, firstDate: '2026-12-05' })
    expect(out).toEqual({ insufficient: true, days: 13, from: '2026-12-05', to: TO, typical: 0, sd: 0, cap: 0, total: 0 })
    expect(spendBaseline({ spend: spendOf(TOTALS), to: TO, firstDate: '2026-12-04' }).insufficient).toBe(false)
  })

  it('excluded ids are left out', () => {
    const spend = [...spendOf(TOTALS), tx('rent', '2026-12-05', 52000, { recipient: 'Landlord' })]
    const withRent = spendBaseline({ spend, to: TO, firstDate: FROM })
    const without = spendBaseline({ spend, to: TO, firstDate: FROM, excludeIds: new Set(['rent']) })
    expect(withRent.total).toBe(274000)
    expect(without.total).toBe(222000)
    expect(without.typical).toBe(7200)
  })

  it('a cash surplus lowers its day and never below zero', () => {
    const cashSurplus = [
      tx('s1', addDays(FROM, 1), 3000, { type: 'credit', category: 'Cash Received', wallet_id: 'cash' }),
      tx('s2', addDays(FROM, 4), 9000, { type: 'credit', category: 'Cash Received', wallet_id: 'cash' }),
    ]
    const out = spendBaseline({ spend: spendOf(TOTALS), cashSurplus, to: TO, firstDate: FROM })
    // Day 1: 8,000 - 3,000. Day 4: 6,000 - 9,000 floors at 0, not -3,000.
    expect(out.total).toBe(222000 - 3000 - 6000)
  })

  it('the window is 56 days and never starts before firstDate', () => {
    const long = Array.from({ length: 80 }, () => 1000)
    const spend = spendOf(long, '2026-09-29')
    const out = spendBaseline({ spend, to: TO, firstDate: '2026-09-29' })
    expect(out.days).toBe(56)
    expect(out.from).toBe('2026-10-23')
    expect(out.total).toBe(56000)
    expect(out.typical).toBe(1000)
    expect(out.sd).toBe(0)

    const short = spendBaseline({ spend, to: TO, firstDate: '2026-11-20' })
    expect(short.from).toBe('2026-11-20')
    expect(short.days).toBe(28)
    expect(short.total).toBe(28000)

    const open = spendBaseline({ spend, to: TO })
    expect(open.from).toBe('2026-10-23')
  })

  it('rows after the window end are not counted', () => {
    const spend = [...spendOf(TOTALS), tx('late', '2026-12-18', 40000)]
    expect(spendBaseline({ spend, to: TO, firstDate: FROM }).total).toBe(222000)
  })

  it('all-zero days give typical 0', () => {
    const out = spendBaseline({ spend: [], to: TO, firstDate: FROM })
    expect(out).toEqual({ insufficient: false, days: 20, from: FROM, to: TO, typical: 0, sd: 0, cap: 0, total: 0 })
  })

  it('a first row after the window end, or an unreadable end, is insufficient and does not throw', () => {
    expect(spendBaseline({ spend: [], to: TO, firstDate: '2026-12-25' })).toMatchObject({ insufficient: true, days: 0 })
    expect(spendBaseline({ spend: [], to: 'soon' })).toMatchObject({ insufficient: true, days: 0, typical: 0 })
    expect(spendBaseline()).toMatchObject({ insufficient: true, days: 0 })
  })
})

describe('pinned income', () => {
  const PIN = { date: '2026-12-27', amount: 420000, repeat: 'monthly' }

  it('serializes to one JSON row with a version', () => {
    expect(serializeExpectedIncome(PIN)).toBe('{"v":1,"date":"2026-12-27","amount":420000,"repeat":"monthly"}')
    expect(serializeExpectedIncome({ ...PIN, repeat: 'none', extra: 1 })).toBe('{"v":1,"date":"2026-12-27","amount":420000,"repeat":"none"}')
  })

  it('parse round trip', () => {
    expect(parseExpectedIncome(serializeExpectedIncome(PIN))).toEqual(PIN)
    expect(parseExpectedIncome(serializeExpectedIncome({ ...PIN, repeat: 'none' }))).toEqual({ ...PIN, repeat: 'none' })
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":1500.5,"repeat":"none"}')).toEqual({ date: '2026-12-27', amount: 1500.5, repeat: 'none' })
  })

  it('malformed JSON, zero amount, bad date give null', () => {
    expect(parseExpectedIncome('{"v":1,"date":')).toBeNull()
    expect(parseExpectedIncome('not json')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":0,"repeat":"none"}')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":-5,"repeat":"none"}')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":"lots","repeat":"none"}')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","repeat":"none"}')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"date":"2026-02-30","amount":1000,"repeat":"none"}')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"date":"27/12/2026","amount":1000,"repeat":"none"}')).toBeNull()
    expect(parseExpectedIncome('{"v":1,"amount":1000}')).toBeNull()
    for (const junk of [null, undefined, '', '   ', 'null', '[]', '7', '"text"', 7, {}, []]) {
      expect(parseExpectedIncome(junk)).toBeNull()
    }
  })

  it('an unknown repeat becomes none', () => {
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":1000,"repeat":"weekly"}').repeat).toBe('none')
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":1000,"repeat":"fortnightly"}').repeat).toBe('none')
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":1000}').repeat).toBe('none')
    expect(parseExpectedIncome('{"v":1,"date":"2026-12-27","amount":1000,"repeat":7}').repeat).toBe('none')
  })

  it('validate messages', () => {
    const today = '2026-12-18'
    expect(validateExpectedIncome(PIN, today)).toEqual({ ok: true, errors: {} })
    expect(validateExpectedIncome({ date: today, amount: 1, repeat: 'none' }, today)).toEqual({ ok: true, errors: {} })
    expect(validateExpectedIncome({ date: '', amount: 1000, repeat: 'none' }, today)).toEqual({ ok: false, errors: { date: 'Pick a date' } })
    expect(validateExpectedIncome({ date: '2026-13-01', amount: 1000, repeat: 'monthly' }, today).errors.date).toBe('Pick a date')
    expect(validateExpectedIncome({ date: '2026-12-17', amount: 1000, repeat: 'none' }, today)).toEqual({
      ok: false,
      errors: { date: 'Pick today or a later date' },
    })
    // A monthly pin may start in the past: it rolls forward.
    expect(validateExpectedIncome({ date: '2026-11-27', amount: 1000, repeat: 'monthly' }, today)).toEqual({ ok: true, errors: {} })
    expect(validateExpectedIncome({ date: today, amount: 0, repeat: 'none' }, today)).toEqual({
      ok: false,
      errors: { amount: 'Enter an amount above zero' },
    })
    expect(validateExpectedIncome({ date: today, amount: NaN, repeat: 'none' }, today).errors.amount).toBe('Enter an amount above zero')
    expect(validateExpectedIncome({ date: today, amount: '', repeat: 'none' }, today).errors.amount).toBe('Enter an amount above zero')
    expect(validateExpectedIncome({ date: today, amount: 'lots', repeat: 'none' }, today).errors.amount).toBe('Enter an amount above zero')
    expect(validateExpectedIncome({ date: today, amount: '420000', repeat: 'none' }, today)).toEqual({ ok: true, errors: {} })
    expect(validateExpectedIncome({ date: null, amount: -1, repeat: 'none' }, today)).toEqual({
      ok: false,
      errors: { date: 'Pick a date', amount: 'Enter an amount above zero' },
    })
    expect(validateExpectedIncome(undefined, today).ok).toBe(false)
  })

  it('pinnedOccurrences for a one-off pin: in the window, and expired', () => {
    const window = { today: '2026-12-18', to: '2027-02-01' }
    expect(pinnedOccurrences({ ...PIN, repeat: 'none' }, window)).toEqual({ occurrences: ['2026-12-27'], expired: false })
    expect(pinnedOccurrences({ ...PIN, date: '2026-12-18', repeat: 'none' }, window)).toEqual({ occurrences: ['2026-12-18'], expired: false })
    expect(pinnedOccurrences({ ...PIN, date: '2026-12-17', repeat: 'none' }, window)).toEqual({ occurrences: [], expired: true })
    expect(pinnedOccurrences({ ...PIN, date: '2027-02-02', repeat: 'none' }, window)).toEqual({ occurrences: [], expired: false })
  })

  it('pinnedOccurrences for a monthly pin rolls forward from a past date and lists to the horizon', () => {
    const window = { today: '2026-12-18', to: '2027-02-01' }
    expect(pinnedOccurrences(PIN, window)).toEqual({ occurrences: ['2026-12-27', '2027-01-27'], expired: false })
    expect(pinnedOccurrences({ ...PIN, date: '2026-08-31' }, window)).toEqual({ occurrences: ['2026-12-31', '2027-01-31'], expired: false })
    expect(pinnedOccurrences({ ...PIN, date: '2026-11-18' }, window)).toEqual({ occurrences: ['2026-12-18', '2027-01-18'], expired: false })
    // The 31st stays the 31st after a short month.
    expect(pinnedOccurrences({ ...PIN, date: '2027-01-31' }, { today: '2027-02-10', to: '2027-04-01' })).toEqual({
      occurrences: ['2027-02-28', '2027-03-31'],
      expired: false,
    })
  })

  it('no pin, or an unreadable one, gives nothing', () => {
    const window = { today: '2026-12-18', to: '2027-02-01' }
    expect(pinnedOccurrences(null, window)).toEqual({ occurrences: [], expired: false })
    expect(pinnedOccurrences({ date: 'soon', amount: 1, repeat: 'monthly' }, window)).toEqual({ occurrences: [], expired: false })
    expect(pinnedOccurrences(PIN, { today: 'x', to: 'y' })).toEqual({ occurrences: [], expired: false })
  })
})

describe('settledThrough', () => {
  const today = '2026-12-18'

  it('audit today gives yesterday', () => {
    expect(settledThrough({ today, lastAuditDate: '2026-12-18' })).toBe('2026-12-17')
    expect(settledThrough({ today, lastAuditDate: '2026-12-19' })).toBe('2026-12-17')
  })

  it('null gives yesterday', () => {
    expect(settledThrough({ today, lastAuditDate: null })).toBe('2026-12-17')
    expect(settledThrough({ today })).toBe('2026-12-17')
    expect(settledThrough({ today, lastAuditDate: 'never' })).toBe('2026-12-17')
  })

  it('audit yesterday gives the day before yesterday', () => {
    expect(settledThrough({ today, lastAuditDate: '2026-12-17' })).toBe('2026-12-16')
  })

  it('an audit a week ago is capped at three days back', () => {
    expect(settledThrough({ today, lastAuditDate: '2026-12-16' })).toBe('2026-12-15')
    expect(settledThrough({ today, lastAuditDate: '2026-12-15' })).toBe('2026-12-15')
    expect(settledThrough({ today, lastAuditDate: '2026-12-11' })).toBe('2026-12-15')
  })
})

describe('findSettlingRow', () => {
  const today = '2026-12-18'
  const occurrence = { date: '2026-12-20', amount: 4400, overdue: false, originalDate: null }
  const rule = { today, lookBackDays: 5, tolerance: 0.05, match: () => true, used: new Set() }
  const row = (id, date, amount, o = {}) => tx(id, date, amount, { recipient: 'Netflix', ...o })

  it('finds a row of about the amount, dated from lookBackDays before the due date to today', () => {
    const rows = [row(1, '2026-12-16', 4400)]
    expect(findSettlingRow(occurrence, rows, rule)).toBe(rows[0])
    expect(findSettlingRow(occurrence, [row(1, '2026-12-15', 4400)], rule)).not.toBeNull()
    expect(findSettlingRow(occurrence, [row(1, '2026-12-14', 4400)], rule)).toBeNull()
    expect(findSettlingRow(occurrence, [row(1, '2026-12-19', 4400)], rule)).toBeNull()
  })

  it('the amount must be within the tolerance of the expected one', () => {
    expect(findSettlingRow(occurrence, [row(1, '2026-12-16', 4620)], rule)).not.toBeNull()
    expect(findSettlingRow(occurrence, [row(1, '2026-12-16', 4180)], rule)).not.toBeNull()
    expect(findSettlingRow(occurrence, [row(1, '2026-12-16', 4621)], rule)).toBeNull()
    expect(findSettlingRow(occurrence, [row(1, '2026-12-16', 4179)], rule)).toBeNull()
  })

  it('match decides, used rows are skipped, and the first row that fits wins', () => {
    const rows = [row(1, '2026-12-16', 4400, { recipient: 'Showmax' }), row(2, '2026-12-17', 4400), row(3, '2026-12-18', 4400)]
    const netflix = (r) => r.recipient === 'Netflix'
    expect(findSettlingRow(occurrence, rows, { ...rule, match: netflix })).toBe(rows[1])
    expect(findSettlingRow(occurrence, rows, { ...rule, match: netflix, used: new Set([2]) })).toBe(rows[2])
    expect(findSettlingRow(occurrence, rows, { ...rule, match: netflix, used: new Set([2, 3]) })).toBeNull()
    expect(findSettlingRow(occurrence, rows, { ...rule, match: () => false })).toBeNull()
  })

  it('only near occurrences are checked: overdue ones and those due within the same number of days', () => {
    const rows = [row(1, '2026-12-18', 4400)]
    expect(findSettlingRow({ ...occurrence, date: '2026-12-23' }, rows, rule)).toBe(rows[0])
    expect(findSettlingRow({ ...occurrence, date: '2026-12-24' }, rows, rule)).toBeNull()
  })

  it('an overdue occurrence is measured from its original date', () => {
    const overdue = { date: today, amount: 4400, overdue: true, originalDate: '2026-12-14' }
    expect(findSettlingRow(overdue, [row(1, '2026-12-09', 4400)], rule)).not.toBeNull()
    expect(findSettlingRow(overdue, [row(1, '2026-12-08', 4400)], rule)).toBeNull()
  })

  it('junk gives null', () => {
    expect(findSettlingRow(null, [row(1, '2026-12-16', 4400)], rule)).toBeNull()
    expect(findSettlingRow(occurrence, null, rule)).toBeNull()
    expect(findSettlingRow(occurrence, [null, row(1, '2026-12-16', 4400)], rule)).not.toBeNull()
    expect(findSettlingRow({ date: 'soon', amount: 4400 }, [row(1, '2026-12-16', 4400)], rule)).toBeNull()
  })
})

describe('buildEvents', () => {
  const today = '2026-12-18'
  const to = addDays(today, HORIZON_MAX_DAYS)

  /** The inputs buildForecast will hand over, built the same way from a ledger. */
  const eventsFor = (rows, { mode = 'live', pin = null, debts = [], goals = [], day = today } = {}) => {
    const p = prep(rows)
    const bills = detectRecurring(
      p.spend.filter((r) => r.transaction_date >= addDays(day, -BILL_LOOKBACK_DAYS)),
      day,
    ).filter((c) => c.type === 'debit')
    const incomes = detectIncome(
      p.income.filter((r) => r.transaction_date >= addDays(day, -INCOME_LOOKBACK_DAYS)),
      day,
    )
    return buildEvents({
      today: day,
      to: addDays(day, HORIZON_MAX_DAYS),
      mode,
      bills,
      incomes,
      pin,
      debts,
      paidByDebt: paidTotals(debts, rows),
      goals,
      transactions: rows,
      prep: p,
      liquidIds: LIQUID,
    })
  }
  const brief = (e) => [e.date, e.direction, e.kind, e.label, e.amount]
  const outs = (built) => built.events.filter((e) => e.direction === 'out')
  const ins = (built) => built.events.filter((e) => e.direction === 'in')

  const rent = (id, date, o = {}) => tx(id, date, 52000, { recipient: 'Landlord', category: 'Rent', ...o })
  const RENT = [rent('r1', '2026-09-14'), rent('r2', '2026-10-14'), rent('r3', '2026-11-14')]

  const salary = (id, date, amount, o = {}) =>
    tx(id, date, amount, { type: 'credit', category: 'Cash Received', recipient: 'Halden Ltd', description: 'Salary', ...o })
  /** The spec's salary: narration changes each month, pay day about the 28th, once two days late. */
  const SALARY = [
    salary('s1', '2026-09-28', 420000, { recipient: null, description: 'September salary' }),
    salary('s2', '2026-10-30', 420000, { recipient: null, description: 'October salary' }),
    salary('s3', '2026-11-27', 455000, { recipient: null, description: 'November salary' }),
  ]

  const AJO = { id: 'ajo1', direction: 'i_owe', kind: 'ajo', counterparty: 'Mama Tolu', contribution: 30000, cycle_size: 10, cycle_position: 4, due_date: '2026-12-15', payout_date: null, principal: 0, amount_paid: 0, settled: false }
  const LOAN = { id: 'loan1', direction: 'i_owe', kind: 'loan', counterparty: 'Uncle Bayo', principal: 120000, amount_paid: 40000, monthly_payment: 20000, due_date: '2026-12-23', settled: false }

  it('an empty ledger gives no events and an empty not-counted list', () => {
    const built = eventsFor([])
    expect(built.events).toEqual([])
    expect(built.settledRowIds).toEqual(new Set())
    expect(built.notCounted).toEqual({
      receivables: [],
      overdueDebts: [],
      undatedDebts: 0,
      lapsedBills: [],
      lapsedIncome: [],
      lateIncome: [],
      pinArrived: null,
      pinExpired: false,
    })
  })

  it('a bill late within slack is due today, and the next one follows', () => {
    const built = eventsFor(RENT)
    expect(built.events).toEqual([
      {
        id: 'bill:landlord::gt::debit:2026-12-15',
        date: today,
        amount: 52000,
        direction: 'out',
        kind: 'bill',
        label: 'Landlord',
        source: 'detected',
        certainty: 'detected',
        overdue: true,
        originalDate: '2026-12-15',
        bankDate: null,
        meta: { key: 'landlord::gt::debit' },
      },
      {
        id: 'bill:landlord::gt::debit:2027-01-15',
        date: '2027-01-15',
        amount: 52000,
        direction: 'out',
        kind: 'bill',
        label: 'Landlord',
        source: 'detected',
        certainty: 'detected',
        overdue: false,
        originalDate: null,
        bankDate: null,
        meta: { key: 'landlord::gt::debit' },
      },
    ])
  })

  it('(a) rent paid last week by an unreviewed LOW transfer is in the cluster, so no overdue rent event appears', () => {
    const paid = rent('r4', '2026-12-14', { category: 'Uncategorized', confidence: 'LOW', reviewed: false })
    const built = eventsFor([...RENT, paid])
    expect(built.events.map(brief)).toEqual([['2027-01-13', 'out', 'bill', 'Landlord', 52000]])
    expect(built.events.some((e) => e.overdue)).toBe(false)
  })

  it('(d) a bill paid from a different wallet this month is dropped and its row id is in settledRowIds', () => {
    const netflix = (id, date, o = {}) => tx(id, date, 4400, { recipient: 'Netflix', category: 'Subscriptions', ...o })
    const cluster = [netflix('n1', '2026-09-15'), netflix('n2', '2026-10-15'), netflix('n3', '2026-11-15')]
    expect(eventsFor(cluster).events.map(brief)).toEqual([
      [today, 'out', 'bill', 'Netflix', 4400],
      ['2027-01-16', 'out', 'bill', 'Netflix', 4400],
    ])

    const built = eventsFor([...cluster, netflix('n4', '2026-12-16', { wallet_id: 'opay' })])
    expect(built.events.map(brief)).toEqual([['2027-01-16', 'out', 'bill', 'Netflix', 4400]])
    expect([...built.settledRowIds]).toEqual(['n4'])

    // A payment to someone else, or of another size, settles nothing.
    expect(eventsFor([...cluster, netflix('n4', '2026-12-16', { wallet_id: 'opay', recipient: 'Showmax' })]).events).toHaveLength(2)
    expect(eventsFor([...cluster, tx('n4', '2026-12-16', 9900, { wallet_id: 'opay', recipient: 'Netflix' })]).events).toHaveLength(2)
  })

  it('a bill more than a cycle late is lapsed and listed, not forecast', () => {
    const gym = (id, date) => tx(id, date, 8000, { recipient: 'I-Fitness', category: 'Personal Care' })
    const built = eventsFor([gym('g1', '2026-10-01'), gym('g2', '2026-10-15'), gym('g3', '2026-10-29')])
    expect(built.events).toEqual([])
    expect(built.notCounted.lapsedBills).toEqual([{ label: 'I-Fitness', lastDate: '2026-10-29' }])
  })

  it('detected income has bankDate = date + lateDays', () => {
    const built = eventsFor(SALARY)
    expect(built.events).toEqual([
      {
        id: 'income:salary::gt:2026-12-28',
        date: '2026-12-28',
        amount: 420000,
        direction: 'in',
        kind: 'income',
        label: 'Salary',
        source: 'detected',
        certainty: 'detected',
        overdue: false,
        originalDate: null,
        bankDate: '2026-12-30',
        meta: { key: 'salary::gt', interval: 'monthly', lateDays: 2 },
      },
      expect.objectContaining({ id: 'income:salary::gt:2027-01-28', date: '2027-01-28', bankDate: '2027-01-30' }),
    ])
    expect(built.notCounted.lateIncome).toEqual([])
  })

  it('late income has bankDate null and is listed in lateIncome', () => {
    const rows = [salary('s1', '2026-09-16', 420000), salary('s2', '2026-10-16', 420000), salary('s3', '2026-11-16', 420000)]
    const built = eventsFor(rows)
    expect(built.events).toEqual([
      {
        id: 'income:halden ltd::gt:2026-12-16',
        date: '2026-12-19',
        amount: 420000,
        direction: 'in',
        kind: 'income',
        label: 'Halden Ltd',
        source: 'detected',
        certainty: 'detected',
        overdue: true,
        originalDate: '2026-12-16',
        bankDate: null,
        meta: { key: 'halden ltd::gt', interval: 'monthly', lateDays: 0, late: true },
      },
      expect.objectContaining({ date: '2027-01-16', overdue: false, bankDate: '2027-01-16' }),
    ])
    expect(built.notCounted.lateIncome).toEqual([{ label: 'Halden Ltd', originalDate: '2026-12-16', amount: 420000 }])
  })

  it('a late income that arrived on another wallet is not expected again', () => {
    const rows = [
      salary('s1', '2026-09-16', 420000),
      salary('s2', '2026-10-16', 420000),
      salary('s3', '2026-11-16', 420000),
      salary('s4', '2026-12-17', 420000, { wallet_id: 'opay' }),
    ]
    const built = eventsFor(rows)
    expect(built.events.map(brief)).toEqual([['2027-01-16', 'in', 'income', 'Halden Ltd', 420000]])
    expect(built.notCounted.lateIncome).toEqual([])
    expect(built.settledRowIds.has('s4')).toBe(true)
  })

  it('income that has missed two cycles is lapsed and listed', () => {
    const gig = (id, date) => salary(id, date, 50000, { recipient: 'Studio Nine', description: 'Weekly retainer' })
    const built = eventsFor([gig('w1', '2026-10-02'), gig('w2', '2026-10-09'), gig('w3', '2026-10-16')])
    expect(built.events).toEqual([])
    expect(built.notCounted.lapsedIncome).toEqual([{ label: 'Studio Nine', lastDate: '2026-10-16' }])
  })

  it('a pinned income is a firm inflow counted on its own date', () => {
    const built = eventsFor([], { pin: { date: '2026-12-20', amount: 420000, repeat: 'none' } })
    expect(built.events).toEqual([
      {
        id: 'pin:2026-12-20',
        date: '2026-12-20',
        amount: 420000,
        direction: 'in',
        kind: 'income',
        label: 'Expected income',
        source: 'pinned',
        certainty: 'firm',
        overdue: false,
        originalDate: null,
        bankDate: '2026-12-20',
        meta: { repeat: 'none' },
      },
    ])
    expect(built.notCounted.pinArrived).toBeNull()
    expect(built.notCounted.pinExpired).toBe(false)
  })

  it('(b) a pinned income that arrived two days early is not added again and pinArrived is set', () => {
    const arrived = salary('p1', today, 415000, { recipient: 'Client', description: 'Invoice 14' })
    const built = eventsFor([arrived], { pin: { date: '2026-12-20', amount: 420000, repeat: 'none' } })
    expect(built.events).toEqual([])
    expect(built.notCounted.pinArrived).toEqual({ date: today, amount: 415000 })
    expect(built.settledRowIds.has('p1')).toBe(true)

    // A credit of another size is not the pinned money.
    const small = salary('p2', today, 90000, { recipient: 'Client' })
    const still = eventsFor([small], { pin: { date: '2026-12-20', amount: 420000, repeat: 'none' } })
    expect(still.events.map(brief)).toEqual([['2026-12-20', 'in', 'income', 'Expected income', 420000]])
    expect(still.notCounted.pinArrived).toBeNull()
  })

  it('a one-off pin whose date has passed gives no event and says so', () => {
    const built = eventsFor([], { pin: { date: '2026-12-10', amount: 420000, repeat: 'none' } })
    expect(built.events).toEqual([])
    expect(built.notCounted.pinExpired).toBe(true)
  })

  it('a monthly pin replaces detected income within 10 days', () => {
    const built = eventsFor(SALARY, { pin: { date: '2026-12-25', amount: 400000, repeat: 'monthly' } })
    expect(built.events.map((e) => [e.date, e.source, e.amount, e.bankDate])).toEqual([
      ['2026-12-25', 'pinned', 400000, '2026-12-25'],
      ['2027-01-25', 'pinned', 400000, '2027-01-25'],
    ])
  })

  it('a one-off pin of a different amount does not replace the salary 6 days later', () => {
    const built = eventsFor(SALARY, { pin: { date: '2026-12-22', amount: 150000, repeat: 'none' } })
    expect(built.events.map((e) => [e.date, e.source, e.amount])).toEqual([
      ['2026-12-22', 'pinned', 150000],
      ['2026-12-28', 'detected', 420000],
      ['2027-01-28', 'detected', 420000],
    ])
  })

  it('a one-off pin of about the salary replaces only the cycle it sits beside', () => {
    const built = eventsFor(SALARY, { pin: { date: '2026-12-24', amount: 430000, repeat: 'none' } })
    expect(built.events.map((e) => [e.date, e.source, e.amount])).toEqual([
      ['2026-12-24', 'pinned', 430000],
      ['2027-01-28', 'detected', 420000],
    ])
  })

  it('a pin that has arrived still stands in for the detected income of the same cycle', () => {
    // The salary came early with a narration the detector does not tie to the cluster.
    const arrived = salary('p1', today, 420000, { recipient: null, description: 'HLD/PAYROLL/1218' })
    const built = eventsFor([...SALARY, arrived], { pin: { date: '2026-12-20', amount: 420000, repeat: 'none' } })
    expect(built.notCounted.pinArrived).toEqual({ date: today, amount: 420000 })
    expect(built.events.map((e) => [e.date, e.source])).toEqual([['2027-01-28', 'detected']])
  })

  it('(c) an ajo contribution due 3 days ago is due today, unless a matching debit is in the ledger', () => {
    const without = eventsFor([], { debts: [AJO] })
    expect(without.events).toEqual([
      {
        id: 'ajo:ajo1:2026-12-15',
        date: today,
        amount: 30000,
        direction: 'out',
        kind: 'ajo',
        label: 'Mama Tolu',
        source: 'debt',
        certainty: 'firm',
        overdue: true,
        originalDate: '2026-12-15',
        bankDate: null,
        meta: { debtId: 'ajo1' },
      },
    ])

    const paid = tx('a1', '2026-12-16', 30000, { category: 'Ajo / Esusu', recipient: 'Tolu Adeyemi' })
    const built = eventsFor([paid], { debts: [AJO] })
    expect(built.events).toEqual([])
    expect(built.settledRowIds.has('a1')).toBe(true)

    // By payee, when the bank prints the name the debt carries.
    const byPayee = tx('a2', '2026-12-16', 30000, { category: 'Uncategorized', recipient: 'NIP/MAMA TOLU/1216' })
    expect(eventsFor([byPayee], { debts: [{ ...AJO, match_payee: 'Mama Tolu' }] }).events).toEqual([])
    expect(eventsFor([byPayee], { debts: [AJO] }).events).toHaveLength(1)

    // A debit linked to another debt, a loan repayment, or a credit does not settle it.
    expect(eventsFor([{ ...paid, debt_id: 'other' }], { debts: [AJO] }).events).toHaveLength(1)
    expect(eventsFor([{ ...paid, category: 'Loan Repayment' }], { debts: [AJO] }).events).toHaveLength(1)
    expect(eventsFor([{ ...paid, type: 'credit' }], { debts: [AJO] }).events).toHaveLength(1)
    expect(eventsFor([{ ...paid, wallet_id: 'piggy' }], { debts: [AJO] }).events).toHaveLength(1)
  })

  it('(c) a loan instalment due in 5 days with a linked payment yesterday is dropped', () => {
    expect(eventsFor([], { debts: [LOAN] }).events.map(brief)).toEqual([
      ['2026-12-23', 'out', 'debt', 'Uncle Bayo', 20000],
      ['2027-01-23', 'out', 'debt', 'Uncle Bayo', 20000],
    ])
    const paid = tx('l1', '2026-12-17', 20000, { category: 'Loan Repayment', recipient: 'Bayo A.', debt_id: 'loan1' })
    const built = eventsFor([paid], { debts: [LOAN] })
    expect(built.events.map(brief)).toEqual([['2027-01-23', 'out', 'debt', 'Uncle Bayo', 20000]])
    expect(built.settledRowIds.has('l1')).toBe(true)
  })

  it('each row settles at most one occurrence', () => {
    const second = { ...AJO, id: 'ajo2', counterparty: 'Office ajo' }
    const paid = tx('a1', '2026-12-16', 30000, { category: 'Ajo / Esusu', recipient: 'Collector' })
    const built = eventsFor([paid], { debts: [AJO, second] })
    expect(built.events.map(brief)).toEqual([[today, 'out', 'ajo', 'Office ajo', 30000]])
    expect([...built.settledRowIds]).toEqual(['a1'])
  })

  it('an ajo payout is an inflow counted on its own date, dropped once it has arrived', () => {
    const debts = [{ ...AJO, due_date: null, payout_date: '2026-12-22' }]
    expect(eventsFor([], { debts }).events).toEqual([
      expect.objectContaining({ id: 'payout:ajo1:2026-12-22', date: '2026-12-22', amount: 300000, direction: 'in', kind: 'payout', label: 'Mama Tolu payout', bankDate: '2026-12-22' }),
    ])
    const arrived = salary('po', '2026-12-17', 300000, { recipient: 'Tolu Adeyemi', description: 'Ajo' })
    expect(eventsFor([arrived], { debts }).events).toEqual([])
  })

  it('a debt-linked cluster is relabelled, capped by the outstanding amount, and suppresses the debt\'s own event', () => {
    const pay = (id, date) => tx(id, date, 20000, { category: 'Loan Repayment', recipient: 'Bayo Adewale', debt_id: 'loan1' })
    const rows = [pay('l1', '2026-09-20'), pay('l2', '2026-10-20'), pay('l3', '2026-11-20')]
    // 90,000 borrowed, 60,000 repaid through the ledger: 30,000 left.
    const debt = { ...LOAN, principal: 90000, amount_paid: 0, due_date: '2026-12-20' }
    const built = eventsFor(rows, { debts: [debt] })
    expect(built.events).toEqual([
      {
        id: 'bill:bayo adewale::gt::debit:2026-12-21',
        date: '2026-12-21',
        amount: 20000,
        direction: 'out',
        kind: 'debt',
        label: 'Uncle Bayo',
        source: 'detected',
        certainty: 'detected',
        overdue: false,
        originalDate: null,
        bankDate: null,
        meta: { key: 'bayo adewale::gt::debit', debtId: 'loan1' },
      },
      expect.objectContaining({ date: '2027-01-21', amount: 10000, kind: 'debt', label: 'Uncle Bayo' }),
    ])

    // Fully repaid: the habit is not forecast at all.
    expect(eventsFor(rows, { debts: [{ ...debt, principal: 60000 }] }).events).toEqual([])
  })

  it('a cluster linked to a rotating debt is capped at the rounds left, and keeps the payout', () => {
    const pay = (id, date) => tx(id, date, 30000, { category: 'Ajo / Esusu', recipient: 'Tolu Adeyemi', debt_id: 'ajo1' })
    const rows = [pay('a1', '2026-11-27'), pay('a2', '2026-12-04'), pay('a3', '2026-12-11')]
    const debt = { ...AJO, cycle_position: 8, due_date: today, payout_date: '2027-01-05' }
    const built = eventsFor(rows, { debts: [debt] })
    expect(built.events.map(brief)).toEqual([
      [today, 'out', 'ajo', 'Mama Tolu', 30000],
      ['2026-12-25', 'out', 'ajo', 'Mama Tolu', 30000],
      ['2027-01-01', 'out', 'ajo', 'Mama Tolu', 30000],
      ['2027-01-05', 'in', 'payout', 'Mama Tolu payout', 300000],
    ])
    expect(outs(built).every((e) => e.meta.debtId === 'ajo1' && e.source === 'detected')).toBe(true)

    // With no cycle size the number of rounds is not known: every occurrence stays.
    const open = eventsFor(rows, { debts: [{ ...debt, cycle_size: null, payout_date: null }] })
    expect(outs(open)).toHaveLength(7)
  })

  it('an unlinked bill within 5% and 5 days of a debt event is dropped once', () => {
    const pay = (id, date) => tx(id, date, 20000, { category: 'Miscellaneous', recipient: 'Bayo Adewale' })
    const rows = [pay('l1', '2026-09-20'), pay('l2', '2026-10-20'), pay('l3', '2026-11-20')]
    expect(eventsFor(rows).events.map(brief)).toEqual([
      ['2026-12-21', 'out', 'bill', 'Bayo Adewale', 20000],
      ['2027-01-21', 'out', 'bill', 'Bayo Adewale', 20000],
    ])

    const oneOff = { ...LOAN, principal: 20500, amount_paid: 0, monthly_payment: null, due_date: '2026-12-24' }
    expect(eventsFor(rows, { debts: [oneOff] }).events.map(brief)).toEqual([
      ['2026-12-24', 'out', 'debt', 'Uncle Bayo', 20500],
      ['2027-01-21', 'out', 'bill', 'Bayo Adewale', 20000],
    ])

    // Too far apart in days, or in amount: both stay.
    expect(eventsFor(rows, { debts: [{ ...oneOff, due_date: '2026-12-27' }] }).events).toHaveLength(3)
    expect(eventsFor(rows, { debts: [{ ...oneOff, principal: 26000 }] }).events).toHaveLength(3)
  })

  it('goal commitments are outflows in live mode', () => {
    const goal = { id: 'g1', title: 'Emergency fund', metric: 'save_at_least', period: 'weekly', target_date: '2026-12-14', target_amount: 20000, completed: false }
    const saved = tx('sv', '2026-12-15', 5000, { category: 'Savings Transfer' })
    const built = eventsFor([saved], { goals: [goal] })
    expect(built.events).toEqual([
      {
        id: 'goal:g1:2026-12-20',
        date: '2026-12-20',
        amount: 15000,
        direction: 'out',
        kind: 'goal',
        label: 'Emergency fund',
        source: 'goal',
        certainty: 'firm',
        overdue: false,
        originalDate: null,
        bankDate: null,
        meta: { goalId: 'g1', period: 'weekly' },
      },
    ])
  })

  it('money owed to me, long-overdue loans and undated debts are listed, not counted', () => {
    const debts = [
      { id: 'd1', direction: 'owed_to_me', kind: 'loan', counterparty: 'Kunle', principal: 15000, amount_paid: 0, due_date: '2026-12-28' },
      { id: 'd2', direction: 'i_owe', kind: 'loan', counterparty: 'Shop credit', principal: 9000, amount_paid: 0, due_date: '2026-10-20' },
      { id: 'd3', direction: 'i_owe', kind: 'loan', counterparty: 'Sister', principal: 5000, amount_paid: 0, due_date: null },
    ]
    const built = eventsFor([], { debts })
    expect(built.events).toEqual([])
    expect(built.notCounted.receivables).toEqual([{ debtId: 'd1', label: 'Kunle', amount: 15000, date: '2026-12-28' }])
    expect(built.notCounted.overdueDebts).toEqual([{ debtId: 'd2', label: 'Shop credit', amount: 9000, date: '2026-10-20' }])
    expect(built.notCounted.undatedDebts).toBe(1)
  })

  it('replay mode has no debt, goal or pin events', () => {
    const goal = { id: 'g1', title: 'Emergency fund', metric: 'save_at_least', period: 'weekly', target_date: '2026-12-14', target_amount: 20000, completed: false }
    const options = { pin: { date: '2026-12-10', amount: 420000, repeat: 'none' }, debts: [AJO, LOAN, { id: 'd3', direction: 'i_owe', kind: 'loan', principal: 5000 }], goals: [goal] }
    const live = eventsFor([...RENT, ...SALARY], options)
    expect(live.events.map((e) => e.source).sort()).toEqual(['debt', 'debt', 'debt', 'detected', 'detected', 'detected', 'detected', 'goal'])
    expect(live.notCounted.pinExpired).toBe(true)
    expect(live.notCounted.undatedDebts).toBe(1)

    const replay = eventsFor([...RENT, ...SALARY], { ...options, mode: 'replay' })
    expect(replay.events.map(brief)).toEqual([
      [today, 'out', 'bill', 'Landlord', 52000],
      ['2026-12-28', 'in', 'income', 'Salary', 420000],
      ['2027-01-15', 'out', 'bill', 'Landlord', 52000],
      ['2027-01-28', 'in', 'income', 'Salary', 420000],
    ])
    expect(replay.notCounted).toEqual({
      receivables: [],
      overdueDebts: [],
      undatedDebts: 0,
      lapsedBills: [],
      lapsedIncome: [],
      lateIncome: [],
      pinArrived: null,
      pinExpired: false,
    })
  })

  it('events are sorted by date, with inflows first on a day, then by label', () => {
    const bill = (label, nextExpected) => ({ key: `${label.toLowerCase()}::gt::debit`, label, type: 'debit', amount: 1000, interval: 'monthly', lastDate: addDays(nextExpected, -30), nextExpected })
    const income = { key: 'pay::gt', label: 'Pay', type: 'credit', amount: 5000, interval: 'monthly', lastDate: '2026-11-20', nextExpected: '2026-12-20', stepDays: 30, anchorDay: null, lateDays: 0 }
    const built = buildEvents({
      today,
      to,
      mode: 'live',
      bills: [bill('Zeta', '2026-12-20'), bill('Alpha', '2026-12-20'), bill('Early', '2026-12-19'), { ...bill('Refund', '2026-12-19'), type: 'credit' }],
      incomes: [income],
      prep: prep([]),
      liquidIds: LIQUID,
    })
    expect(built.events.map((e) => [e.date, e.label])).toEqual([
      ['2026-12-19', 'Early'],
      ['2026-12-20', 'Pay'],
      ['2026-12-20', 'Alpha'],
      ['2026-12-20', 'Zeta'],
      ['2027-01-18', 'Early'],
      ['2027-01-19', 'Pay'],
      ['2027-01-19', 'Alpha'],
      ['2027-01-19', 'Zeta'],
    ])
    expect(ins(built)).toHaveLength(2)
  })

  it('every event lies between today and the horizon', () => {
    const built = eventsFor([...RENT, ...SALARY], { debts: [AJO, LOAN], pin: { date: '2026-12-27', amount: 420000, repeat: 'monthly' } })
    expect(built.events.length).toBeGreaterThan(4)
    for (const e of built.events) {
      expect(e.date >= today && e.date <= to).toBe(true)
      expect(Object.keys(e)).toEqual(['id', 'date', 'amount', 'direction', 'kind', 'label', 'source', 'certainty', 'overdue', 'originalDate', 'bankDate', 'meta'])
    }
  })

  it('junk input gives no events and does not throw', () => {
    expect(buildEvents().events).toEqual([])
    expect(buildEvents({ today: 'x', to: 'y' }).events).toEqual([])
    expect(buildEvents({ today, to, bills: [null, {}], incomes: [null, {}], debts: [null], goals: [null], pin: { date: 'soon' } }).events).toEqual([])
  })
})

describe('chooseHorizon', () => {
  const today = '2026-12-18'

  it('runs a week past the arrival: in 9 days gives 16', () => {
    expect(chooseHorizon({ today, arrivalDate: '2026-12-27' })).toEqual({ days: 16, end: '2027-01-03', mode: 'arrival' })
  })

  it('is never shorter than two weeks: arrival in 3 days gives 14', () => {
    expect(chooseHorizon({ today, arrivalDate: '2026-12-21' })).toEqual({ days: 14, end: '2027-01-01', mode: 'arrival' })
    expect(chooseHorizon({ today, arrivalDate: today })).toEqual({ days: 14, end: '2027-01-01', mode: 'arrival' })
  })

  it('arrival in 36 days gives 43, and 38 days is the last one looked at', () => {
    expect(chooseHorizon({ today, arrivalDate: '2027-01-23' })).toEqual({ days: 43, end: '2027-01-30', mode: 'arrival' })
    expect(chooseHorizon({ today, arrivalDate: '2027-01-25' })).toEqual({ days: 45, end: '2027-02-01', mode: 'arrival' })
  })

  it('an arrival in 40 days, or in the past, is ignored', () => {
    expect(chooseHorizon({ today, arrivalDate: '2027-01-27' }).mode).toBe('monthEnd')
    expect(chooseHorizon({ today, arrivalDate: '2027-01-26' }).mode).toBe('monthEnd')
    expect(chooseHorizon({ today, arrivalDate: '2026-12-17' }).mode).toBe('monthEnd')
    expect(chooseHorizon({ today, arrivalDate: 'soon' }).mode).toBe('monthEnd')
  })

  it('18 Dec with no arrival gives 13 days to 31 Dec', () => {
    expect(chooseHorizon({ today, arrivalDate: null })).toEqual({ days: 13, end: '2026-12-31', mode: 'monthEnd' })
    expect(chooseHorizon({ today })).toEqual({ days: 13, end: '2026-12-31', mode: 'monthEnd' })
    expect(chooseHorizon({ today: '2026-12-21' })).toEqual({ days: 10, end: '2026-12-31', mode: 'monthEnd' })
    expect(chooseHorizon({ today: '2026-12-01' })).toEqual({ days: 30, end: '2026-12-31', mode: 'monthEnd' })
  })

  it('25 Dec gives 30 days: the month end is too close to be a horizon', () => {
    expect(chooseHorizon({ today: '2026-12-25' })).toEqual({ days: 30, end: '2027-01-24', mode: 'days30' })
    expect(chooseHorizon({ today: '2026-12-22' })).toEqual({ days: 30, end: '2027-01-21', mode: 'days30' })
    expect(chooseHorizon({ today: '2026-12-31' })).toEqual({ days: 30, end: '2027-01-30', mode: 'days30' })
  })
})

/** The spec's worked example: Friday 18 Dec 2026, salary on the 27th. */
const EXAMPLE = {
  today: '2026-12-18',
  startBalance: 212860,
  typicalDaily: 9000,
  sd: 4000,
  horizonDays: 16,
  horizonEnd: '2027-01-03',
}
const DSTV = { id: 'bill:dstv', date: '2026-12-20', amount: 15700, direction: 'out', kind: 'bill', label: 'DSTV', bankDate: null }
const LANDLORD = { id: 'bill:landlord', date: '2026-12-24', amount: 52000, direction: 'out', kind: 'bill', label: 'Landlord', bankDate: null }
const HALDEN = { id: 'income:halden', date: '2026-12-27', amount: 420000, direction: 'in', kind: 'income', label: 'Halden Ltd', bankDate: '2026-12-27' }
const GOAL = { id: 'goal:g1', date: '2026-12-28', amount: 20000, direction: 'out', kind: 'goal', label: 'Emergency fund', bankDate: null }
const EXAMPLE_EVENTS = [DSTV, LANDLORD, HALDEN, GOAL]
const projectExample = (over = {}) =>
  projectBalance({
    startBalance: EXAMPLE.startBalance,
    today: EXAMPLE.today,
    horizonDays: EXAMPLE.horizonDays,
    events: EXAMPLE_EVENTS,
    typicalDaily: EXAMPLE.typicalDaily,
    sd: EXAMPLE.sd,
    ...over,
  })
const onDate = (days, date) => days.find((d) => d.date === date)

describe('projectBalance', () => {
  it('the worked example (live defaults)', () => {
    const days = projectExample()
    expect(days).toHaveLength(17)
    expect(days.map((d) => d.i)).toEqual(Array.from({ length: 17 }, (_, i) => i))
    expect(days[0].date).toBe('2026-12-18')
    expect(days[16].date).toBe('2027-01-03')

    const value = (date) => onDate(days, date).value
    expect(value('2026-12-18')).toBe(203860)
    expect(value('2026-12-19')).toBe(194860)
    expect(value('2026-12-20')).toBe(170160)
    expect(onDate(days, '2026-12-20').pre).toBe(185860)
    expect(value('2026-12-24')).toBe(82160)
    expect(value('2026-12-26')).toBe(64160)
    expect(value('2026-12-27')).toBe(475160)
    expect(onDate(days, '2026-12-27').pre).toBe(55160)
    expect(onDate(days, '2026-12-27').trough).toBe(55160)
    expect(value('2026-12-28')).toBe(446160)
    expect(value('2027-01-03')).toBe(392160)
  })

  it('each day carries its own events, and money out lands before money in', () => {
    const days = projectExample()
    expect(onDate(days, '2026-12-19')).toMatchObject({ inflow: 0, outflow: 0, events: [] })
    expect(onDate(days, '2026-12-20')).toMatchObject({ pre: 185860, trough: 170160, value: 170160, inflow: 0, outflow: 15700 })
    expect(onDate(days, '2026-12-20').events).toEqual([DSTV])
    expect(onDate(days, '2026-12-27').events).toEqual([HALDEN])
    expect(onDate(days, '2026-12-27')).toMatchObject({ inflow: 420000, outflow: 0 })

    const sameDay = projectExample({ events: [HALDEN, { ...LANDLORD, date: '2026-12-27' }] })
    expect(onDate(sameDay, '2026-12-27')).toMatchObject({ pre: 122860, trough: 70860, value: 490860, inflow: 420000, outflow: 52000 })
  })

  it('the usual range widens with the square root of the days ahead', () => {
    const days = projectExample()
    expect(days[0].low).toBe(199860)
    expect(days[0].high).toBe(207860)
    expect(days[4].date).toBe('2026-12-22')
    expect(days[4].low).toBeCloseTo(143215.73, 2)
    expect(days[4].high).toBeCloseTo(161104.27, 2)
    for (const d of days) expect(d.high - d.value).toBeCloseTo(4000 * Math.sqrt(d.i + 1), 6)
    const wide = projectExample({ z: 2 })
    expect(wide[0].low).toBe(195860)
  })

  it('with dayZeroSpend 0 and openDays 0, day 0 is the start balance with no range', () => {
    const days = projectExample({ dayZeroSpend: 0, openDays: 0 })
    expect(days[0].value).toBe(EXAMPLE.startBalance)
    expect(days[0].low).toBe(days[0].high)
    expect(days[0].low).toBe(EXAMPLE.startBalance)
    expect(days[1].value).toBe(203860)
  })

  it('a day-zero spend below the usual day is taken as given', () => {
    const days = projectExample({ dayZeroSpend: 2500, events: [] })
    expect(days[0].value).toBe(210360)
    expect(days[1].value).toBe(201360)
  })

  it('no usual spend and no spread: flat, with no range', () => {
    const days = projectBalance({ startBalance: 5000, today: '2026-12-18', horizonDays: 3, events: [], typicalDaily: 0, sd: 0 })
    expect(days.map((d) => [d.value, d.low, d.high])).toEqual([
      [5000, 5000, 5000],
      [5000, 5000, 5000],
      [5000, 5000, 5000],
      [5000, 5000, 5000],
    ])
  })

  it('a negative start balance still projects', () => {
    const days = projectBalance({ startBalance: -4000, today: '2026-12-18', horizonDays: 2, events: [], typicalDaily: 1000, sd: 0 })
    expect(days.map((d) => d.value)).toEqual([-5000, -6000, -7000])
  })

  it('events outside the horizon are ignored, and junk gives []', () => {
    const days = projectExample({ horizonDays: 1 })
    expect(days).toHaveLength(2)
    expect(days.flatMap((d) => d.events)).toEqual([])
    expect(projectBalance({ startBalance: 1, today: 'x', horizonDays: 3 })).toEqual([])
    expect(projectBalance({ startBalance: 1, today: '2026-12-18', horizonDays: -1 })).toEqual([])
    expect(projectBalance({ startBalance: 1, today: '2026-12-18' })).toEqual([])
    expect(projectBalance()).toEqual([])
    expect(projectBalance({ startBalance: 1, today: '2026-12-18', horizonDays: 0, events: [null, {}] })).toHaveLength(1)
  })
})

describe('a live forecast equals a replay from the day before', () => {
  const liveFrom18 = () => projectBalance({ startBalance: 100000, today: '2026-12-18', horizonDays: 5, events: [], typicalDaily: 9000, sd: 4000 })
  const replayFrom17 = () =>
    projectBalance({
      startBalance: 100000,
      today: '2026-12-17',
      horizonDays: 6,
      events: [],
      typicalDaily: 9000,
      sd: 4000,
      dayZeroSpend: 0,
      openDays: 0,
    })

  it('live from 18 Dec', () => {
    const live = liveFrom18()
    expect(live[0]).toMatchObject({ date: '2026-12-18', value: 91000, low: 87000, high: 95000 })
    expect(onDate(live, '2026-12-23').value).toBe(46000)
  })

  it('replay from 17 Dec gives the same values and ranges on the same dates', () => {
    const replay = replayFrom17()
    expect(replay[0]).toMatchObject({ date: '2026-12-17', value: 100000, low: 100000, high: 100000 })
    const brief = (d) => [d.date, d.value, d.low, d.high]
    expect(replay.slice(1).map(brief)).toEqual(liveFrom18().map(brief))
  })

  it('holds with dated events too', () => {
    const events = [DSTV, HALDEN]
    const a = projectBalance({ startBalance: 100000, today: '2026-12-18', horizonDays: 12, events, typicalDaily: 9000, sd: 4000 })
    const b = projectBalance({ startBalance: 100000, today: '2026-12-17', horizonDays: 13, events, typicalDaily: 9000, sd: 4000, dayZeroSpend: 0, openDays: 0 })
    const brief = (d) => [d.date, d.pre, d.trough, d.value, d.low, d.high]
    expect(b.slice(1).map(brief)).toEqual(a.map(brief))
  })
})

describe('lowPoint', () => {
  it('on the example is the morning the salary lands', () => {
    expect(lowPoint(projectExample())).toEqual({ date: '2026-12-27', value: 55160, i: 9, beforeInflow: true })
  })

  it('the band low is the trough less that day\'s spread, at its own minimum', () => {
    const low = lowPoint(projectExample(), { band: true })
    expect(low.date).toBe('2026-12-27')
    expect(low.i).toBe(9)
    expect(low.value).toBeCloseTo(42510.89, 2)
    expect(low.beforeInflow).toBe(true)

    // A slow decline with a wide spread: the band can bottom out later than the line does.
    const days = projectBalance({ startBalance: 10000, today: '2026-12-18', horizonDays: 6, events: [{ ...HALDEN, date: '2026-12-20', amount: 500 }], typicalDaily: 100, sd: 3000 })
    expect(lowPoint(days).date).toBe('2026-12-20')
    expect(lowPoint(days, { band: true }).date).toBe('2026-12-24')
  })

  it('the earliest day wins a tie', () => {
    const events = [{ ...HALDEN, date: '2026-12-20', amount: 9000 }, { ...HALDEN, date: '2026-12-21', amount: 9000 }]
    const days = projectBalance({ startBalance: 50000, today: '2026-12-18', horizonDays: 3, events, typicalDaily: 9000, sd: 0 })
    expect(days.map((d) => d.trough)).toEqual([41000, 32000, 23000, 23000])
    expect(lowPoint(days)).toEqual({ date: '2026-12-20', value: 23000, i: 2, beforeInflow: true })
  })

  it('with no inflow it is the last day', () => {
    const days = projectExample({ events: [DSTV, LANDLORD] })
    expect(lowPoint(days)).toEqual({ date: '2027-01-03', value: 212860 - 17 * 9000 - 67700, i: 16, beforeInflow: false })
  })

  it('no days gives null', () => {
    expect(lowPoint([])).toBeNull()
    expect(lowPoint(null)).toBeNull()
    expect(lowPoint([], { band: true })).toBeNull()
  })
})

describe('firstBelowZero', () => {
  it('is null when the balance never goes below zero', () => {
    expect(firstBelowZero(projectExample())).toBeNull()
    expect(firstBelowZero([])).toBeNull()
    expect(firstBelowZero(null)).toBeNull()
    // Exactly zero is not below zero.
    const days = projectBalance({ startBalance: 27000, today: '2026-12-18', horizonDays: 2, events: [], typicalDaily: 9000, sd: 0 })
    expect(days[2].trough).toBe(0)
    expect(firstBelowZero(days)).toBeNull()
  })

  it('is the first date otherwise, even when money arrives later that day', () => {
    const days = projectExample({ startBalance: 150000 })
    // 150,000 less eight days at 9,000 and the two bills is 10,300 on the 25th and 1,300 on the 26th.
    expect(firstBelowZero(days)).toEqual({ date: '2026-12-27', value: -7700, i: 9 })
    const deeper = projectExample({ startBalance: 100000 })
    expect(firstBelowZero(deeper)).toEqual({ date: '2026-12-24', value: -30700, i: 6 })
  })
})

describe('dailyAllowance', () => {
  const allow = (events, over = {}) =>
    dailyAllowance({
      startBalance: EXAMPLE.startBalance,
      today: EXAMPLE.today,
      events,
      horizonEnd: EXAMPLE.horizonEnd,
      typicalDaily: EXAMPLE.typicalDaily,
      ...over,
    })

  it('on the example: what can be spent each day until the salary lands', () => {
    expect(allow(EXAMPLE_EVENTS)).toEqual({
      perDay: 14516,
      days: 10,
      until: '2026-12-27',
      untilKind: 'income',
      untilEvent: HALDEN,
      committed: 67700,
      short: false,
      shortBy: 0,
      tight: false,
      lastsUntil: null,
    })
  })

  it('headline and chart agree: spending exactly the allowance puts the trough at the binding date at zero', () => {
    const { perDay, until } = allow(EXAMPLE_EVENTS)
    const days = projectExample({ typicalDaily: perDay, dayZeroSpend: perDay })
    expect(onDate(days, until).trough).toBe(0)
    expect(lowPoint(days)).toMatchObject({ date: until, value: 0 })
    expect(firstBelowZero(days)).toBeNull()
  })

  it('income that has come up to two days late is counted on from then', () => {
    const late = EXAMPLE_EVENTS.map((e) => (e === HALDEN ? { ...HALDEN, bankDate: '2026-12-29' } : e))
    expect(allow(late)).toMatchObject({ perDay: 10430, days: 12, until: '2026-12-29', untilKind: 'income', committed: 87700, short: false })
  })

  it('a small credit before the salary is a checkpoint only: the salary date still binds', () => {
    const small = { id: 'income:gig', date: '2026-12-20', amount: 6000, direction: 'in', kind: 'income', label: 'Gig', bankDate: '2026-12-20' }
    const out = allow([small, ...EXAMPLE_EVENTS])
    expect(out.until).toBe('2026-12-27')
    expect(out.perDay).toBe(15116)
    expect(out.untilEvent).toBe(HALDEN)
  })

  it('income that is already late is not counted on: the horizon end binds', () => {
    const late = EXAMPLE_EVENTS.map((e) => (e === HALDEN ? { ...HALDEN, date: '2026-12-19', bankDate: null } : e))
    expect(allow(late)).toEqual({
      perDay: 7362,
      days: 17,
      until: '2027-01-03',
      untilKind: 'end',
      untilEvent: null,
      committed: 87700,
      short: false,
      shortBy: 0,
      tight: true,
      // 212,860 - 87,700 = 125,160 without Halden's 420,000: thirteen usual days.
      lastsUntil: '2026-12-30',
    })
  })

  it('committed above the balance gives perDay 0, short and shortBy', () => {
    expect(allow(EXAMPLE_EVENTS, { startBalance: 50000 })).toMatchObject({
      perDay: 0,
      days: 10,
      until: '2026-12-27',
      committed: 67700,
      short: true,
      shortBy: 17700,
      tight: false,
    })
  })

  it('a negative start balance is short from today', () => {
    expect(allow([], { startBalance: -5000 })).toMatchObject({ perDay: 0, short: true, shortBy: 5000, untilKind: 'end', lastsUntil: null })
  })

  it('perDay below the usual day is tight', () => {
    expect(allow(EXAMPLE_EVENTS, { startBalance: 150000 })).toMatchObject({ perDay: 8230, short: false, tight: true })
    expect(allow(EXAMPLE_EVENTS, { startBalance: 157700 })).toMatchObject({ perDay: 9000, short: false, tight: false })
  })

  it('a payout that binds says so', () => {
    const payout = { id: 'payout:ajo1', date: '2026-12-22', amount: 300000, direction: 'in', kind: 'payout', label: 'Mama Tolu payout', bankDate: '2026-12-22' }
    const out = allow([payout, DSTV], { startBalance: 40000 })
    expect(out).toMatchObject({ perDay: 4860, days: 5, until: '2026-12-22', untilKind: 'payout', committed: 15700 })
    expect(out.untilEvent).toBe(payout)
  })

  it('with no inflow untilKind is end and lastsUntil is start divided by typical days from today', () => {
    const out = allow([], { startBalance: 90000, horizonEnd: '2026-12-31' })
    expect(out).toEqual({
      perDay: 6428,
      days: 14,
      until: '2026-12-31',
      untilKind: 'end',
      untilEvent: null,
      committed: 0,
      short: false,
      shortBy: 0,
      tight: true,
      // Ten days at 9,000, today included: 18 to 27 Dec.
      lastsUntil: '2026-12-27',
    })
    // Payments due before the end come off first.
    expect(allow([DSTV, LANDLORD], { startBalance: 90000, horizonEnd: '2026-12-31' }).lastsUntil).toBe('2026-12-19')
  })

  it('lastsUntil is null when it would be before today, more than a year out, or there is no usual day', () => {
    expect(allow([], { startBalance: 5000 }).lastsUntil).toBeNull()
    expect(allow([], { startBalance: 9000 }).lastsUntil).toBe('2026-12-18')
    expect(allow([], { startBalance: 9000 * 366 }).lastsUntil).toBe('2027-12-18')
    expect(allow([], { startBalance: 9000 * 367 }).lastsUntil).toBeNull()
    expect(allow([], { startBalance: 90000, typicalDaily: 0 }).lastsUntil).toBeNull()
    expect(allow(EXAMPLE_EVENTS).lastsUntil).toBeNull()
  })

  it('money counted on after the horizon, and events outside it, change nothing', () => {
    const beyond = { ...HALDEN, date: '2027-01-02', bankDate: '2027-01-05' }
    const past = { ...LANDLORD, date: '2026-12-17' }
    const after = { ...LANDLORD, date: '2027-01-04' }
    expect(allow([DSTV, beyond, past, after])).toMatchObject({ until: '2027-01-03', untilKind: 'end', committed: 15700, perDay: Math.floor((212860 - 15700) / 17) })
  })

  it('junk gives a zero allowance and does not throw', () => {
    const zero = { perDay: 0, days: 0, until: null, untilKind: 'end', untilEvent: null, committed: 0, short: false, shortBy: 0, tight: false, lastsUntil: null }
    expect(dailyAllowance()).toEqual(zero)
    expect(dailyAllowance({ startBalance: 1000, today: 'x', horizonEnd: 'y', events: [] })).toEqual(zero)
    expect(dailyAllowance({ startBalance: 1000, today: '2026-12-18', horizonEnd: '2026-12-17', events: [] })).toEqual(zero)
    expect(allow([null, {}, { direction: 'in', amount: 5 }]).perDay).toBe(Math.floor(212860 / 17))
  })
})

/** A balance snapshot as snapshot.mjs writes it: dated D, written at 10:00 UTC on D+1. */
const snap = (date, byWallet, o = {}) => ({
  snapshot_date: date,
  total_balance: Object.values(byWallet || {}).reduce((sum, v) => sum + Number(v), 0),
  by_wallet: byWallet,
  created_at: `${addDays(date, 1)}T10:00:00Z`,
  ...o,
})

describe('snapshotUsable', () => {
  it('a snapshot created at 10:00 UTC the next day is usable', () => {
    expect(snapshotUsable(snap('2026-12-10', { gt: 100000 }))).toBe(true)
  })

  it('one created two days later is not (the old script ran late)', () => {
    expect(snapshotUsable(snap('2026-12-10', { gt: 100000 }, { created_at: '2026-12-12T10:00:00Z' }))).toBe(false)
    expect(snapshotUsable(snap('2026-12-10', { gt: 100000 }, { created_at: '2026-12-10T22:00:00Z' }))).toBe(false)
  })

  it('the day is read in Lagos time', () => {
    // 23:30 UTC on the 10th is already the 11th in Lagos; 23:30 UTC on the 11th is the 12th.
    expect(snapshotUsable(snap('2026-12-10', { gt: 1 }, { created_at: '2026-12-10T23:30:00Z' }))).toBe(true)
    expect(snapshotUsable(snap('2026-12-10', { gt: 1 }, { created_at: '2026-12-11T23:30:00Z' }))).toBe(false)
  })

  it('an empty or missing by_wallet is not usable', () => {
    expect(snapshotUsable(snap('2026-12-10', {}))).toBe(false)
    expect(snapshotUsable(snap('2026-12-10', null))).toBe(false)
    expect(snapshotUsable({ snapshot_date: '2026-12-10', created_at: '2026-12-11T10:00:00Z' })).toBe(false)
  })

  it('a missing created_at is usable', () => {
    expect(snapshotUsable(snap('2026-12-10', { gt: 100000 }, { created_at: null }))).toBe(true)
    expect(snapshotUsable({ snapshot_date: '2026-12-10', by_wallet: { gt: 5 } })).toBe(true)
  })

  it('junk is not usable', () => {
    expect(snapshotUsable(null)).toBe(false)
    expect(snapshotUsable({})).toBe(false)
    expect(snapshotUsable(snap('10 Dec', { gt: 1 }))).toBe(false)
    expect(snapshotUsable(snap('2026-12-10', { gt: 1 }, { created_at: 'yesterday' }))).toBe(false)
  })
})

describe('closeOfDay', () => {
  const D = '2026-12-10'
  const byWallet = { gt: 520000, opay: 20000, piggy: 300000 }
  const IDS = new Set(['gt', 'opay'])

  it('sums by_wallet over the ids', () => {
    expect(closeOfDay(snap(D, byWallet), [], IDS)).toBe(540000)
    expect(closeOfDay(snap(D, byWallet), [], ['gt'])).toBe(520000)
    expect(closeOfDay(snap(D, { gt: '1500.50', opay: 20 }), [], IDS)).toBe(1520.5)
  })

  it('subtracts a credit dated the next day and created before the snapshot', () => {
    const salary = tx('s', '2026-12-11', 420000, { type: 'credit', category: 'Cash Received', created_at: '2026-12-11T05:00:00Z' })
    expect(closeOfDay(snap(D, byWallet), [salary], IDS)).toBe(120000)
  })

  it('leaves alone one created after it', () => {
    const salary = tx('s', '2026-12-11', 420000, { type: 'credit', category: 'Cash Received', created_at: '2026-12-11T11:00:00Z' })
    expect(closeOfDay(snap(D, byWallet), [salary], IDS)).toBe(540000)
  })

  it('adds back a debit dated the next day that the snapshot already holds', () => {
    const early = tx('e', '2026-12-11', 2500, { created_at: '2026-12-11T07:15:00Z' })
    expect(closeOfDay(snap(D, byWallet), [early], IDS)).toBe(542500)
  })

  it('only rows after the day, on these wallets, that count', () => {
    const before = { created_at: '2026-12-11T05:00:00Z' }
    const rows = [
      tx('same', D, 9000, before),
      tx('other', '2026-12-11', 9000, { ...before, wallet_id: 'piggy' }),
      tx('nowallet', '2026-12-11', 9000, { ...before, wallet_id: null }),
      tx('void', '2026-12-11', 9000, { ...before, voided: true }),
      tx('undated', '2026-12-11', 9000, { created_at: null }),
      tx('junk', 'soon', 9000, before),
      null,
    ]
    expect(closeOfDay(snap(D, byWallet), rows, IDS)).toBe(540000)
  })

  it('a snapshot with no created_at is taken as written at 10:00 UTC the next day', () => {
    const early = tx('e', '2026-12-11', 2500, { created_at: '2026-12-11T09:59:00Z' })
    const late = tx('l', '2026-12-11', 4000, { created_at: '2026-12-11T10:01:00Z' })
    expect(closeOfDay(snap(D, byWallet, { created_at: null }), [early, late], IDS)).toBe(542500)
  })

  it('is null when no id is in by_wallet', () => {
    expect(closeOfDay(snap(D, byWallet), [], new Set(['cash']))).toBeNull()
    expect(closeOfDay(snap(D, byWallet), [], new Set())).toBeNull()
    expect(closeOfDay(snap(D, {}), [], IDS)).toBeNull()
    expect(closeOfDay(null, [], IDS)).toBeNull()
    expect(closeOfDay(snap(D, byWallet), [])).toBeNull()
  })
})

describe('liquidHistory', () => {
  const IDS = new Set(['gt', 'opay'])
  const SNAPS = [
    snap('2026-12-10', { gt: 100000, opay: 20000, piggy: 300000 }),
    snap('2026-12-11', { gt: 90000, piggy: 300000 }),
    // The 12th was never written.
    snap('2026-12-13', { gt: 80000, opay: 15000 }, { created_at: '2026-12-16T10:00:00Z' }),
    snap('2026-12-14', { gt: 70000, opay: 15000 }),
    snap('2026-12-15', {}),
  ]

  it('non-strict sums the ids present and lists only the days it has', () => {
    expect(liquidHistory(SNAPS, IDS)).toEqual([
      { date: '2026-12-10', value: 120000 },
      { date: '2026-12-11', value: 90000 },
      { date: '2026-12-13', value: 95000 },
      { date: '2026-12-14', value: 85000 },
    ])
  })

  it('keeps to the window and comes back in date order', () => {
    const shuffled = [SNAPS[3], SNAPS[0], SNAPS[2], SNAPS[1]]
    expect(liquidHistory(shuffled, IDS, { from: '2026-12-11', to: '2026-12-13' })).toEqual([
      { date: '2026-12-11', value: 90000 },
      { date: '2026-12-13', value: 95000 },
    ])
  })

  it('strict gives every day of the window, null when an id is missing or the snapshot is not usable', () => {
    expect(liquidHistory(SNAPS, IDS, { from: '2026-12-09', to: '2026-12-15', strict: true })).toEqual([
      { date: '2026-12-09', value: null },
      { date: '2026-12-10', value: 120000 },
      { date: '2026-12-11', value: null },
      { date: '2026-12-12', value: null },
      { date: '2026-12-13', value: null },
      { date: '2026-12-14', value: 85000 },
      { date: '2026-12-15', value: null },
    ])
  })

  it('takes out what the snapshot already holds of the next day', () => {
    const salary = tx('s', '2026-12-11', 50000, { type: 'credit', category: 'Cash Received', created_at: '2026-12-11T05:00:00Z' })
    expect(liquidHistory(SNAPS, IDS, { from: '2026-12-10', to: '2026-12-10', rows: [salary] })).toEqual([{ date: '2026-12-10', value: 70000 }])
    expect(liquidHistory(SNAPS, IDS, { from: '2026-12-10', to: '2026-12-10', rows: [salary], strict: true })).toEqual([{ date: '2026-12-10', value: 70000 }])
  })

  it('nothing to read gives []', () => {
    expect(liquidHistory([], IDS)).toEqual([])
    expect(liquidHistory(null, IDS, { from: '2026-12-10', to: '2026-12-09', strict: true })).toEqual([])
    expect(liquidHistory(SNAPS, new Set(['cash']))).toEqual([])
    expect(liquidHistory([null, {}, { snapshot_date: 'x', by_wallet: { gt: 1 } }], IDS)).toEqual([])
    expect(liquidHistory(SNAPS, IDS, { strict: true })).toEqual([])
  })
})

describe('historyWindowDays', () => {
  it('is half the horizon, between 7 and 15 days', () => {
    expect(historyWindowDays(16)).toBe(8)
    expect(historyWindowDays(45)).toBe(15)
    expect(historyWindowDays(10)).toBe(7)
    expect(historyWindowDays(30)).toBe(15)
    expect(historyWindowDays(17)).toBe(9)
    expect(historyWindowDays()).toBe(7)
  })
})

describe('buildForecast', () => {
  const today = '2026-12-18'
  const START = 182450.75 + 23910 + 6500

  /** Ordinary spending, one row a day at a different shop: 6,000 and 12,000 on alternate days. */
  const dailySpend = ({ from = 60, upTo = 1, o = () => ({}) } = {}) => {
    const rows = []
    for (let back = from; back >= upTo; back--) rows.push(tx(`d${back}`, addDays(today, -back), back % 2 ? 6000 : 12000, o(back)))
    return rows
  }
  const rent = (id, date, o = {}) => tx(id, date, 52000, { recipient: 'Landlord', category: 'Rent', ...o })
  const RENT = [rent('r1', '2026-09-25'), rent('r2', '2026-10-25'), rent('r3', '2026-11-24')]
  /** The salary as the Routine files it: a Cash Received credit whose narration changes each month. */
  const salary = (id, date, month, o = {}) =>
    tx(id, date, 420000, { type: 'credit', category: 'Cash Received', recipient: 'Halden Ltd', description: `${month} salary`, ...o })
  const SALARY = [salary('s1', '2026-09-27', 'September'), salary('s2', '2026-10-27', 'October'), salary('s3', '2026-11-27', 'November')]
  const LEDGER = [...dailySpend(), ...RENT, ...SALARY]
  const LOAN = { id: 'loan1', direction: 'i_owe', kind: 'loan', counterparty: 'Uncle Bayo', principal: 120000, amount_paid: 40000, monthly_payment: 20000, due_date: '2026-12-23', settled: false }
  const AJO = { id: 'ajo1', direction: 'i_owe', kind: 'ajo', counterparty: 'Mama Tolu', contribution: 30000, cycle_size: 10, cycle_position: 4, due_date: '2026-12-22', payout_date: null, principal: 0, amount_paid: 0, settled: false }

  const forecast = (over = {}) => buildForecast({ today, now: NOW, wallets: WALLETS, transactions: LEDGER, ...over })
  const brief = (e) => [e.date, e.direction, e.kind, e.label, e.amount]
  const onDay = (fc, date) => fc.days.find((d) => d.date === date)

  it('is ok on a generated two-month ledger with a monthly Cash Received salary', () => {
    const fc = forecast()
    expect(fc.status).toBe('ok')
    expect(Object.keys(fc)).toEqual([
      'status', 'today', 'mode', 'horizon', 'coverage', 'startBalance', 'gone', 'dayZeroSpend', 'openDays', 'baseline', 'bills',
      'incomes', 'events', 'arrival', 'incomeSource', 'days', 'low', 'lowBand', 'firstNegative', 'allowance', 'notCounted', 'quality', 'history',
    ])
    expect(fc).toMatchObject({ today, mode: 'live', startBalance: START, gone: 0, dayZeroSpend: 9000, openDays: 1, incomeSource: 'detected' })
    expect(fc.coverage.covered.map((w) => w.name)).toEqual(['GTBank', 'OPay', 'Cash'])

    expect(fc.baseline).toEqual({ insufficient: false, days: 56, from: '2026-10-23', to: '2026-12-17', typical: 9000, sd: 3000, cap: 12000, total: 504000 })
    expect(fc.bills.map((c) => [c.key, c.amount, c.interval, c.nextExpected])).toEqual([['landlord::gt::debit', 52000, 'monthly', '2026-12-24']])
    expect(fc.incomes.map((c) => [c.key, c.amount, c.interval, c.nextExpected, c.lateDays])).toEqual([['halden ltd::gt', 420000, 'monthly', '2026-12-27', 0]])

    expect(fc.arrival).toEqual({ date: '2026-12-27', amount: 420000, label: 'Halden Ltd', source: 'detected', kind: 'income', lateDays: 0, bankDate: '2026-12-27' })
    expect(fc.horizon).toEqual({ days: 16, end: '2027-01-03', mode: 'arrival' })
    // The rent after next (24 Jan) is past the horizon.
    expect(fc.events.map(brief)).toEqual([
      ['2026-12-24', 'out', 'bill', 'Landlord', 52000],
      ['2026-12-27', 'in', 'income', 'Halden Ltd', 420000],
    ])

    expect(fc.days).toHaveLength(17)
    expect(fc.days[0]).toMatchObject({ date: today, pre: START - 9000, value: START - 9000, low: START - 12000, high: START - 6000 })
    expect(onDay(fc, '2026-12-24').value).toBe(START - 7 * 9000 - 52000)
    expect(onDay(fc, '2026-12-27')).toMatchObject({ trough: 70860.75, value: 490860.75 })
    expect(fc.low).toEqual({ date: '2026-12-27', value: 70860.75, i: 9, beforeInflow: true })
    expect(fc.lowBand.date).toBe('2026-12-27')
    expect(fc.lowBand.value).toBeCloseTo(70860.75 - 3000 * Math.sqrt(10), 6)
    expect(fc.firstNegative).toBeNull()

    expect(fc.allowance).toMatchObject({ perDay: 16086, days: 10, until: '2026-12-27', untilKind: 'income', committed: 52000, short: false, tight: false })
    expect(fc.allowance.untilEvent).toBe(fc.events[1])
    expect(fc.notCounted).toEqual({
      receivables: [],
      overdueDebts: [],
      undatedDebts: 0,
      lapsedBills: [],
      lapsedIncome: [],
      lateIncome: [],
      pinArrived: null,
      pinExpired: false,
    })
    expect(fc.quality).toEqual({ unreviewed: { count: 0, debitTotal: 0, share: 0 }, refundsNetted: 0, flags: [] })
    expect(fc.history).toEqual([])
  })

  it('startBalance ignores savings wallets, investments and inactive wallets', () => {
    const fc = forecast()
    expect(fc.startBalance).toBe(212860.75)
    expect(fc.coverage.startBalance).toBe(212860.75)
    expect(fc.coverage.excluded.map((w) => [w.name, w.reason])).toEqual([
      ['PiggyVest', 'savings'],
      ['Risevest', 'investment'],
      ['Old Zenith', 'inactive'],
    ])
  })

  it('no covered wallet is insufficient: no_wallets', () => {
    const none = forecast({ wallets: [] })
    expect(none).toEqual({ status: 'insufficient', reason: 'no_wallets', coverage: coverage([], NOW) })
    const savingsOnly = forecast({ wallets: WALLETS.filter((w) => w.type === 'savings' || w.is_active === false) })
    expect(savingsOnly).toMatchObject({ status: 'insufficient', reason: 'no_wallets' })
    expect(savingsOnly.coverage.covered).toEqual([])
    expect(forecast({ wallets: undefined }).reason).toBe('no_wallets')
  })

  it('under two weeks of rows is insufficient: history, with daysOfHistory', () => {
    const fc = forecast({ transactions: dailySpend({ from: 10 }) })
    expect(Object.keys(fc)).toEqual(['status', 'reason', 'daysOfHistory', 'coverage', 'startBalance', 'history'])
    expect(fc).toMatchObject({ status: 'insufficient', reason: 'history', daysOfHistory: 10, startBalance: START, history: [] })
    expect(fc.coverage.covered).toHaveLength(3)

    expect(forecast({ transactions: dailySpend({ from: 13 }) })).toMatchObject({ status: 'insufficient', daysOfHistory: 13 })
    expect(forecast({ transactions: dailySpend({ from: 14 }) }).status).toBe('ok')
    expect(forecast({ transactions: [] })).toMatchObject({ status: 'insufficient', reason: 'history', daysOfHistory: 0 })
    // Rows on a savings wallet are not history of these wallets.
    expect(forecast({ transactions: dailySpend({ o: () => ({ wallet_id: 'piggy' }) }) })).toMatchObject({ reason: 'history', daysOfHistory: 0 })
    // A row dated today only: nothing is fully booked yet.
    expect(forecast({ transactions: [tx('t', today, 500)] })).toMatchObject({ reason: 'history', daysOfHistory: 0 })
  })

  it('insufficient history still carries the recorded balances for the small chart', () => {
    const snapshots = [snap('2026-12-16', { gt: 180000, opay: 20000, cash: 5000, piggy: 310000 }), snap('2026-12-17', { gt: 190000, opay: 20000, cash: 5000, piggy: 310000 })]
    const fc = forecast({ transactions: dailySpend({ from: 5 }), snapshots })
    expect(fc.status).toBe('insufficient')
    expect(fc.history).toEqual([
      { date: '2026-12-16', value: 205000 },
      { date: '2026-12-17', value: 215000 },
    ])
  })

  it('incomeSource is detected, pinned or none', () => {
    expect(forecast().incomeSource).toBe('detected')

    const pinned = forecast({ expectedIncome: { date: '2026-12-25', amount: 400000, repeat: 'monthly' } })
    expect(pinned.incomeSource).toBe('pinned')
    expect(pinned.arrival).toEqual({ date: '2026-12-25', amount: 400000, label: 'Expected income', source: 'pinned', kind: 'income', lateDays: 0, bankDate: '2026-12-25' })
    expect(pinned.events.filter((e) => e.direction === 'in').map(brief)).toEqual([['2026-12-25', 'in', 'income', 'Expected income', 400000]])
    expect(pinned.horizon).toEqual({ days: 14, end: '2027-01-01', mode: 'arrival' })
    expect(pinned.quality.flags).toEqual(['income_pinned'])
    expect(pinned.allowance.untilEvent.source).toBe('pinned')

    const none = forecast({ transactions: [...dailySpend(), ...RENT] })
    expect(none.incomeSource).toBe('none')
    expect(none.arrival).toBeNull()
    expect(none.horizon).toEqual({ days: 13, end: '2026-12-31', mode: 'monthEnd' })
    expect(none.quality.flags).toEqual(['income_none'])
    expect(none.allowance).toMatchObject({ untilKind: 'end', until: '2026-12-31', untilEvent: null })

    const pinOnly = forecast({ transactions: [...dailySpend(), ...RENT], expectedIncome: { date: '2026-12-30', amount: 150000, repeat: 'none' } })
    expect(pinOnly.incomeSource).toBe('pinned')
    expect(pinOnly.horizon).toEqual({ days: 19, end: '2027-01-06', mode: 'arrival' })
  })

  it('a small credit before the salary does not shorten the horizon in front of it', () => {
    const fc = forecast({ expectedIncome: { date: '2026-12-20', amount: 20000, repeat: 'none' } })
    expect(fc.arrival).toMatchObject({ date: '2026-12-27', amount: 420000, source: 'detected' })
    expect(fc.horizon).toEqual({ days: 16, end: '2027-01-03', mode: 'arrival' })
    expect(fc.incomeSource).toBe('detected')
    expect(fc.quality.flags).toEqual(['income_pinned'])
    // The small credit is a checkpoint only: the salary date still binds.
    expect(fc.allowance).toMatchObject({ until: '2026-12-27', perDay: Math.floor((START + 20000 - 52000) / 10) })
  })

  it('a salary that is late is not counted on, and the next one sets the horizon', () => {
    const late = [salary('s1', '2026-09-14', 'September'), salary('s2', '2026-10-14', 'October'), salary('s3', '2026-11-14', 'November')]
    const fc = forecast({ transactions: [...dailySpend(), ...RENT, ...late] })
    expect(fc.notCounted.lateIncome).toEqual([{ label: 'Halden Ltd', originalDate: '2026-12-14', amount: 420000 }])
    expect(fc.quality.flags).toEqual(['income_late'])
    expect(fc.arrival).toMatchObject({ date: '2027-01-14', bankDate: '2027-01-14' })
    expect(fc.incomeSource).toBe('detected')
    expect(fc.horizon).toEqual({ days: 34, end: '2027-01-21', mode: 'arrival' })
    // Drawn from tomorrow, but the allowance waits for the one that is still on time.
    expect(onDay(fc, '2026-12-19').inflow).toBe(420000)
    expect(fc.allowance.until).toBe('2027-01-14')
  })

  it('unreviewed rows are counted in bills and baseline and reported in quality.unreviewed', () => {
    const rows = [
      ...dailySpend({ o: (back) => (back <= 5 ? { reviewed: false, confidence: 'LOW', category: 'Uncategorized' } : {}) }),
      rent('r1', '2026-09-25'),
      rent('r2', '2026-10-25'),
      rent('r3', '2026-11-24', { reviewed: false, confidence: 'LOW', category: 'Uncategorized' }),
      SALARY[0],
      SALARY[1],
      { ...SALARY[2], reviewed: false },
    ]
    const fc = forecast({ transactions: rows })
    expect(fc.status).toBe('ok')
    expect(fc.bills.map((c) => [c.label, c.occurrences])).toEqual([['Landlord', 3]])
    expect(fc.incomes.map((c) => c.occurrences)).toEqual([3])
    expect(fc.baseline).toMatchObject({ typical: 9000, sd: 3000, total: 504000 })
    // Five days of spending, the rent and the salary: seven rows, 42,000 + 52,000 of them going out.
    expect(fc.quality.unreviewed.count).toBe(7)
    expect(fc.quality.unreviewed.debitTotal).toBe(94000)
    // The share is of the spending the usual day is built from, so the rent (a dated bill) is not in it.
    expect(fc.quality.unreviewed.share).toBeCloseTo(42000 / 504000, 10)
    expect(fc.quality.flags).toEqual([])
  })

  it('unreviewed rows before the baseline window are not reported', () => {
    const rows = [...dailySpend({ from: 80, o: (back) => (back > 56 ? { reviewed: false } : {}) }), ...RENT, ...SALARY]
    const fc = forecast({ transactions: rows })
    expect(fc.baseline.from).toBe('2026-10-23')
    expect(fc.quality.unreviewed).toEqual({ count: 0, debitTotal: 0, share: 0 })
  })

  it('a share above 0.25 sets unreviewed_heavy', () => {
    const heavy = forecast({ transactions: [...dailySpend({ o: (back) => (back <= 16 ? { reviewed: false } : {}) }), ...RENT, ...SALARY] })
    expect(heavy.quality.unreviewed).toEqual({ count: 16, debitTotal: 144000, share: 144000 / 504000 })
    expect(heavy.quality.flags).toEqual(['unreviewed_heavy'])

    const quarter = forecast({ transactions: [...dailySpend({ o: (back) => (back <= 14 ? { reviewed: false } : {}) }), ...RENT, ...SALARY] })
    expect(quarter.quality.unreviewed.share).toBe(0.25)
    expect(quarter.quality.flags).toEqual([])
  })

  it('a row dated today that is unreviewed is counted, but is not part of the share', () => {
    const fc = forecast({ transactions: [...LEDGER, tx('t1', today, 4000, { reviewed: false })] })
    expect(fc.quality.unreviewed).toEqual({ count: 1, debitTotal: 4000, share: 0 })
  })

  it('debt-linked rows are out of the live baseline and in the replay baseline', () => {
    const paid = [
      tx('p1', '2026-11-20', 20000, { recipient: 'Uncle Bayo', category: 'Loan Repayment', debt_id: 'loan1' }),
      tx('p2', '2026-12-10', 20000, { recipient: 'Uncle Bayo', category: 'Loan Repayment', debt_id: 'loan1' }),
    ]
    const rows = [...LEDGER, ...paid]
    const live = forecast({ transactions: rows, debts: [LOAN], linkedRows: paid })
    expect(live.baseline.total).toBe(504000)
    expect(live.baseline.typical).toBe(9000)

    const replay = buildForecast({ mode: 'replay', today, transactions: rows, startBalance: 200000, liquidIds: LIQUID, cashIds: CASH })
    // The replay window ends on the origin day itself: 55 days of spending, the two repayments, and today with nothing.
    expect(replay.baseline).toMatchObject({ from: '2026-10-24', to: today, days: 56, total: 55 * 9000 - 3000 + 40000 })
  })

  it('a repayment filed under its category is left out only while such a debt is open', () => {
    const repay = tx('p1', '2026-12-10', 20000, { recipient: 'Uncle Bayo', category: 'Loan Repayment' })
    const ajo = tx('a1', '2026-12-08', 30000, { recipient: 'Mama Tolu', category: 'Ajo / Esusu' })
    const rows = [...LEDGER, repay, ajo]
    const total = (over) => forecast({ transactions: rows, ...over }).baseline.total
    expect(total({})).toBe(554000)
    expect(total({ debts: [LOAN] })).toBe(534000)
    expect(total({ debts: [AJO] })).toBe(524000)
    expect(total({ debts: [LOAN, AJO] })).toBe(504000)
    expect(total({ debts: [{ ...LOAN, settled: true }, { ...LOAN, id: 'lent', direction: 'owed_to_me' }] })).toBe(554000)
  })

  it('rows that settled an expected payment and members of a bill cluster are not usual spending', () => {
    // Rent due on the 22nd, paid early from OPay: outside the cluster, but it settles the occurrence.
    const rents = [rent('r1', '2026-09-23'), rent('r2', '2026-10-23'), rent('r3', '2026-11-22')]
    const paid = rent('r4', '2026-12-17', { wallet_id: 'opay' })
    const unpaid = forecast({ transactions: [...dailySpend(), ...rents, ...SALARY] })
    expect(unpaid.events.map(brief)).toEqual([
      ['2026-12-22', 'out', 'bill', 'Landlord', 52000],
      ['2026-12-27', 'in', 'income', 'Halden Ltd', 420000],
    ])
    const fc = forecast({ transactions: [...dailySpend(), ...rents, ...SALARY, paid] })
    expect(fc.events.map(brief)).toEqual([['2026-12-27', 'in', 'income', 'Halden Ltd', 420000]])
    expect(fc.baseline.total).toBe(504000)
  })

  it('rows dated today reduce dayZeroSpend and never push it below zero', () => {
    const some = forecast({ transactions: [...LEDGER, tx('t1', today, 4000)] })
    expect(some).toMatchObject({ dayZeroSpend: 5000, gone: 0, openDays: 1 })
    expect(some.days[0].value).toBe(START - 5000)
    expect(some.baseline.total).toBe(504000)

    const more = forecast({ transactions: [...LEDGER, tx('t1', today, 4000), tx('t2', today, 11000)] })
    expect(more.dayZeroSpend).toBe(0)
    expect(more.days[0].value).toBe(START)

    // A bill paid today is not usual spending, so it does not use up the day.
    const billToday = forecast({ transactions: [...dailySpend(), rent('r1', '2026-09-18'), rent('r2', '2026-10-18'), rent('r3', '2026-11-18'), rent('r4', today), ...SALARY] })
    expect(billToday.dayZeroSpend).toBe(9000)
  })

  it('settledThrough two days back sets openDays 2 and audit_behind', () => {
    // The bank alerts were not read this morning: yesterday has no rows yet.
    const rows = [...dailySpend({ from: 61, upTo: 2 }), ...RENT, ...SALARY]
    const fc = forecast({ transactions: rows, settledThrough: '2026-12-16' })
    expect(fc).toMatchObject({ openDays: 2, gone: 9000, dayZeroSpend: 18000 })
    expect(fc.baseline).toMatchObject({ from: '2026-10-22', to: '2026-12-16', typical: 9000, sd: 3000 })
    expect(fc.quality.flags).toEqual(['audit_behind'])
    expect(fc.days[0].value).toBe(START - 18000)
    expect(fc.days[0].high - fc.days[0].value).toBeCloseTo(3000 * Math.sqrt(2), 6)
    // The allowance starts from the balance less what yesterday is taken to have cost.
    expect(fc.allowance.perDay).toBe(Math.floor((START - 9000 - 52000) / 10))

    // What is already recorded for yesterday comes off the estimate.
    const partly = forecast({ transactions: [...rows, tx('y1', '2026-12-17', 2500)], settledThrough: '2026-12-16' })
    expect(partly).toMatchObject({ openDays: 2, gone: 6500, dayZeroSpend: 15500 })
  })

  it('settledThrough is kept between three days back and yesterday', () => {
    expect(forecast({ settledThrough: '2026-12-01' }).openDays).toBe(3)
    expect(forecast({ settledThrough: '2026-12-15' }).openDays).toBe(3)
    expect(forecast({ settledThrough: today }).openDays).toBe(1)
    expect(forecast({ settledThrough: 'x' }).openDays).toBe(1)
    expect(forecast({ settledThrough: '2026-12-17' }).quality.flags).toEqual([])
  })

  it('a live forecast with no rows today equals a replay from yesterday with the same balance, day for day', () => {
    const live = forecast()
    const replay = buildForecast({
      mode: 'replay',
      today: '2026-12-17',
      transactions: LEDGER,
      startBalance: START,
      liquidIds: LIQUID,
      cashIds: CASH,
      horizonDays: live.horizon.days + 1,
    })
    expect(replay).toMatchObject({ status: 'ok', mode: 'replay', coverage: null, gone: 0, dayZeroSpend: 0, openDays: 0, history: [] })
    expect(replay.horizon).toEqual({ days: 17, end: '2027-01-03', mode: 'fixed' })
    expect(replay.days[0]).toMatchObject({ date: '2026-12-17', value: START, low: START, high: START })
    const day = (d) => [d.date, d.pre, d.trough, d.value, d.low, d.high, d.inflow, d.outflow]
    expect(replay.days.slice(1).map(day)).toEqual(live.days.map(day))
  })

  it('a replay has no pin, debt or goal events, whatever it is handed', () => {
    const replay = buildForecast({
      mode: 'replay',
      today,
      transactions: LEDGER,
      startBalance: 100000,
      liquidIds: ['gt', 'opay', 'cash', 'old'],
      cashIds: ['cash'],
      horizonDays: 30,
      debts: [LOAN, AJO],
      expectedIncome: { date: '2026-12-22', amount: 150000, repeat: 'none' },
      wallets: WALLETS,
    })
    expect(replay.status).toBe('ok')
    expect(replay.startBalance).toBe(100000)
    expect(replay.days).toHaveLength(31)
    expect(replay.events.map(brief)).toEqual([
      ['2026-12-24', 'out', 'bill', 'Landlord', 52000],
      ['2026-12-27', 'in', 'income', 'Halden Ltd', 420000],
    ])
    expect(replay.quality.flags).toEqual([])
  })

  it('debts come in as dated events, less what linked rows have already paid', () => {
    const live = forecast({ debts: [LOAN], linkedRows: [] })
    expect(live.events.map(brief)).toEqual([
      ['2026-12-23', 'out', 'debt', 'Uncle Bayo', 20000],
      ['2026-12-24', 'out', 'bill', 'Landlord', 52000],
      ['2026-12-27', 'in', 'income', 'Halden Ltd', 420000],
    ])
    expect(live.allowance.committed).toBe(72000)

    const cleared = forecast({ debts: [LOAN], linkedRows: [{ id: 'old1', debt_id: 'loan1', type: 'debit', amount: 80000 }] })
    expect(cleared.events.map(brief)).toEqual(forecast().events.map(brief))

    // With no linked rows handed over, the ledger's own debt links are used.
    const inLedger = forecast({ debts: [LOAN], transactions: [...LEDGER, tx('p0', '2026-10-01', 80000, { recipient: 'Uncle Bayo', category: 'Loan Repayment', debt_id: 'loan1' })] })
    expect(inLedger.events.some((e) => e.kind === 'debt')).toBe(false)
  })

  it('a fixed horizon is used as given', () => {
    const fc = forecast({ horizonDays: 30 })
    expect(fc.horizon).toEqual({ days: 30, end: '2027-01-17', mode: 'fixed' })
    expect(fc.days).toHaveLength(31)
    expect(fc.arrival.date).toBe('2026-12-27')
  })

  it('rows dated after today are not known yet', () => {
    const future = [tx('f1', '2026-12-19', 250000), rent('f2', '2026-12-20')]
    const fc = forecast({ transactions: [...LEDGER, ...future] })
    const plain = forecast()
    expect(fc.days.map((d) => d.value)).toEqual(plain.days.map((d) => d.value))
    expect(fc.events).toEqual(plain.events)
  })

  it('history is the closing balance of the covered wallets over the days before today', () => {
    const snapshots = []
    for (let back = 20; back >= 1; back--) {
      snapshots.push(snap(addDays(today, -back), { gt: 150000 + back * 1000, opay: 20000, cash: 5000, piggy: 310000, old: 1200 }))
    }
    const fc = forecast({ snapshots })
    // A 16-day horizon shows 8 days of history; the inactive bank and the savings wallet are not covered.
    expect(fc.history).toHaveLength(8)
    expect(fc.history[0]).toEqual({ date: '2026-12-10', value: 183000 })
    expect(fc.history[7]).toEqual({ date: '2026-12-17', value: 176000 })
    expect(forecast({ snapshots, horizonDays: 45 }).history).toHaveLength(15)
  })

  it('flags a quiet wallet, a wallet kept by hand and a ledger read that was cut short', () => {
    const quiet = WALLETS.map((w) => (w.id === 'opay' ? { ...w, balance_as_of: '2026-12-09T08:00:00Z' } : w))
    expect(forecast({ wallets: quiet }).quality.flags).toEqual(['stale_wallet'])
    const never = WALLETS.map((w) => (w.id === 'opay' ? { ...w, balance_as_of: null } : w))
    expect(forecast({ wallets: never }).quality.flags).toEqual(['stale_wallet'])
    const byHand = WALLETS.map((w) => (w.id === 'opay' ? { ...w, alert_sender: null } : w))
    expect(forecast({ wallets: byHand }).quality.flags).toEqual(['by_hand_wallet'])
    expect(forecast({ truncated: true }).quality.flags).toEqual(['history_truncated'])
    expect(forecast({ wallets: quiet, truncated: true, settledThrough: '2026-12-16', transactions: [...dailySpend(), ...RENT] }).quality.flags).toEqual([
      'history_truncated',
      'income_none',
      'stale_wallet',
      'audit_behind',
    ])
  })

  it('without a clock it reads wallet silence at noon of today', () => {
    const quiet = WALLETS.map((w) => (w.id === 'opay' ? { ...w, balance_as_of: '2026-12-09T08:00:00Z' } : w))
    const fc = buildForecast({ today, wallets: quiet, transactions: LEDGER })
    expect(fc.coverage.covered.find((w) => w.id === 'opay')).toMatchObject({ note: 'quiet', daysSince: 9 })
  })

  it('refunded charges are netted before anything is measured', () => {
    const charge = tx('c1', '2026-12-05', 18000, { recipient: 'Jumia', category: 'Shopping' })
    const refund = tx('c2', '2026-12-07', 18000, { type: 'credit', recipient: 'Jumia', category: 'Cash Received', confidence: 'LOW' })
    const fc = forecast({ transactions: [...LEDGER, charge, refund] })
    expect(fc.quality.refundsNetted).toBe(18000)
    expect(fc.baseline.total).toBe(504000)
  })

  it('a negative start balance still projects, with nothing to spend', () => {
    const broke = WALLETS.map((w) => (LIQUID_TYPES.includes(w.type) ? { ...w, balance: w.id === 'gt' ? -4000 : 0 } : w))
    const fc = forecast({ wallets: broke })
    expect(fc.status).toBe('ok')
    expect(fc.startBalance).toBe(-4000)
    expect(fc.allowance).toMatchObject({ perDay: 0, short: true })
    expect(fc.firstNegative).toMatchObject({ date: today })
  })

  it('junk input returns error or insufficient and never throws', () => {
    expect(buildForecast()).toMatchObject({ status: 'error' })
    expect(buildForecast(null)).toMatchObject({ status: 'error' })
    expect(buildForecast({ today: 'tomorrow', wallets: WALLETS, transactions: LEDGER })).toMatchObject({ status: 'error' })
    expect(typeof buildForecast({}).message).toBe('string')

    expect(buildForecast({ today, wallets: 'x', transactions: 5 })).toMatchObject({ status: 'insufficient', reason: 'no_wallets' })
    expect(forecast({ transactions: 5 })).toMatchObject({ status: 'insufficient', reason: 'history' })
    expect(forecast({ transactions: [null, 5, 'row', {}, { amount: 'x' }, { type: 'debit', amount: 5 }] })).toMatchObject({ status: 'insufficient', reason: 'history', daysOfHistory: 0 })
    expect(forecast({ debts: 'x', goals: 7, snapshots: {}, linkedRows: 'y', expectedIncome: 'soon', horizonDays: 'long' }).status).toBe('ok')
    expect(forecast({ debts: [null, {}, 5], goals: [null, {}], snapshots: [null, {}, 5] }).status).toBe('ok')
    // A replay that is not told which wallets it speaks for has no history to read.
    expect(buildForecast({ mode: 'replay', today, transactions: LEDGER })).toMatchObject({ status: 'insufficient', reason: 'history', coverage: null })

    const explosive = { get type() { throw new Error('boom') } }
    expect(buildForecast({ today, wallets: [explosive], transactions: LEDGER })).toEqual({ status: 'error', message: 'boom' })
  })
})
