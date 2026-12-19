import { describe, it, expect } from 'vitest'
import { BACKTEST_WINDOW_DAYS, FORECAST_GATE, backtestForecast, forecastGate, describeAccuracy, buildForecast } from '../src/lib/forecast.js'
import { addDays, eachDay } from '../src/lib/dayMath.js'

/**
 * The backtest is checked against ledgers whose truth is known: the rows are
 * generated, and the daily snapshots are derived from them by accumulation,
 * each one holding whatever was in the ledger when it was written (10:00 UTC
 * the day after its date).
 */

const TODAY = '2026-12-18'
// Origins 31, 61 and 91 days back.
const S1 = '2026-11-17'
const S2 = '2026-10-18'
const S3 = '2026-09-18'

const WALLETS = [
  { id: 'gt', name: 'GTBank', type: 'bank', balance: 0, is_active: true, alert_sender: 'gens@gtbank.com' },
  { id: 'cash', name: 'Cash', type: 'cash', balance: 5000, is_active: true },
  { id: 'piggy', name: 'PiggyVest', type: 'savings', balance: 300000, is_active: true },
]
const OPENING = { gt: 600000, cash: 5000, piggy: 300000 }
const LIQUID = ['gt', 'cash', 'opay']

/** A ledger row that reached the ledger at noon UTC on its own date unless told otherwise. */
const row = (id, date, amount, o = {}) => ({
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
  created_at: `${date}T12:00:00Z`,
  ...o,
})

const MONTHS = [['06', 'June'], ['07', 'July'], ['08', 'August'], ['09', 'September'], ['10', 'October'], ['11', 'November']]
const salaryRow = (month, name, o = {}) =>
  row(`s${month}`, `2026-${month}-27`, 420000, { type: 'credit', category: 'Cash Received', recipient: 'Halden Ltd', description: `${name} salary`, ...o })
const billRow = (back, o = {}) => row(`b${back}`, addDays(TODAY, -back), 52000, { recipient: 'Landlord', category: 'Rent', ...o })

/**
 * Two hundred days of a perfectly regular life: the same spend every day, a
 * rent every 30 days, a salary on the 27th filed the way the Routine files
 * it (a Cash Received credit whose narration changes each month).
 */
function regularLedger({ daily = 9000, days = 200, billOffset = 12, salary = true } = {}) {
  const rows = []
  for (let back = days; back >= 1; back--) rows.push(row(`d${back}`, addDays(TODAY, -back), daily))
  for (let back = billOffset % 30 || 30; back <= days; back += 30) rows.push(billRow(back))
  if (salary) for (const [month, name] of MONTHS) rows.push(salaryRow(month, name))
  return rows
}

const signed = (r) => (r.type === 'credit' ? r.amount : -r.amount)

/** Snapshots for the last `back` days, each holding the rows that were in the ledger when it was written. */
function snapshotsFor(rows, { opening = OPENING, back = 96, drop = [], since = {}, o = () => ({}) } = {}) {
  const timed = rows.filter((r) => !r.voided).map((r) => ({ r, at: Date.parse(r.created_at) }))
  const out = []
  for (let b = back; b >= 1; b--) {
    const date = addDays(TODAY, -b)
    if (drop.includes(date)) continue
    const created_at = `${addDays(date, 1)}T10:00:00Z`
    const written = Date.parse(created_at)
    const by_wallet = {}
    for (const [id, start] of Object.entries(opening)) {
      if (!since[id] || date >= since[id]) by_wallet[id] = start
    }
    for (const { r, at } of timed) {
      if (at < written && r.wallet_id in by_wallet) by_wallet[r.wallet_id] += signed(r)
    }
    out.push({ snapshot_date: date, total_balance: Object.values(by_wallet).reduce((a, v) => a + v, 0), by_wallet, created_at, ...o(date) })
  }
  return out
}

/** The true close of a day on the liquid wallets, read straight off the ledger by date. */
const closeOn = (rows, date, opening = OPENING) =>
  LIQUID.reduce((sum, id) => sum + (opening[id] || 0), 0) +
  rows.filter((r) => LIQUID.includes(r.wallet_id) && r.transaction_date <= date).reduce((sum, r) => sum + signed(r), 0)

