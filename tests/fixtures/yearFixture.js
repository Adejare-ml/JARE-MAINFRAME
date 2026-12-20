/**
 * A year of ledger, sparse on purpose, for the Year in review
 * (src/lib/yearRecap.js). Through Sunday 20 December 2026, the day the
 * scheduled recap runs.
 *
 * Four months have rows (January, March, June, December); February, April,
 * May and July to November have none, and must read as "no data", not as
 * a month that cost nothing.
 *
 * What each row is for:
 * - a December 2025 MTN charge reversed on 3 January (y1, y2): the refund
 *   is found across the year boundary and netted out of January;
 * - salaries arrive as `Cash Received` on GTBank: income;
 * - an ATM run in January (y6, y7) and a PiggyVest move in March (y13, y14)
 *   and a GTBank to OPay move in December whose debit leg was filed as
 *   Uncategorized (y24, y25): own-wallet moves, neither income nor spending;
 * - a Jumia charge refunded in March (y10, y11): netted;
 * - a bank charge on the savings wallet (y15) and a voided row (y16): not
 *   counted;
 * - a hospital deposit in June (y18): the biggest single expense;
 * - an unpaired `Transfer In` from a person in June (y20): a transfer, not income;
 * - a row after the 20th (y26): outside the recap.
 */

export const THROUGH = '2026-12-20'
export const YEAR = 2026

export const wallets = [
  { id: 'gtb', name: 'GTBank', type: 'bank', balance: 300000, is_active: true },
  { id: 'opay', name: 'OPay', type: 'mobile', balance: 40000, is_active: true },
  { id: 'cash', name: 'Cash', type: 'cash', balance: 5000, is_active: true },
  { id: 'piggy', name: 'PiggyVest', type: 'savings', balance: 200000, is_active: true },
]

const row = (id, type, amount, date, category, wallet_id, extra = {}) => ({
  id, type, amount, transaction_date: date, category, wallet_id, recipient: null, description: null, voided: false, ...extra,
})

export const transactions = [
  row('y1', 'debit', 5000, '2025-12-28', 'Airtime & Data', 'gtb', { recipient: 'MTN', description: 'MTN data' }),
  // January
  row('y3', 'credit', 300000, '2026-01-02', 'Cash Received', 'gtb', { recipient: 'Halden Ltd', description: 'January salary' }),
  row('y2', 'credit', 5000, '2026-01-03', 'Cash Received', 'gtb', { description: 'MTN reversal' }),
  row('y4', 'debit', 100000, '2026-01-05', 'Rent', 'gtb', { recipient: 'Landlord' }),
  row('y5', 'debit', 20000, '2026-01-10', 'Feeding / Groceries', 'opay', { recipient: 'Shoprite' }),
  row('y6', 'debit', 10000, '2026-01-12', 'Cash Withdrawal', 'gtb', { description: 'ATM WDL' }),
  row('y7', 'credit', 10000, '2026-01-12', 'Cash Received', 'cash', { description: 'ATM cash' }),
  row('y8', 'debit', 2000, '2026-01-13', 'Transport', 'cash', { description: 'Keke' }),
  // March
  row('y9', 'credit', 300000, '2026-03-01', 'Cash Received', 'gtb', { recipient: 'Halden Ltd', description: 'March salary' }),
  row('y12', 'debit', 100000, '2026-03-05', 'Rent', 'gtb', { recipient: 'Landlord' }),
  row('y10', 'debit', 45000, '2026-03-10', 'Clothing & Fashion', 'gtb', { recipient: 'JUMIA' }),
  row('y11', 'credit', 45000, '2026-03-14', 'Cash Received', 'gtb', { description: 'REFUND JUMIA ORDER' }),
  row('y17', 'debit', 8000, '2026-03-20', 'Dining Out', 'opay', { recipient: 'Suya spot' }),
  row('y13', 'debit', 50000, '2026-03-25', 'Savings Transfer', 'gtb', { recipient: 'PiggyVest' }),
  row('y14', 'credit', 50000, '2026-03-25', 'Savings', 'piggy', { recipient: 'PiggyVest' }),
  row('y15', 'debit', 100, '2026-03-26', 'Bank Charges', 'piggy', { description: 'Fee' }),
  row('y16', 'debit', 9999, '2026-03-27', 'Transport', 'gtb', { voided: true }),
  // June
  row('y19', 'credit', 300000, '2026-06-01', 'Cash Received', 'gtb', { recipient: 'Halden Ltd', description: 'June salary' }),
  row('y21', 'debit', 3000, '2026-06-02', 'Transport', 'cash', { description: 'Keke' }),
  row('y18', 'debit', 250000, '2026-06-15', 'Pharmacy', 'gtb', { recipient: 'Reddington Hospital', description: 'Surgery deposit' }),
  row('y20', 'credit', 20000, '2026-06-16', 'Transfer In', 'gtb', { recipient: 'Tunde' }),
  // December
  row('y22', 'credit', 300000, '2026-12-01', 'Cash Received', 'gtb', { recipient: 'Halden Ltd', description: 'December salary' }),
  row('y23', 'debit', 100000, '2026-12-05', 'Rent', 'gtb', { recipient: 'Landlord' }),
  row('y24', 'debit', 40000, '2026-12-10', 'Uncategorized', 'gtb', { recipient: 'D ADEJARE OPAY' }),
  row('y25', 'credit', 40000, '2026-12-10', 'Transfer In', 'opay', { recipient: 'Daniel' }),
  row('y27', 'debit', 30000, '2026-12-18', 'Feeding / Groceries', 'opay', { recipient: 'Market' }),
  row('y28', 'debit', 5000, '2026-12-19', 'Transport', 'cash', { description: 'Bolt' }),
  row('y26', 'debit', 7000, '2026-12-22', 'Transport', 'gtb', { description: 'After the recap' }),
]

/**
 * Worked by hand:
 * - spent: January 100,000 + 20,000 + 2,000 = 122,000; March 100,000 + 8,000
 *   = 108,000 (Jumia refunded, the PiggyVest fee is on a savings wallet);
 *   June 250,000 + 3,000 = 253,000; December 100,000 + 30,000 + 5,000 =
 *   135,000. Total 618,000.
 * - income: four salaries, 1,200,000 (the MTN reversal and the Jumia refund
 *   are netted; Tunde's Transfer In is a transfer).
 * - moved aside: ATM 10,000 + PiggyVest 50,000 + OPay 40,000 = 100,000.
 * - refunds netted: 5,000 in January + 45,000 in March = 50,000.
 * - categories: Rent 300,000, Pharmacy 250,000, Feeding / Groceries 50,000,
 *   Transport 10,000, Dining Out 8,000.
 * - counted rows: 4 salaries and 10 expenses = 14.
 * - per day: 618,000 over the 354 days from 1 January to 20 December.
 * - the flat: 618,000 of 40,000,000 = 1.545%, "about 1.5%".
 */
export const EXPECTED = {
  spent: 618000,
  income: 1200000,
  net: 582000,
  movedAside: 100000,
  refundsNetted: 50000,
  transactionCount: 14,
  expenseCount: 10,
  days: 354,
  monthSpent: { '2026-01': 122000, '2026-03': 108000, '2026-06': 253000, '2026-12': 135000 },
  monthIncome: { '2026-01': 300000, '2026-03': 300000, '2026-06': 300000, '2026-12': 300000 },
  categories: [
    ['Rent', 300000],
    ['Pharmacy', 250000],
    ['Feeding / Groceries', 50000],
    ['Transport', 10000],
    ['Dining Out', 8000],
  ],
}
