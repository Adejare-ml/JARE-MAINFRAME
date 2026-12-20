/**
 * The one-time note that says what "one money truth" changed on the day it
 * shipped, and by how much, so a headline that moves overnight is explained
 * rather than doubted.
 *
 * `legacyFigures` works this month out the way each page did before: Daily
 * HQ with no refund netting and goals from today and this week only; Budget
 * with refunds netted only when neither leg had a transfer category, and no
 * goals at all. Neither counted a salary filed as `Cash Received`. The note
 * lists each figure whose value differs from the shared reading.
 *
 * Pure apart from noteSeen/markNoteSeen, which wrap localStorage in
 * try/catch: a private window or blocked storage shows the note again next
 * time, never an error.
 */
import { summarizeMonth, safeToSpend, walletSets, TRANSFER_CATEGORIES } from './summary.js'
import { matchRefunds } from './refunds.js'
import { goalProgress, periodWindow } from './planning.js'
import { balances, monthStartOf } from './position.js'
import { monthEnd } from './dayMath.js'

export const NOTE_KEYS = { hq: 'jare_money_truth_seen_hq', budget: 'jare_money_truth_seen_budget' }

/**
 * This month as the page read it before.
 * @param {{wallets: object[], rows: object[], goals?: object[], budgetTarget: number, today: string, page: 'hq'|'budget'}} input
 * @returns {{spent: number, income: number, safeToSpend: number}}
 */
export function legacyFigures({ wallets = [], rows = [], goals = [], budgetTarget = 0, today, page = 'hq' } = {}) {
  const from = monthStartOf(today)
  if (!from) return { spent: 0, income: 0, safeToSpend: 0 }
  const to = monthEnd(from)
  const { liquidWalletIds } = walletSets(wallets)
  const liquid = balances(wallets).liquid
  let month = (rows || []).filter((t) => t && !t.voided && t.transaction_date >= from && t.transaction_date <= to)

  if (page === 'budget') {
    // The old matcher skipped every transfer category before pairing.
    const drop = new Set()
    for (const { debit, credit } of matchRefunds(month.filter((t) => !TRANSFER_CATEGORIES.includes(t.category)))) {
      drop.add(debit)
      drop.add(credit)
    }
    month = month.filter((t) => !drop.has(t))
  }
  const s = summarizeMonth(month, liquidWalletIds)

  let committedGoals = 0
  if (page === 'hq') {
    for (const g of goals || []) {
      if (!g || g.metric !== 'save_at_least') continue
      const w = periodWindow(g)
      if (!w || g.period === 'monthly' || w.from > today || w.to < today) continue
      const inPeriod = (rows || []).filter((t) => t && t.transaction_date >= w.from && t.transaction_date <= w.to)
      const p = goalProgress(g, inPeriod, { liquidWalletIds })
      committedGoals += Math.max(0, (p.target || 0) - (p.done || 0))
    }
  }
  return {
    spent: s.spent,
    income: s.income,
    safeToSpend: safeToSpend({ liquidBalance: liquid, spent: s.spent, budgetTarget, committedGoals }),
  }
}

const LABELS = { safeToSpend: 'Safe to spend', spent: 'Spent this month', income: 'Income this month' }

/**
 * The figures that moved, in a fixed order, with how much.
 * @param {{safeToSpend: number, spent: number, income: number}} before
 * @param {{safeToSpend: number, spent: number, income: number}} after
 * @param {string[]} [keys] - which figures the page shows
 * @returns {Array<{key: string, label: string, before: number, after: number, delta: number}>}
 */
export function changedFigures(before, after, keys = ['safeToSpend', 'spent', 'income']) {
  const out = []
  for (const key of keys) {
    const b = Math.round(Number(before?.[key]) || 0)
    const a = Math.round(Number(after?.[key]) || 0)
    if (a !== b) out.push({ key, label: LABELS[key] || key, before: b, after: a, delta: a - b })
  }
  return out
}

/** Whether the note for this page has been dismissed on this device. */
export function noteSeen(page, storage = globalThis.localStorage) {
  try {
    return storage?.getItem(NOTE_KEYS[page]) === '1'
  } catch {
    return false
  }
}

/** Remember the note was read. Never throws. */
export function markNoteSeen(page, storage = globalThis.localStorage) {
  try {
    storage?.setItem(NOTE_KEYS[page], '1')
  } catch {
    // Storage blocked: the note shows again next time, which is harmless.
  }
}