const backtest = (rows, over = {}) =>
  backtestForecast({ today: TODAY, wallets: WALLETS, transactions: rows, snapshots: snapshotsFor(rows, over.snap), ...over.input })

const REGULAR = regularLedger()
/** A credit nobody could have seen coming, the day after each origin, each from someone else. */
const GIFTS = [['2026-11-18', 'Tunde'], ['2026-10-19', 'Ngozi'], ['2026-09-19', 'Emeka']].map(([date, who]) =>
  row(`g-${who}`, date, 60000, { type: 'credit', category: 'Cash Received', recipient: who }),
)

describe('backtestForecast', () => {
  it('a perfectly regular ledger backtests to near zero error', () => {
    const bt = backtest(REGULAR)
    expect(bt.valid).toBe(3)
    expect(bt.windows).toHaveLength(3)
    expect(bt.windows.every((w) => w.valid)).toBe(true)
    expect(bt.medianLowErrorDays).toBeLessThan(0.5)
    expect(bt.bandHit).toBe(1)

    expect(Object.keys(bt)).toEqual([
      'windows', 'valid', 'medianLowError', 'medianEndError', 'medianLowErrorDays', 'worstLowErrorDays', 'bias', 'biasDays', 'bandHit', 'snapshotDays',
    ])
    expect(bt).toMatchObject({ medianLowError: 0, medianEndError: 0, medianLowErrorDays: 0, worstLowErrorDays: 0, bias: 0, biasDays: 0, snapshotDays: 96 })

    // The newest window in full: the low is the day before the salary, and it was predicted to the naira.
    const low = closeOn(REGULAR, '2026-11-26')
    expect(bt.windows[0]).toEqual({
      origin: S1,
      end: '2026-12-17',
      valid: true,
      startBalance: closeOn(REGULAR, S1),
      daysCompared: 30,
      predictedLow: { date: '2026-11-26', value: low },
      actualLow: { date: '2026-11-26', value: low },
      lowError: 0,
      lowErrorDays: 0,
      endError: 0,
      endErrorDays: 0,
      bandHit: 1,
      scaleDaily: 9000,
    })
    expect(low).toBe(closeOn(REGULAR, S1) - 9 * 9000)
  })

  it('window origins are 31, 61 and 91 days back and do not overlap', () => {
    const bt = backtest(REGULAR)
    expect(bt.windows.map((w) => w.origin)).toEqual([S1, S2, S3])
    expect(bt.windows.map((w) => w.origin)).toEqual([31, 61, 91].map((back) => addDays(TODAY, -back)))
    expect(bt.windows.map((w) => w.end)).toEqual(['2026-12-17', S1, S2])
    // A window scores the days after its origin up to its end, so the end of one is the origin of the next.
    const scored = bt.windows.flatMap((w) => eachDay(addDays(w.origin, 1), w.end))
    expect(scored).toHaveLength(90)
    expect(new Set(scored).size).toBe(90)
    expect(bt.windows.map((w) => w.daysCompared)).toEqual([30, 30, 30])
  })

  it('the number and length of the windows can be set', () => {
    const one = backtest(REGULAR, { input: { windows: 1 } })
    expect(one.windows.map((w) => w.origin)).toEqual([S1])
    expect(one.valid).toBe(1)
    const short = backtest(REGULAR, { input: { windows: 2, windowDays: 14 } })
    expect(short.windows.map((w) => [w.origin, w.end, w.daysCompared])).toEqual([
      ['2026-12-03', '2026-12-17', 14],
      ['2026-11-19', '2026-12-03', 14],
    ])
  })

  it('an origin without a usable snapshot shifts back up to two days, then the window is invalid', () => {
    const one = backtest(REGULAR, { snap: { drop: [S1] } })
    // The dropped day is the first day of the shifted window, so 29 of its 30 days are scored.
    expect(one.windows[0]).toMatchObject({ origin: '2026-11-16', end: '2026-12-16', valid: true, daysCompared: 29, startBalance: closeOn(REGULAR, '2026-11-16') })
    expect(one.windows[0].lowError).toBe(0)

    const two = backtest(REGULAR, { snap: { drop: [S1, '2026-11-16'] } })
    expect(two.windows[0]).toMatchObject({ origin: '2026-11-15', end: '2026-12-15', valid: true, daysCompared: 28 })

    const three = backtest(REGULAR, { snap: { drop: [S1, '2026-11-16', '2026-11-15'] } })
    expect(three.windows[0]).toEqual({
      origin: S1,
      end: '2026-12-17',
      valid: false,
      reason: 'no_snapshot',
      startBalance: null,
      daysCompared: 0,
      predictedLow: null,
      actualLow: null,
      lowError: null,
      lowErrorDays: null,
      endError: null,
      endErrorDays: null,
      bandHit: null,
      scaleDaily: null,
    })
    // The same three days are the last three of the window before it, which then has no end to score.
    expect(three.windows.map((w) => [w.valid, w.reason, w.daysCompared])).toEqual([
      [false, 'no_snapshot', 0],
      [false, 'gaps', 27],
      [true, undefined, 30],
    ])
    expect(three.valid).toBe(1)

    // One written a day late is not usable either: the origin moves past it.
    const late = backtest(REGULAR, { snap: { o: (date) => (date === S1 ? { created_at: '2026-11-19T10:00:00Z' } : {}) } })
    expect(late.windows[0].origin).toBe('2026-11-16')
    expect(late.snapshotDays).toBe(95)
  })

  it('a credit that lands early on the day after the origin is not counted twice', () => {
    // Three ledgers that differ only in when November's salary arrived:
    // at 05:00 UTC on the day after the origin (so the snapshot dated the origin already holds it),
    // at noon that same day (so it does not), and a week later.
    const withSalary = (o) => [...REGULAR.filter((r) => r.id !== 's11'), salaryRow('11', 'November', o)]
    const early = withSalary({ transaction_date: '2026-11-18', created_at: '2026-11-18T05:00:00Z' })
    const noon = withSalary({ transaction_date: '2026-11-18', created_at: '2026-11-18T12:00:00Z' })
    const weekLater = withSalary({ transaction_date: '2026-11-25', created_at: '2026-11-25T12:00:00Z' })

    // The snapshot dated the origin really does hold the salary in the first ledger only.
    const atOrigin = (rows) => snapshotsFor(rows).find((s) => s.snapshot_date === S1).by_wallet.gt
    expect(atOrigin(early) - atOrigin(noon)).toBe(420000)

    const a = backtest(early).windows[0]
    const b = backtest(noon).windows[0]
    const c = backtest(weekLater).windows[0]
    expect(a).toEqual(b)
    expect(a.startBalance).toBe(closeOn(REGULAR, S1))
    expect([a.startBalance, a.predictedLow, a.endError, a.endErrorDays]).toEqual([c.startBalance, c.predictedLow, c.endError, c.endErrorDays])
    // Had the start balance kept the salary, the forecast would have run a whole salary high at the end.
    expect(a.endError).toBe(0)
  })

  it("rows that reached the ledger after the origin are not used to build that window's forecast", () => {
    // A one-off debit dated three days before the origin that only reached the ledger five days after it.
    const lateRow = row('late', '2026-11-14', 80000, { created_at: '2026-11-22T12:00:00Z' })
    const plain = backtest(REGULAR).windows[0]
    const withLate = backtest([...REGULAR, lateRow]).windows[0]
    // The forecast is the one the app would have made then; only the actuals know about the row.
    expect([withLate.startBalance, withLate.predictedLow, withLate.scaleDaily]).toEqual([plain.startBalance, plain.predictedLow, plain.scaleDaily])
    expect(withLate.endError).toBe(80000)
    expect(withLate.actualLow).toEqual({ date: '2026-11-26', value: plain.actualLow.value - 80000 })
  })

  it('a bill paid before the origin but recorded after it is still forecast as owing', () => {
    // Rent falls three days before each origin. November's payment reached the ledger three days after the origin.
    const onTime = regularLedger({ billOffset: 34 })
    const lateBill = onTime.map((r) => (r.id === 'b34' ? { ...r, created_at: '2026-11-20T12:00:00Z' } : r))
    const plain = backtest(onTime).windows[0]
    const late = backtest(lateBill).windows[0]
    expect(plain).toMatchObject({ valid: true, lowError: 0, endError: 0, bandHit: 1 })
    // The origin's balance does not hold the payment yet, and the forecast takes it off as still to pay,
    // so from there on it predicts the same closes as when the row was on time.
    expect(late.startBalance).toBe(plain.startBalance + 52000)
    expect(late.predictedLow).toEqual(plain.predictedLow)
    expect(late.endError).toBe(0)
    expect(late.lowError).toBe(0)
    // Only the first two days, before the row landed, are off.
    expect(late.bandHit).toBeCloseTo(28 / 30, 10)
  })

  it('a transfer to savings inside a window is not scored as an error', () => {
    const moved = [
      ...REGULAR,
      row('m1', '2026-11-24', 100000, { category: 'Savings Transfer', recipient: 'PiggyVest' }),
      row('m2', '2026-11-24', 100000, { type: 'credit', category: 'Savings Transfer', wallet_id: 'piggy', recipient: 'PiggyVest' }),
      // An unpaired one, the other leg never logged, and money coming back out of savings.
      row('m3', '2026-10-25', 40000, { category: 'Savings', recipient: 'Cowrywise' }),
      row('m4', '2026-10-30', 15000, { type: 'credit', category: 'Savings Transfer', recipient: 'Cowrywise' }),
    ]
    const bt = backtest(moved)
    expect(bt.valid).toBe(3)
    expect(bt).toMatchObject({ medianLowError: 0, medianEndError: 0, bias: 0, bandHit: 1 })
    // The balances did move: GTBank ended 125,000 lower than it would have.
    const last = snapshotsFor(moved).at(-1).by_wallet.gt
    expect(snapshotsFor(REGULAR).at(-1).by_wallet.gt - last).toBe(125000)
    // The low a window is scored on has the moves inside it put back; the 25,000 that left before it began stays gone.
    const plain = backtest(REGULAR)
    expect(bt.windows[0].actualLow).toEqual({ date: '2026-11-26', value: plain.windows[0].actualLow.value - 25000 })
    expect(bt.windows[1].actualLow).toEqual(plain.windows[1].actualLow)
  })

  it('a salary filed as Cash Received is predicted, not subtracted from the actuals', () => {
    const bt = backtest(REGULAR)
    for (const w of bt.windows) {
      // The salary is inside every window, so each one ends well above its low.
      expect(closeOn(REGULAR, w.end) - w.actualLow.value).toBeGreaterThan(150000)
      expect(Math.abs(w.endError)).toBeLessThan(1)
      expect(w.lowErrorDays).toBeLessThan(0.5)
    }
    // The replay behind the newest window has the salary as a dated event.
    const fc = buildForecast({ mode: 'replay', today: S1, startBalance: bt.windows[0].startBalance, liquidIds: ['gt', 'cash'], cashIds: ['cash'], transactions: REGULAR.filter((r) => r.transaction_date <= S1), horizonDays: 30 })
    expect(fc.events.filter((e) => e.direction === 'in').map((e) => [e.date, e.amount])).toEqual([['2026-11-27', 420000]])

    // The same salary as an unpaired Transfer In is income too.
    const asTransfer = REGULAR.map((r) => (r.type === 'credit' ? { ...r, category: 'Transfer In' } : r))
    expect(backtest(asTransfer)).toMatchObject({ valid: 3, medianEndError: 0 })
  })

  it('without the salary in the ledger the same windows are far off', () => {
    // The control for the test above: a salary the forecast cannot see coming is a large error, so zero is not an accident.
    const once = [...regularLedger({ salary: false }), salaryRow('11', 'November')]
    const w = backtest(once).windows[0]
    expect(w.valid).toBe(true)
    expect(w.endError).toBe(-420000)
    expect(w.endErrorDays).toBeCloseTo(420000 / 9000, 10)
    expect(w.bandHit).toBeCloseTo(9 / 30, 10)
  })

  it('a wallet created after the origin is left out of that window', () => {
    const wallets = [...WALLETS, { id: 'opay', name: 'OPay', type: 'mobile', balance: 20000, is_active: true }]
    // OPay was opened on 1 Oct and funded from GTBank that day.
    const rows = [
      ...REGULAR,
      row('f1', '2026-10-01', 20000, { category: 'Transfer Out', recipient: 'OPay' }),
      row('f2', '2026-10-01', 20000, { type: 'credit', category: 'Transfer In', wallet_id: 'opay', recipient: 'GTBank' }),
    ]
    const snapshots = snapshotsFor(rows, { opening: { ...OPENING, opay: 0 }, since: { opay: '2026-10-01' } })
    const bt = backtestForecast({ today: TODAY, wallets, transactions: rows, snapshots })
    expect(bt.valid).toBe(3)

    // The oldest window began before OPay existed: it is scored on GTBank and cash alone,
    // and the money sent to OPay is a move out of what it covers, not spending.
    const plain = backtest(REGULAR)
    expect(bt.windows[2].startBalance).toBe(plain.windows[2].startBalance)
    expect(bt.windows[2]).toMatchObject({ lowError: 0, endError: 0, bandHit: 1 })
    expect(bt.windows[2].actualLow).toEqual(plain.windows[2].actualLow)
    // The newer windows cover all three, and the total is what it was: the 20,000 only changed wallet.
    expect(bt.windows[0].startBalance).toBe(plain.windows[0].startBalance)
    expect(snapshots.find((s) => s.snapshot_date === S1).by_wallet).toMatchObject({ opay: 20000 })
    expect(bt.windows[0]).toMatchObject({ lowError: 0, endError: 0 })
  })

  it('a wallet deactivated since is still in the window, and one with no liquid wallet at the origin is invalid', () => {
    const retired = WALLETS.map((w) => (w.id === 'gt' ? { ...w, is_active: false } : w))
    expect(backtestForecast({ today: TODAY, wallets: retired, transactions: REGULAR, snapshots: snapshotsFor(REGULAR) }).valid).toBe(3)

    const savingsOnly = backtestForecast({ today: TODAY, wallets: WALLETS.filter((w) => w.type === 'savings'), transactions: REGULAR, snapshots: snapshotsFor(REGULAR) })
    expect(savingsOnly.valid).toBe(0)
    expect(savingsOnly.windows.map((w) => w.reason)).toEqual(['no_wallets', 'no_wallets', 'no_wallets'])
    expect(savingsOnly.windows[0]).toMatchObject({ origin: S1, end: '2026-12-17', startBalance: null })
  })

  it('a window with more than 20% of days missing is invalid (gaps)', () => {
    const daysOf = (from, count) => eachDay(from, addDays(from, count - 1))
    // Six of thirty missing is exactly 80% present.
    const six = backtest(REGULAR, { snap: { drop: daysOf('2026-11-20', 6) } })
    expect(six.windows[0]).toMatchObject({ valid: true, daysCompared: 24, lowError: 0 })

    const seven = backtest(REGULAR, { snap: { drop: daysOf('2026-11-20', 7) } })
    expect(seven.windows[0]).toMatchObject({ valid: false, reason: 'gaps', daysCompared: 23, startBalance: closeOn(REGULAR, S1), lowError: null, bandHit: null })
    expect(seven.valid).toBe(2)

    // The end of the window has to be there to be scored: one of its last three days.
    const noEnd = backtest(REGULAR, { snap: { drop: ['2026-12-15', '2026-12-16', '2026-12-17'] } })
    expect(noEnd.windows[0]).toMatchObject({ valid: false, reason: 'gaps', daysCompared: 27 })
    const oneAtEnd = backtest(REGULAR, { snap: { drop: ['2026-12-16', '2026-12-17'] } })
    expect(oneAtEnd.windows[0]).toMatchObject({ valid: true, daysCompared: 28, endError: 0 })

    // A snapshot that lost a wallet is a missing day, not a smaller balance.
    const partial = backtest(REGULAR, { snap: { o: (date) => (date >= '2026-11-20' && date <= '2026-11-26' ? { by_wallet: { cash: 5000, piggy: 300000 } } : {}) } })
    expect(partial.windows[0]).toMatchObject({ valid: false, reason: 'gaps', daysCompared: 23 })
  })

  it('too little history before an origin makes that window invalid (history)', () => {
    const short = REGULAR.filter((r) => r.transaction_date >= '2026-09-10')
    const bt = backtest(short)
    expect(bt.windows.map((w) => [w.valid, w.reason])).toEqual([[true, undefined], [true, undefined], [false, 'history']])
    expect(bt.windows[2].startBalance).toBe(closeOn(short, S3))
  })

  it('a cut-off read invalidates the windows it cannot cover (truncated)', () => {
    const cut = backtest(REGULAR, { input: { coveredFrom: '2026-08-15' } })
    // 56 days before 18 Oct is 23 Aug: covered. 56 days before 18 Sep is 24 Jul: not.
    expect(cut.windows.map((w) => [w.valid, w.reason])).toEqual([[true, undefined], [true, undefined], [false, 'truncated']])
    expect(cut.valid).toBe(2)
    expect(backtest(REGULAR, { input: { coveredFrom: '2026-07-24' } }).valid).toBe(3)
    expect(backtest(REGULAR, { input: { coveredFrom: '2026-12-01' } }).valid).toBe(0)
  })

  it('an unforeseen large debit shows up as a positive low error and a positive bias', () => {
    // A 120,000 purchase five days into each window, before its low.
    const shocks = [row('x1', '2026-11-22', 120000), row('x2', '2026-10-23', 120000), row('x3', '2026-09-23', 120000)]
    const bt = backtest([...REGULAR, ...shocks])
    expect(bt.valid).toBe(3)
    expect(bt.windows.map((w) => w.lowError)).toEqual([120000, 120000, 120000])
    expect(bt.windows.map((w) => w.endError)).toEqual([120000, 120000, 120000])
    expect(bt.bias).toBe(120000)
    expect(bt.biasDays).toBeCloseTo(120000 / 9000, 10)
    expect(bt.medianLowError).toBe(120000)
    expect(bt.medianLowErrorDays).toBeCloseTo(13.333, 2)
    expect(bt.worstLowErrorDays).toBeCloseTo(13.333, 2)
    // Four days before the purchase held; the 26 after it did not.
    expect(bt.bandHit).toBeCloseTo(4 / 30, 10)

    // One window out of three does not move the median.
    const once = backtest([...REGULAR, shocks[0]])
    expect(once.windows.map((w) => w.lowError)).toEqual([120000, 0, 0])
    expect(once).toMatchObject({ bias: 0, medianLowError: 0 })
    expect(once.worstLowErrorDays).toBeCloseTo(13.333, 2)
    expect(once.bandHit).toBeCloseTo((4 / 30 + 2) / 3, 10)
  })

  it('a forecast that ran low has a negative bias', () => {
    // An unforeseen credit instead, the day after each origin.
    const gifts = GIFTS
    const bt = backtest([...REGULAR, ...gifts])
    expect(bt.windows.map((w) => w.lowError)).toEqual([-60000, -60000, -60000])
    expect(bt.bias).toBe(-60000)
    expect(bt.medianLowError).toBe(60000)
    expect(bt.biasDays).toBeCloseTo(60000 / 9000, 10)
  })

  it('nothing to check against gives no valid window and does not throw', () => {
    const none = backtestForecast({ today: TODAY, wallets: WALLETS, transactions: REGULAR, snapshots: [] })
    expect(none).toMatchObject({
      valid: 0,
      medianLowError: null,
      medianEndError: null,
      medianLowErrorDays: null,
      worstLowErrorDays: null,
      bias: null,
      biasDays: null,
      bandHit: null,
      snapshotDays: 0,
    })
    expect(none.windows.map((w) => w.reason)).toEqual(['no_snapshot', 'no_snapshot', 'no_snapshot'])

    expect(backtestForecast()).toMatchObject({ windows: [], valid: 0, snapshotDays: 0 })
    expect(backtestForecast({ today: 'x' })).toMatchObject({ windows: [], valid: 0 })
    expect(backtestForecast({ today: TODAY, wallets: 'x', transactions: 5, snapshots: 'y' }).valid).toBe(0)
    expect(backtestForecast({ today: TODAY, wallets: [null, 5], transactions: [null, {}], snapshots: [null, {}, { snapshot_date: S1 }] }).valid).toBe(0)
    // Thirty days of snapshots are one short of the first origin.
    expect(backtest(REGULAR, { snap: { back: 30 } })).toMatchObject({ valid: 0, snapshotDays: 30 })
    expect(backtest(REGULAR, { snap: { back: 31 } })).toMatchObject({ valid: 1, snapshotDays: 31 })
  })
})

