import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildForecastFixture } from '../src/dev/forecastFixture.js'
import {
  LIQUID_TYPES,
  buildForecast,
  backtestForecast,
  prepareRows,
  snapshotUsable,
  closeOfDay,
  coverage,
} from '../src/lib/forecast.js'
import { detectIncome, billKey } from '../src/lib/schedule.js'
import { addDays, diffDays, eachDay, monthName } from '../src/lib/dayMath.js'

/**
 * The fixture feeds the Kit and the `?fixture` session, so it is held to the
 * shapes the live ledger has: a salary filed as Cash Received, a rent paid by
 * a transfer still waiting for review, snapshots written the morning after.
 * A forecast that only works on tidier data than production has would pass
 * here and fail on the phone.
 */

const TODAY = '2026-12-18'
const GT = 'w-gt'
const OPAY = 'w-opay'
const CASH = 'w-cash'
const WALLETS = [
  { id: GT, name: 'GTBank', type: 'bank', balance: 482450.75, is_active: true, alert_sender: 'gens@gtbank.com', balance_as_of: '2026-12-18T08:41:00Z' },
  { id: OPAY, name: 'OPay', type: 'mobile', balance: 23910, is_active: true, alert_sender: 'no-reply@opay-nigeria.com', balance_as_of: '2026-12-17T17:02:00Z' },
  { id: CASH, name: 'Cash', type: 'cash', balance: 6500, is_active: true },
  { id: 'w-piggy', name: 'PiggyVest', type: 'savings', balance: 410000, is_active: true },
  { id: 'w-bamboo', name: 'Bamboo', type: 'investment', balance: 1250300.4, is_active: true },
]
const LIQUID = [GT, OPAY, CASH]
const LIQUID_NOW = 482450.75 + 23910 + 6500

let n = 0
const recent = (back, type, amount, category, description, wallet_id, utc, o = {}) => ({
  id: `recent-${++n}`,
  type,
  amount,
  category,
  description,
  recipient: null,
  wallet_id,
  transaction_date: addDays(TODAY, -back),
  confidence: 'HIGH',
  reviewed: true,
  debt_id: null,
  voided: false,
  created_at: `${addDays(TODAY, -back)}T${utc}:00Z`,
  ...o,
})

/** The last ten days as the dev fixture session has them, mornings included. */
const RECENT = [
  recent(0, 'debit', 2500, 'Transport', 'Bolt ride to Wuse', OPAY, '08:41'),
  recent(0, 'debit', 4200, 'Feeding / Groceries', 'Shoprite Jabi', GT, '07:15'),
  recent(0, 'credit', 35000, 'Transfer In', 'From Tunde, refund for tickets', GT, '06:02'),
  recent(0, 'debit', 1200, 'Uncategorized', 'POS 0042 ABUJA', GT, '12:30', { reviewed: false, confidence: 'LOW' }),
  recent(1, 'debit', 15000, 'Airtime & Data', 'MTN data bundle 25GB', GT, '17:20'),
  recent(1, 'debit', 1800, 'Dining Out', 'Suya, Area 11', CASH, '19:05'),
  recent(1, 'debit', 6800, 'Electricity', 'AEDC prepaid token', GT, '09:30'),
  recent(2, 'debit', 52000, 'Rent', 'Service charge, Q4', GT, '11:00'),
  recent(3, 'credit', 420000, 'Cash Received', 'December salary', GT, '08:00', { recipient: 'Halden Ltd' }),
  recent(4, 'debit', 9500, 'Pharmacy', 'MedPlus', OPAY, '15:40'),
  recent(5, 'debit', 3200, 'Transport', 'Fuel, Total Garki', CASH, '06:50'),
  recent(6, 'debit', 12000, 'Subscriptions', 'Netflix and Spotify', GT, '05:00'),
  recent(8, 'debit', 7400, 'Feeding / Groceries', 'Market, Wuse', CASH, '10:15'),
  recent(9, 'debit', 2500, 'Transport', 'Bolt ride home', OPAY, '20:10'),
  recent(27, 'debit', 15700, 'Subscriptions', 'DSTV Compact', GT, '07:00'),
  recent(57, 'debit', 15700, 'Subscriptions', 'DSTV Compact', GT, '07:00'),
  recent(87, 'debit', 15700, 'Subscriptions', 'DSTV Compact', GT, '07:00'),
]

