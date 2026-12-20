/**
 * One month of ledger in the shapes the live Routine writes, for the
 * "one money truth" tests: every surface (Daily HQ, Budget, the week
 * review, Ask) is fed this and must report the same figures.
 *
 * Today is Wednesday 16 Dec 2026. The month starts on the 1st, the week on
 * Monday the 14th, last week on the 7th. Rows reach back to 28 Nov so a
 * refund on 2 Dec can find its charge.
 *
 * What each row is for:
 * - salary (r1) and a client payment (r19) arrive as `Cash Received`, the
 *   Routine's category for every other credit: income, though the category
 *   is a transfer one;
 * - an ATM run (r2, r3): a Cash Withdrawal on GTBank and its Cash Received
 *   leg on the cash wallet, an own-wallet move;
 * - a Jumia refund (r4, r5) filed as Cash Received, and a cross-month MTN
 *   reversal (r15 debit in November, r15c credit in December);
 * - a move into PiggyVest (r6, r7), and a GTBank to OPay move whose debit
 *   leg the ingest function filed as Uncategorized (r8, r9);
 * - an unpaired Transfer In from a person (r16), ordinary spending, a row on
 *   a deactivated bank wallet (r13), one on the savings wallet (r14), a
 *   voided row (r17) and a loan repayment linked to its debt (r20).
 */

export const TODAY = '2026-12-16'
export const BUDGET_TARGET = 250000

export const wallets = [
  { id: 'gtb', name: 'GTBank', type: 'bank', balance: 300000, is_active: true },
  { id: 'opay', name: 'OPay', type: 'mobile', balance: 40000, is_active: true },
  { id: 'cash', name: 'Cash', type: 'cash', balance: 5000, is_active: true },
  { id: 'piggy', name: 'PiggyVest', type: 'savings', balance: 200000, is_active: true },
  { id: 'bamboo', name: 'Bamboo', type: 'investment', balance: 100000, is_active: true },
  { id: 'old', name: 'Old bank', type: 'bank', balance: 0, is_active: false },
]

const row = (id, type, amount, date, category, wallet_id, extra = {}) => ({
  id, type, amount, transaction_date: date, category, wallet_id, recipient: null, description: null, voided: false, ...extra,
})

export const transactions = [
  row('r15', 'debit', 6000, '2026-11-28', 'Airtime & Data', 'gtb', { recipient: 'MTN', description: 'MTN data' }),
  row('r1', 'credit', 400000, '2026-12-01', 'Cash Received', 'gtb', { recipient: 'Halden Ltd', description: 'December salary' }),
  row('r10', 'debit', 120000, '2026-12-02', 'Rent', 'gtb', { recipient: 'Landlord' }),
  row('r15c', 'credit', 6000, '2026-12-02', 'Cash Received', 'gtb', { description: 'MTN reversal' }),
  row('r2', 'debit', 20000, '2026-12-03', 'Cash Withdrawal', 'gtb', { description: 'ATM WDL' }),
  row('r3', 'credit', 20000, '2026-12-03', 'Cash Received', 'cash', { description: 'ATM cash' }),
  row('r13', 'debit', 4500, '2026-12-04', 'Dining Out', 'old', { recipient: 'Suya spot' }),
  row('r4', 'debit', 15000, '2026-12-05', 'Clothing & Fashion', 'gtb', { recipient: 'JUMIA' }),
  row('r14', 'debit', 2000, '2026-12-06', 'Bank Charges', 'piggy', { description: 'Fee' }),
  row('r5', 'credit', 15000, '2026-12-08', 'Cash Received', 'gtb', { description: 'REFUND JUMIA ORDER' }),
  row('r18', 'debit', 7000, '2026-12-08', 'Feeding / Groceries', 'opay', { recipient: 'Market' }),
  row('r16', 'credit', 25000, '2026-12-09', 'Transfer In', 'gtb', { recipient: 'Tunde' }),
  row('r19', 'credit', 50000, '2026-12-09', 'Cash Received', 'opay', { recipient: 'Acme', description: 'Client payment' }),
  row('r20', 'debit', 10000, '2026-12-11', 'Loan Repayment', 'gtb', { recipient: 'Chuka', debt_id: 'd1' }),
  row('r8', 'debit', 30000, '2026-12-12', 'Uncategorized', 'gtb', { recipient: 'D ADEJARE OPAY' }),
  row('r9', 'credit', 30000, '2026-12-12', 'Transfer In', 'opay', { recipient: 'Daniel' }),
  row('r11', 'debit', 8000, '2026-12-14', 'Feeding / Groceries', 'opay', { recipient: 'Shoprite' }),
  row('r6', 'debit', 10000, '2026-12-15', 'Savings Transfer', 'gtb', { recipient: 'PiggyVest' }),
  row('r7', 'credit', 10000, '2026-12-15', 'Savings', 'piggy', { recipient: 'PiggyVest' }),
  row('r12', 'debit', 3000, '2026-12-15', 'Transport', 'cash', { description: 'Keke' }),
  row('r17', 'debit', 9999, '2026-12-15', 'Transport', 'gtb', { voided: true }),
]