describe('forecastGate', () => {
  const GOOD = { valid: 3, medianLowErrorDays: 1.2, worstLowErrorDays: 4, bias: 5000, biasDays: 0.6, bandHit: 0.8 }
  const CLEAN = { unreviewed: { count: 0, debitTotal: 0, share: 0 }, refundsNetted: 0, flags: [] }

  it('passes on the regular ledger', () => {
    expect(forecastGate(backtest(REGULAR), CLEAN)).toEqual({ passed: true, reasons: [] })
    expect(forecastGate(GOOD, CLEAN)).toEqual({ passed: true, reasons: [] })
  })

  it('too few months checked', () => {
    expect(forecastGate({ ...GOOD, valid: 2 }, CLEAN)).toEqual({ passed: false, reasons: ['checked against 2 of 3 months'] })
    expect(forecastGate({ valid: 0, medianLowErrorDays: null, worstLowErrorDays: null, bias: null, biasDays: null, bandHit: null }, CLEAN).reasons).toEqual([
      'checked against 0 of 3 months',
    ])
  })

  it('the lowest close was too far off', () => {
    expect(forecastGate({ ...GOOD, medianLowErrorDays: 3.46 }, CLEAN).reasons).toEqual(['the lowest close was off by 3.5 days of usual spending (3 or fewer needed)'])
    expect(forecastGate({ ...GOOD, medianLowErrorDays: 3 }, CLEAN).passed).toBe(true)
  })

  it('one month was far off', () => {
    expect(forecastGate({ ...GOOD, worstLowErrorDays: 8.2 }, CLEAN).reasons).toEqual(['one month was off by 8.2 days of usual spending'])
    expect(forecastGate({ ...GOOD, worstLowErrorDays: 7 }, CLEAN).passed).toBe(true)
  })

  it('it leaned one way', () => {
    expect(forecastGate({ ...GOOD, bias: 23400, biasDays: 2.6 }, CLEAN).reasons).toEqual(['it ran high by 2.6 days of usual spending'])
    expect(forecastGate({ ...GOOD, bias: -23400, biasDays: 2.6 }, CLEAN).reasons).toEqual(['it ran low by 2.6 days of usual spending'])
    expect(forecastGate({ ...GOOD, bias: 18000, biasDays: 2 }, CLEAN).passed).toBe(true)
  })

  it('the usual range did not hold', () => {
    expect(forecastGate({ ...GOOD, bandHit: 0.5 }, CLEAN).reasons).toEqual(['the usual range held on 50% of days (60% needed)'])
    expect(forecastGate({ ...GOOD, bandHit: 0.6 }, CLEAN).passed).toBe(true)
  })

  it('too much unreviewed spending', () => {
    expect(forecastGate(GOOD, { ...CLEAN, unreviewed: { count: 9, debitTotal: 90000, share: 0.306 } }).reasons).toEqual(['31% of recent spending is unreviewed'])
    expect(forecastGate(GOOD, { ...CLEAN, unreviewed: { count: 9, debitTotal: 90000, share: 0.25 } }).passed).toBe(true)
  })

  it('reasons keep their order', () => {
    const bad = { valid: 1, medianLowErrorDays: 9.04, worstLowErrorDays: 12.5, bias: -90000, biasDays: 9.04, bandHit: 0.1333 }
    expect(forecastGate(bad, { unreviewed: { share: 0.4 } })).toEqual({
      passed: false,
      reasons: [
        'checked against 1 of 3 months',
        'the lowest close was off by 9.0 days of usual spending (3 or fewer needed)',
        'one month was off by 12.5 days of usual spending',
        'it ran low by 9.0 days of usual spending',
        'the usual range held on 13% of days (60% needed)',
        '40% of recent spending is unreviewed',
      ],
    })

    // Straight from a backtest: the ledger with a shock in every window breaks four of them.
    const shocks = [row('x1', '2026-11-22', 120000), row('x2', '2026-10-23', 120000), row('x3', '2026-09-23', 120000)]
    expect(forecastGate(backtest([...REGULAR, ...shocks]), CLEAN).reasons).toEqual([
      'the lowest close was off by 13.3 days of usual spending (3 or fewer needed)',
      'one month was off by 13.3 days of usual spending',
      'it ran high by 13.3 days of usual spending',
      'the usual range held on 13% of days (60% needed)',
    ])
  })

  it('takes its thresholds from the gate it is given', () => {
    expect(FORECAST_GATE.minWindows).toBe(3)
    const strict = { ...FORECAST_GATE, minWindows: 4, maxMedianLowErrorDays: 1, minBandHit: 0.9 }
    expect(forecastGate(GOOD, CLEAN, strict).reasons).toEqual([
      'checked against 3 of 4 months',
      'the lowest close was off by 1.2 days of usual spending (1 or fewer needed)',
      'the usual range held on 80% of days (90% needed)',
    ])
  })

  it('no backtest and no quality do not throw', () => {
    expect(forecastGate()).toEqual({ passed: false, reasons: ['checked against 0 of 3 months'] })
    expect(forecastGate(null, null)).toEqual({ passed: false, reasons: ['checked against 0 of 3 months'] })
    expect(forecastGate(GOOD)).toEqual({ passed: true, reasons: [] })
  })
})

