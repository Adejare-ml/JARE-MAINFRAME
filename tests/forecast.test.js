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
} from '../src/lib/forecast.js'
import { addDays } from '../src/lib/dayMath.js'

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
