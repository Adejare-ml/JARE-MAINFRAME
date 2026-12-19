/**
 * DEV-ONLY: half a year of ledger and three months of daily balances for the
 * forecast, generated from the wallets as they stand today.
 *
 * Pure and deterministic: the same `today` and wallets give the same rows,
 * with no clock read and no dice rolled, so a screenshot taken twice is the
 * same picture and a test can state a number.
 *
 * The rows are in the shapes the live ledger has, because a forecast that
 * only works on tidy data would pass here and fail on the phone:
 *   - the salary is a `Cash Received` credit whose narration names the month
 *     (the Routine files every incoming credit that way);
 *   - the latest rent is a transfer to a person still waiting for review;
 *   - an ATM run has no cash-wallet leg (the money left the covered wallets);
 *   - a move between own wallets lands a day apart on its two sides;
 *   - a snapshot dated D is written at 10:00 UTC on D+1 and holds whatever
 *     had reached the ledger by then.
 */
import { addDays, isYmd, monthName } from '../lib/dayMath.js'

const LIQUID = ['bank', 'mobile', 'cash']

/** Daily spending runs from here back... */
const LEDGER_START_BACK = 170
/** ...to here. Nearer days belong to the caller's own recent rows. */
const SPEND_UNTIL_BACK = 10
/** The scale is set so the liquid wallets closed this many days back on CALIBRATION_BALANCE. */
const CALIBRATION_BACK = 96
const CALIBRATION_BALANCE = 60000
const SNAPSHOT_DAYS = 95

/**
 * Pay days, in days before today. 33, 64 and 94 are the three a forecast made
 * today needs; the older two are what the backtest's oldest window (it starts
 * 91 days back and knows nothing later) needs to see the same salary coming.
 */
const SALARY_BACK = [155, 125, 94, 64, 33]
const SALARY = 420000
const RENT = 52000
const RENT_DAY = '05'
const ATM_BACK = 45
const ATM = 20000
const MOVE_OUT_BACK = 21
const MOVE = 30000

const SPENDING = [
  'Feeding / Groceries',
  'Transport',
  'Airtime & Data',
  'Dining Out',
  'Pharmacy',
  'Personal Care',
  'Entertainment',
  'Clothing & Fashion',
]