describe('describeAccuracy', () => {
  it('none, with how many days of balances there are and how many it needs', () => {
    const bt = backtest(REGULAR, { snap: { back: 12 } })
    expect(describeAccuracy(bt)).toEqual({ kind: 'none', months: 0, lowError: null, endError: null, bias: null, snapshotDays: 12, neededDays: 31 })
    expect(describeAccuracy(null)).toEqual({ kind: 'none', months: 0, lowError: null, endError: null, bias: null, snapshotDays: 0, neededDays: 31 })
    expect(describeAccuracy().neededDays).toBe(BACKTEST_WINDOW_DAYS + 1)
  })

  it('partial with one or two months', () => {
    const shock = row('x1', '2026-11-22', 120000)
    const one = describeAccuracy(backtest([...REGULAR, shock], { snap: { back: 40 } }))
    expect(one).toEqual({ kind: 'partial', months: 1, lowError: 120000, endError: 120000, bias: 120000, snapshotDays: 40, neededDays: 31 })
    const two = describeAccuracy(backtest([...REGULAR, shock], { snap: { back: 70 } }))
    // The median of two is their mean.
    expect(two).toEqual({ kind: 'partial', months: 2, lowError: 60000, endError: 60000, bias: 60000, snapshotDays: 70, neededDays: 31 })
  })

  it('full with three', () => {
    expect(describeAccuracy(backtest(REGULAR))).toEqual({ kind: 'full', months: 3, lowError: 0, endError: 0, bias: 0, snapshotDays: 96, neededDays: 31 })
    expect(describeAccuracy(backtest([...REGULAR, ...GIFTS]))).toMatchObject({ kind: 'full', months: 3, lowError: 60000, endError: 60000, bias: -60000 })
  })
})
