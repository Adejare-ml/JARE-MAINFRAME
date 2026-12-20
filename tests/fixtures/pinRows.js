/**
 * The ledger that pins detectRecurring's output (tests/recurring.pin.test.js)
 * and that the schedule tests read their bill clusters from.
 */

export const PIN_TODAY = '2026-07-08'

export const row = (date, amount, o = {}) => ({
  type: 'debit',
  amount,
  transaction_date: date,
  recipient: 'Netflix',
  wallet_id: 'gt',
  category: 'Subscriptions',
  ...o,
})

const dstv = { recipient: null, description: 'DSTV Compact', wallet_id: 'opay' }
const gym = { recipient: 'I-Fitness', category: 'Personal Care' }
const salary = { type: 'credit', recipient: 'Halden Ltd', category: 'Miscellaneous' }
const rent = { recipient: 'Landlord', category: 'Rent' }
const bolt = { recipient: 'Bolt', category: 'Transport' }
const piggy = { recipient: 'PiggyVest', category: 'Savings Transfer' }

export const PIN_ROWS = [
  row('2026-04-02', 4400),
  row('2026-05-01', 4400),
  row('2026-06-03', 4500),
  row('2026-07-01', 4400),
  row('2026-06-15', 1500, dstv),
  row('2026-06-22', 1500, dstv),
  row('2026-06-29', 1500, dstv),
  row('2026-07-06', 1500, dstv),
  row('2026-06-05', 8000, gym),
  row('2026-06-19', 8000, gym),
  row('2026-07-03', 8000, gym),
  row('2026-04-27', 420000, salary),
  row('2026-05-27', 420000, salary),
  row('2026-06-26', 420000, salary),
  row('2026-03-05', 52000, rent),
  row('2026-04-05', 52000, rent),
  row('2026-05-05', 52000, rent),
  row('2026-06-10', 2500, bolt),
  row('2026-06-11', 3100, bolt),
  row('2026-06-20', 1900, bolt),
  row('2026-06-01', 5000, piggy),
  row('2026-06-08', 5000, piggy),
  row('2026-06-15', 5000, piggy),
  row('2026-06-02', 4400, { voided: true }),
]