const fixture = buildForecastFixture({ today: TODAY, wallets: WALLETS, recentRows: RECENT })
const ALL = [...RECENT, ...fixture.transactions]
const signed = (r) => (r.type === 'credit' ? r.amount : -r.amount)
const back = (r) => diffDays(r.transaction_date, TODAY)
const shops = fixture.transactions.filter((r) => /^Shop \d+$/.test(r.recipient || ''))
const kobo = (v) => Math.round(v * 100) / 100

describe('buildForecastFixture', () => {
  it('is deterministic for a fixed date', () => {
    const again = buildForecastFixture({ today: TODAY, wallets: WALLETS, recentRows: RECENT })
    expect(again).toEqual(fixture)
    expect(JSON.stringify(again)).toBe(JSON.stringify(fixture))
  })

  it('reads no clock and rolls no dice', () => {
    const source = readFileSync(new URL('../src/dev/forecastFixture.js', import.meta.url), 'utf8')
    expect(source).not.toMatch(/Math\.random|Date\.now|new Date\(/)
  })

  it('does not touch what it is given', () => {
    const wallets = JSON.stringify(WALLETS)
    const rows = JSON.stringify(RECENT)
    buildForecastFixture({ today: TODAY, wallets: WALLETS, recentRows: RECENT })
    expect(JSON.stringify(WALLETS)).toBe(wallets)
    expect(JSON.stringify(RECENT)).toBe(rows)
  })

  it('writes rows in the shape the ledger has, each recorded at noon UTC of its own date', () => {
    const keys = [
      'id', 'type', 'amount', 'currency', 'source', 'category', 'description', 'recipient', 'note', 'explanation', 'want_or_need',
      'wallet_id', 'transaction_date', 'transaction_time', 'transaction_id', 'available_balance', 'confidence', 'reviewed', 'debt_id',
      'voided', 'created_at',
    ]
    expect(fixture.transactions.length).toBeGreaterThan(150)
    const ids = new Set()
    for (const r of fixture.transactions) {
      expect(Object.keys(r)).toEqual(keys)
      expect(r.created_at).toBe(`${r.transaction_date}T12:00:00Z`)
      expect(['debit', 'credit']).toContain(r.type)
      expect(r.amount).toBeGreaterThan(0)
      expect(r.voided).toBe(false)
      expect(LIQUID).toContain(r.wallet_id)
      expect(r.transaction_date < TODAY).toBe(true)
      ids.add(r.id)
    }
    expect(ids.size).toBe(fixture.transactions.length)
    for (const r of RECENT) expect(ids.has(r.id)).toBe(false)
    const dates = fixture.transactions.map((r) => r.transaction_date)
    expect(dates).toEqual([...dates].sort())
  })

  it('spends one to three times a day, up to ten days ago, on the bank, mobile and cash wallets', () => {
    const perDay = new Map()
    for (const r of shops) {
      perDay.set(r.transaction_date, (perDay.get(r.transaction_date) || 0) + 1)
      expect(r.type).toBe('debit')
      expect(r.reviewed).toBe(true)
      expect(r.confidence).toBe('HIGH')
      expect(['Cash Received', 'Transfer In', 'Transfer Out', 'Cash Withdrawal', 'Savings Transfer', 'Uncategorized', 'Rent']).not.toContain(r.category)
    }
    // Every day from 95 to 10 days back, and no day nearer than that.
    for (const date of eachDay(addDays(TODAY, -95), addDays(TODAY, -10))) {
      expect(perDay.get(date), date).toBeGreaterThanOrEqual(1)
      expect(perDay.get(date), date).toBeLessThanOrEqual(3)
    }
    expect(Math.min(...shops.map(back))).toBe(10)
    expect(new Set(shops.map((r) => r.wallet_id))).toEqual(new Set(LIQUID))
    // No two rows share a payee, so no shop can pass for a recurring bill.
    expect(new Set(shops.map((r) => r.recipient)).size).toBe(shops.length)
    // One factor, rounded to 50: every amount but the one that takes up the remainder.
    expect(shops.filter((r) => r.amount % 50 !== 0).length).toBeLessThanOrEqual(1)
  })

  it('starts far enough back for the oldest backtest window to have its own history', () => {
    // The 91-day origin needs 14 days of spending before it, and three salaries and rents to detect them.
    expect(Math.max(...shops.map(back))).toBeGreaterThanOrEqual(105)
    expect(Math.max(...fixture.transactions.map(back))).toBeLessThanOrEqual(225)
  })

  it('pays a salary the way the Routine files it', () => {
    const salaries = fixture.transactions.filter((r) => r.recipient === 'Halden Ltd')
    expect(salaries.map(back).filter((b) => b <= 95).sort((a, b) => a - b)).toEqual([33, 64, 94])
    for (const r of salaries) {
      expect(r).toMatchObject({ type: 'credit', amount: 420000, category: 'Cash Received', confidence: 'HIGH', reviewed: true, wallet_id: GT })
      expect(r.description).toBe(`${monthName(r.transaction_date)} salary`)
    }
  })

  it('pays rent on the 5th, the latest one by a transfer still waiting for review', () => {
    const rents = fixture.transactions.filter((r) => r.recipient === 'Landlord')
    expect(rents.length).toBeGreaterThanOrEqual(4)
    for (const r of rents) {
      expect(r.transaction_date.slice(8)).toBe('05')
      expect(r).toMatchObject({ type: 'debit', amount: 52000, category: 'Rent', wallet_id: GT })
    }
    expect(rents.map((r) => r.transaction_date)).toContain('2026-12-05')
    const latest = rents[rents.length - 1]
    expect(latest).toMatchObject({ transaction_date: '2026-12-05', reviewed: false, confidence: 'LOW' })
    for (const r of rents.slice(0, -1)) expect(r).toMatchObject({ reviewed: true, confidence: 'HIGH' })
  })

  it('has one ATM run with no cash leg and one move between own wallets a day apart', () => {
    const atm = fixture.transactions.filter((r) => r.category === 'Cash Withdrawal')
    expect(atm).toHaveLength(1)
    expect(atm[0]).toMatchObject({ type: 'debit', amount: 20000, wallet_id: GT })
    expect(fixture.transactions.filter((r) => r.category === 'Cash Received' && r.wallet_id === CASH)).toHaveLength(0)

    const out = fixture.transactions.filter((r) => r.category === 'Transfer Out')
    const into = fixture.transactions.filter((r) => r.category === 'Transfer In')
    expect(out).toHaveLength(1)
    expect(into).toHaveLength(1)
    expect(out[0]).toMatchObject({ type: 'debit', amount: 30000, wallet_id: GT })
    expect(into[0]).toMatchObject({ type: 'credit', amount: 30000, wallet_id: OPAY })
    expect(into[0].transaction_date).toBe(addDays(out[0].transaction_date, 1))
  })

  it('scales the spending so the liquid wallets closed 96 days back on 60,000', () => {
    const cut = addDays(TODAY, -96)
    const since = ALL.filter((r) => r.transaction_date > cut).reduce((sum, r) => sum + signed(r), 0)
    expect(kobo(LIQUID_NOW - since)).toBe(60000)
  })

  it('writes a snapshot for each of the last 95 days, the morning after', () => {
    expect(fixture.snapshots.map((s) => s.snapshot_date)).toEqual(eachDay(addDays(TODAY, -95), addDays(TODAY, -1)))
    for (const s of fixture.snapshots) {
      expect(Object.keys(s)).toEqual(['snapshot_date', 'total_balance', 'by_wallet', 'created_at'])
      expect(s.created_at).toBe(`${addDays(s.snapshot_date, 1)}T10:00:00Z`)
      expect(snapshotUsable(s)).toBe(true)
      expect(Object.keys(s.by_wallet)).toEqual(WALLETS.map((w) => w.id))
      expect(s.total_balance).toBe(kobo(Object.values(s.by_wallet).reduce((a, v) => a + v, 0)))
      // Savings and investments do not move.
      expect(s.by_wallet['w-piggy']).toBe(410000)
      expect(s.by_wallet['w-bamboo']).toBe(1250300.4)
    }
  })

  it('keeps every liquid closing balance above zero', () => {
    for (const s of fixture.snapshots) {
      expect(LIQUID.reduce((sum, id) => sum + s.by_wallet[id], 0), s.snapshot_date).toBeGreaterThan(0)
      expect(closeOfDay(s, ALL, LIQUID), s.snapshot_date).toBeGreaterThan(0)
      // No wallet is ever overdrawn either.
      for (const id of LIQUID) expect(s.by_wallet[id], `${id} ${s.snapshot_date}`).toBeGreaterThanOrEqual(0)
    }
  })

  it('holds in each snapshot exactly what the ledger held when it was written', () => {
    for (const s of fixture.snapshots) {
      const written = Date.parse(s.created_at)
      for (const w of WALLETS) {
        const later = ALL.filter((r) => r.wallet_id === w.id && Date.parse(r.created_at) >= written).reduce((sum, r) => sum + signed(r), 0)
        expect(kobo(s.by_wallet[w.id] + later), `${w.name} ${s.snapshot_date}`).toBe(w.balance)
      }
    }
  })

  it('gives the true close of every day once the next morning is taken back out', () => {
    for (const s of fixture.snapshots) {
      const after = ALL.filter((r) => r.transaction_date > s.snapshot_date).reduce((sum, r) => sum + signed(r), 0)
      expect(kobo(closeOfDay(s, ALL, LIQUID)), s.snapshot_date).toBe(kobo(LIQUID_NOW - after))
    }
  })

  it('adds up: the last snapshot plus the rows of today is what the wallets hold', () => {
    const last = fixture.snapshots[fixture.snapshots.length - 1]
    expect(last.snapshot_date).toBe(addDays(TODAY, -1))
    const todays = ALL.filter((r) => r.transaction_date === TODAY).reduce((sum, r) => sum + signed(r), 0)
    expect(todays).toBe(27100)
    expect(kobo(closeOfDay(last, ALL, LIQUID) + todays)).toBe(LIQUID_NOW)
    expect(coverage(WALLETS, new Date(`${TODAY}T12:00:00Z`)).startBalance).toBe(LIQUID_NOW)
    // Two of today's rows were in the ledger before 10:00 UTC, so the last snapshot already has them.
    expect(kobo(LIQUID.reduce((sum, id) => sum + last.by_wallet[id], 0))).toBe(kobo(LIQUID_NOW - 27100 + 35000 - 4200 - 2500))
  })

  const forecast = buildForecast({ today: TODAY, wallets: WALLETS, transactions: ALL, snapshots: fixture.snapshots })
  const liquidIds = new Set(LIQUID)
  const prep = prepareRows(ALL, { liquidIds, cashIds: new Set([CASH]) })

  it('lets the salary be detected from its Cash Received shape as a monthly arrival', () => {
    const incomes = detectIncome(prep.income, TODAY)
    expect(incomes[0]).toMatchObject({ label: 'Halden Ltd', amount: 420000, interval: 'monthly', lastDate: '2026-12-15', missedCycles: 0 })
    expect(forecast.status).toBe('ok')
    expect(forecast.incomeSource).toBe('detected')
    expect(forecast.arrival).toMatchObject({ label: 'Halden Ltd', amount: 420000, kind: 'income', source: 'detected' })
    expect(forecast.arrival.date > TODAY).toBe(true)
    expect(diffDays(TODAY, forecast.arrival.date)).toBeLessThanOrEqual(31)
    expect(forecast.notCounted.lateIncome).toEqual([])
    expect(forecast.allowance.untilKind).toBe('income')
  })

  it('has the unreviewed LOW rent row inside the Landlord cluster', () => {
    const landlord = forecast.bills.find((b) => b.label === 'Landlord')
    expect(landlord).toMatchObject({ interval: 'monthly', amount: 52000, lastDate: '2026-12-05', type: 'debit' })
    const waiting = fixture.transactions.find((r) => r.recipient === 'Landlord' && r.reviewed === false)
    expect(waiting.transaction_date).toBe('2026-12-05')
    expect(billKey(waiting)).toBe(landlord.key)
    expect(prep.spend.map((r) => r.id)).toContain(waiting.id)
    // It is counted, and said to be: the panel reports what it relied on.
    expect(forecast.quality.unreviewed.count).toBeGreaterThanOrEqual(1)
    expect(forecast.events.some((e) => e.label === 'Landlord' && e.date === '2027-01-05' && e.direction === 'out')).toBe(true)
    expect(forecast.events.some((e) => e.label === 'Landlord' && e.overdue)).toBe(false)
  })

  it('files the ATM withdrawal as spending and the own-wallet pair as internal', () => {
    const atm = fixture.transactions.find((r) => r.category === 'Cash Withdrawal')
    const out = fixture.transactions.find((r) => r.category === 'Transfer Out')
    const into = fixture.transactions.find((r) => r.category === 'Transfer In')
    expect(prep.spend.map((r) => r.id)).toContain(atm.id)
    expect(prep.internalIds.has(out.id)).toBe(true)
    expect(prep.internalIds.has(into.id)).toBe(true)
    expect(prep.spend.map((r) => r.id)).not.toContain(out.id)
    expect(prep.income.map((r) => r.id)).not.toContain(into.id)
    expect(prep.ownMoves).toEqual([])
  })

  it('gives buildForecast a low point on or before the arrival date', () => {
    expect(forecast.status).toBe('ok')
    expect(forecast.startBalance).toBe(LIQUID_NOW)
    expect(forecast.low.date <= forecast.arrival.date).toBe(true)
    expect(forecast.low.value).toBeGreaterThan(0)
    expect(forecast.allowance.perDay).toBeGreaterThan(0)
    expect(forecast.baseline.days).toBe(56)
    expect(forecast.baseline.typical).toBeGreaterThan(3000)
    expect(forecast.baseline.typical).toBeLessThan(30000)
    // The chart gets a recorded history to draw beside it.
    expect(forecast.history.length).toBeGreaterThanOrEqual(7)
    expect(forecast.history[forecast.history.length - 1].date).toBe(addDays(TODAY, -1))
  })

  it('gives backtestForecast three valid windows', () => {
    const backtest = backtestForecast({ today: TODAY, wallets: WALLETS, transactions: ALL, snapshots: fixture.snapshots })
    expect(backtest.windows.map((w) => [w.origin, w.valid, w.reason])).toEqual([
      ['2026-11-17', true, undefined],
      ['2026-10-18', true, undefined],
      ['2026-09-18', true, undefined],
    ])
    expect(backtest.valid).toBe(3)
    expect(backtest.snapshotDays).toBe(95)
    for (const w of backtest.windows) expect(w.daysCompared).toBe(30)
    // Each window saw its salary coming: no month is off by anything like a salary.
    for (const w of backtest.windows) expect(Math.abs(w.endError), w.origin).toBeLessThan(150000)
  })

  it('works with no recent rows, and with nothing to work on', () => {
    const alone = buildForecastFixture({ today: TODAY, wallets: WALLETS })
    expect(alone.transactions.length).toBe(fixture.transactions.length)
    expect(alone.snapshots).toHaveLength(95)
    const cut = addDays(TODAY, -96)
    const since = alone.transactions.filter((r) => r.transaction_date > cut).reduce((sum, r) => sum + signed(r), 0)
    expect(kobo(LIQUID_NOW - since)).toBe(60000)
    expect(buildForecast({ today: TODAY, wallets: WALLETS, transactions: alone.transactions, snapshots: alone.snapshots }).status).toBe('ok')

    expect(buildForecastFixture({ today: TODAY, wallets: [] })).toEqual({ transactions: [], snapshots: [] })
    expect(buildForecastFixture({ today: 'soon', wallets: WALLETS })).toEqual({ transactions: [], snapshots: [] })
    expect(buildForecastFixture({ today: TODAY, wallets: WALLETS.filter((w) => !LIQUID_TYPES.includes(w.type)) })).toEqual({ transactions: [], snapshots: [] })
    expect(() => buildForecastFixture()).not.toThrow()
  })

  it('falls back to the bank when there is no mobile or cash wallet', () => {
    const only = buildForecastFixture({ today: TODAY, wallets: [WALLETS[0], WALLETS[3]] })
    expect(new Set(only.transactions.map((r) => r.wallet_id))).toEqual(new Set([GT]))
    // A move between own wallets needs two of them.
    expect(only.transactions.filter((r) => r.category === 'Transfer Out' || r.category === 'Transfer In')).toHaveLength(0)
    expect(only.snapshots).toHaveLength(95)
  })
})