/** A linear congruential generator (Numerical Recipes constants): 0 <= n < 1, the same run every time. */
function generator(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

const kobo = (v) => Math.round(v * 100) / 100
const signed = (row) => (row.type === 'credit' ? Number(row.amount) : -Number(row.amount))
const rowId = (n) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`

/**
 * @param {{today: string, wallets: Array<{id, type, balance, is_active?}>, recentRows?: object[]}} input -
 *   `recentRows`: the caller's own rows (the last days, hand-written), counted in the balances so the snapshots agree with them
 * @returns {{transactions: object[], snapshots: Array<{snapshot_date, total_balance, by_wallet, created_at}>}}
 *   `transactions` are the generated rows only, oldest first; the caller adds its own
 */
export function buildForecastFixture({ today, wallets, recentRows = [] } = {}) {
  const all = (Array.isArray(wallets) ? wallets : []).filter((w) => w && w.id != null)
  const liquid = all.filter((w) => LIQUID.includes(w.type))
  const usable = liquid.filter((w) => w.is_active !== false)
  const bank = usable.find((w) => w.type === 'bank') || usable[0]
  if (!isYmd(today) || !bank) return { transactions: [], snapshots: [] }
  const mobile = usable.find((w) => w.type === 'mobile') || bank
  const cash = usable.find((w) => w.type === 'cash') || bank
  const recent = (Array.isArray(recentRows) ? recentRows : []).filter((r) => r && !r.voided && isYmd(r.transaction_date) && Number(r.amount) > 0)

  let serial = 0
  const row = (back, type, amount, category, wallet, o = {}) => {
    const date = addDays(today, -back)
    return {
      id: rowId(++serial),
      type,
      amount,
      currency: 'NGN',
      source: wallet.type === 'cash' ? 'manual' : wallet.type === 'mobile' ? 'opay' : 'gtbank',
      category,
      description: null,
      recipient: null,
      note: null,
      explanation: null,
      want_or_need: null,
      wallet_id: wallet.id,
      transaction_date: date,
      transaction_time: '13:00:00',
      transaction_id: null,
      available_balance: null,
      confidence: 'HIGH',
      reviewed: true,
      debt_id: null,
      voided: false,
      created_at: `${date}T12:00:00Z`,
      ...o,
    }
  }

  // Day-to-day spending. Most of it is on the bank card; the mobile and cash
  // wallets take small change, as they do when nothing tops them up.
  const next = generator(20261218)
  const shops = []
  for (let back = LEDGER_START_BACK; back >= SPEND_UNTIL_BACK; back--) {
    const count = 1 + Math.floor(next() * 3)
    for (let i = 0; i < count; i++) {
      const pick = next()
      const wallet = pick < 0.9 ? bank : pick < 0.96 ? mobile : cash
      const raw = wallet === bank ? 1500 + next() * 9000 : 300 + next() * 900
      const category = SPENDING[Math.floor(next() * SPENDING.length)]
      shops.push({ raw, row: row(back, 'debit', 0, category, wallet) })
    }
  }
  // Named after the fact so each shop is its own payee: none can pass for a bill.
  shops.forEach((s, i) => {
    s.row.recipient = `Shop ${i + 1}`
  })

  const fixed = []
  for (const back of SALARY_BACK) {
    const date = addDays(today, -back)
    fixed.push(row(back, 'credit', SALARY, 'Cash Received', bank, { recipient: 'Halden Ltd', description: `${monthName(date)} salary` }))
  }
  const rents = []
  for (let back = LEDGER_START_BACK; back >= 1; back--) {
    if (addDays(today, -back).slice(8) === RENT_DAY) rents.push(row(back, 'debit', RENT, 'Rent', bank, { recipient: 'Landlord', description: 'Transfer to Landlord' }))
  }
  // The latest one went out as a transfer to a person and has not been looked at yet.
  if (rents.length) Object.assign(rents[rents.length - 1], { reviewed: false, confidence: 'LOW' })
  fixed.push(...rents)
  fixed.push(row(ATM_BACK, 'debit', ATM, 'Cash Withdrawal', bank, { description: 'ATM withdrawal' }))
  if (mobile !== bank) {
    fixed.push(row(MOVE_OUT_BACK, 'debit', MOVE, 'Transfer Out', bank, { description: `Transfer to ${mobile.name || 'wallet'}` }))
    fixed.push(row(MOVE_OUT_BACK - 1, 'credit', MOVE, 'Transfer In', mobile, { description: `Transfer from ${bank.name || 'bank'}` }))
  }

  // One factor for every shop, so that the liquid wallets closed 96 days back
  // on 60,000: now, less everything since, has to come to that.
  const liquidIds = new Set(liquid.map((w) => w.id))
  const cut = addDays(today, -CALIBRATION_BACK)
  const liquidNow = liquid.reduce((sum, w) => sum + (Number(w.balance) || 0), 0)
  const since = (r) => r.transaction_date > cut && liquidIds.has(r.wallet_id)
  const fixedSince = [...fixed, ...recent].filter(since).reduce((sum, r) => sum + signed(r), 0)
  const inWindow = shops.filter((s) => since(s.row))
  const rawSince = inWindow.reduce((sum, s) => sum + s.raw, 0)
  const wanted = CALIBRATION_BALANCE - liquidNow + fixedSince
  const factor = rawSince > 0 && wanted > 0 ? wanted / rawSince : 1
  for (const s of shops) s.row.amount = Math.max(50, Math.round((s.raw * factor) / 50) * 50)
  // Rounding to 50 leaves a remainder; the largest shop of the window takes it.
  if (rawSince > 0 && wanted > 0) {
    const spent = inWindow.reduce((sum, s) => sum + s.row.amount, 0)
    const largest = inWindow.reduce((a, s) => (s.row.amount > a.row.amount ? s : a), inWindow[0])
    const settled = kobo(largest.row.amount + (wanted - spent))
    if (settled > 0) largest.row.amount = settled
  }

  const transactions = [...shops.map((s) => s.row), ...fixed].sort((a, b) =>
    a.transaction_date === b.transaction_date ? (a.id < b.id ? -1 : 1) : a.transaction_date < b.transaction_date ? -1 : 1,
  )

  // Each snapshot holds what the wallets held when it was written: today's
  // balance less every row that reached the ledger after that moment.
  const timed = [...transactions, ...recent].map((r) => {
    const at = Date.parse(r.created_at)
    return { r, at: Number.isFinite(at) ? at : Date.parse(`${r.transaction_date}T12:00:00Z`) }
  })
  const snapshots = []
  for (let back = SNAPSHOT_DAYS; back >= 1; back--) {
    const date = addDays(today, -back)
    const created_at = `${addDays(date, 1)}T10:00:00Z`
    const written = Date.parse(created_at)
    const by_wallet = {}
    for (const w of all) by_wallet[w.id] = Number(w.balance) || 0
    for (const { r, at } of timed) {
      if (at >= written && liquidIds.has(r.wallet_id)) by_wallet[r.wallet_id] -= signed(r)
    }
    for (const id of Object.keys(by_wallet)) by_wallet[id] = kobo(by_wallet[id])
    snapshots.push({ snapshot_date: date, total_balance: kobo(Object.values(by_wallet).reduce((sum, v) => sum + v, 0)), by_wallet, created_at })
  }

  return { transactions, snapshots }
}