export const goals = [
  // Weekly: 10,000 of 30,000 saved this week (r6/r7) -> 20,000 still to save.
  { id: 'g1', title: 'Save 30,000 this week', period: 'weekly', target_date: '2026-12-14', metric: 'save_at_least', target_amount: 30000, completed: false, plan_status: 'active' },
  // Today's generated share of g1: the same naira, not more of it.
  { id: 'g2', title: 'Save 5,000 today', period: 'daily', target_date: '2026-12-16', metric: 'save_at_least', target_amount: 5000, completed: false, parent_id: 'g1', generated: true, plan_status: 'active' },
  // Monthly into PiggyVest: 10,000 of 100,000 -> 90,000 still to save.
  { id: 'g3', title: 'Put 100,000 in PiggyVest', period: 'monthly', target_date: '2026-12-01', metric: 'save_at_least', target_amount: 100000, metric_wallet_id: 'piggy', completed: false, plan_status: 'active' },
]

export const debts = [
  { id: 'd1', counterparty: 'Chuka', kind: 'loan', direction: 'i_owe', principal: 100000, amount_paid: 20000, settled: false },
  { id: 'd2', counterparty: 'Bisi', kind: 'loan', direction: 'owed_to_me', principal: 25000, amount_paid: 0, settled: false },
  { id: 'd3', counterparty: 'Market ajo', kind: 'ajo', direction: 'i_owe', contribution: 10000, cycle_size: 6, cycle_position: 3, settled: false },
]

/** The rows Daily HQ reads for linked repayments. */
export const linkedRows = transactions.filter((t) => t.debt_id).map(({ id, debt_id, type, amount, voided }) => ({ id, debt_id, type, amount, voided }))

/**
 * What every surface must agree on after this change, worked by hand:
 * - income: salary 400,000 + client 50,000 (both Cash Received, unpaired, bank or mobile);
 * - spent: rent 120,000 + dining 4,500 + groceries 7,000 + 8,000 + loan 10,000 + keke 3,000;
 *   the Jumia charge is refunded, the GTBank to OPay move is a move;
 * - moved aside: ATM 20,000 + PiggyVest 10,000 + OPay move 30,000;
 * - safe to spend: liquid 345,000 - goals (20,000 + 90,000) = 235,000, held to
 *   what the budget has left, 250,000 - 152,500 = 97,500;
 * - net position: 645,000 - 70,000 owed + 25,000 owed to me + 30,000 in the ajo.
 */
export const EXPECTED = {
  liquidBalance: 345000,
  netWorth: 645000,
  income: 450000,
  spent: 152500,
  movedAside: 60000,
  refundsNetted: 21000,
  committedGoals: 110000,
  budgetLeft: 97500,
  spokenFor: 137500,
  safeToSpend: 97500,
  iOwe: 70000,
  owedToMe: 25000,
  inCycles: 30000,
  netPosition: 630000,
  thisWeekSpent: 11000,
  lastWeekSpent: 17000,
  lastWeekIncome: 50000,
}
