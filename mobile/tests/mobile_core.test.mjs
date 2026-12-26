import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createChunkedStorageAdapter } from '../src/lib/secureStorage.ts'
import { OutboxManager, createMemoryOutboxStore } from '../src/lib/outbox.ts'
import { formatNairaWhole, formatNairaCompact } from '../../src/lib/formatters.js'
import { monthPosition, netPosition } from '../../src/lib/position.js'
import { debtTotals, planPayoff } from '../../src/lib/debts.js'
import { nutritionFor, sumNutrition } from '../../src/lib/diet/nutrition.js'
import { askContext, runQuery } from '../../src/lib/nlQuery.js'
import { parseGTBankEmail } from '../../src/lib/parsers/gtbank.js'
import { parseOpayEmail } from '../../src/lib/parsers/opay.js'
import { answerMoneyQuestionLocally, estimateCaloriesLocally } from '../src/lib/chatbot.ts'

describe('secureStorage chunked Keychain/Keystore adapter', () => {
  it('chunks payloads >1800 bytes and reassembles cleanly, cleaning up on shrink/remove', async () => {
    const map = new Map()
    const driver = {
      async getItem(k) {
        return map.has(k) ? map.get(k) : null
      },
      async setItem(k, v) {
        map.set(k, v)
      },
      async deleteItem(k) {
        map.delete(k)
      },
    }
    const store = createChunkedStorageAdapter(driver, 100)
    const bigSession = JSON.stringify({ access_token: 'x'.repeat(420), refresh_token: 'y'.repeat(120) })
    await store.setItem('sb-session', bigSession)
    assert.ok(Number(map.get('sb-session__chunks')) >= 5)
    assert.equal(await store.getItem('sb-session'), bigSession)

    // Shrinking removes excess chunk keys
    await store.setItem('sb-session', 'small')
    assert.equal(await store.getItem('sb-session'), 'small')
    assert.equal(map.has('sb-session__chunks'), false)

    await store.removeItem('sb-session')
    assert.equal(await store.getItem('sb-session'), null)
  })
})

describe('OutboxManager offline queue & conflict-safe retries', () => {
  it('enqueues monotonically, handles transient backoff retries, and marks permanent failures', async () => {
    let clock = 1_000_000
    const mem = createMemoryOutboxStore()
    const outbox = new OutboxManager(mem, { now: () => clock, maxRetries: 3 })

    await outbox.enqueue('rpc:log_manual_transaction', { p_amount: 1500 }, { id: 'MAN-1' })
    await outbox.enqueue('table:weight_logs', { weight_kg: 74.2 }, { id: 'W-1' })

    // First attempt: tx fails transiently, weight succeeds
    const res1 = await outbox.flush(async (row) => {
      if (row.id === 'MAN-1') return { ok: false, error: 'timeout' }
      return { ok: true }
    })
    assert.equal(res1.synced, 1)
    assert.equal(res1.retried, 1)

    // Immediately retrying before backoff window skips MAN-1
    const resTooSoon = await outbox.flush(async () => ({ ok: true }))
    assert.equal(resTooSoon.processed, 0)

    // Advance clock past 2000ms backoff and succeed
    clock += 5000
    const res2 = await outbox.flush(async () => ({ ok: true }))
    assert.equal(res2.synced, 1)

    // Permanent failure after maxRetries
    await outbox.enqueue('table:repairs_status', { status: 'done' }, { id: 'R-1' })
    for (let i = 0; i < 3; i++) {
      clock += 60_000
      await outbox.flush(async () => ({ ok: false, error: 'bad schema' }))
    }
    const all = await outbox.listAll()
    const failed = all.find((r) => r.id === 'R-1')
    assert.equal(failed.status, 'failed_perm')

    // Single-flight flush mutex prevents concurrent duplicate execution
    let calls = 0
    await outbox.enqueue('table:goals_toggle', { completed: true }, { id: 'G-1' })
    const gate = async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 10))
      return { ok: true }
    }
    await Promise.all([outbox.flush(gate), outbox.flush(gate)])
    assert.equal(calls, 1)

    // recoverInflight resets stuck inflight rows back to pending
    await outbox.enqueue('table:projects_toggle', { completed: true }, { id: 'P-1' })
    await mem.markInflight('P-1')
    const reset = await outbox.recoverInflight()
    assert.equal(reset, 1)
  })
})

describe('@jare/core pure ESM modules work identically in Node/RN context', () => {
  it('computes formatters, monthPosition, netPosition, debts, nutrition, nlQuery, and bank parsers', () => {
    assert.equal(formatNairaWhole(125000), '₦125,000')
    assert.equal(formatNairaCompact(1500000000), '₦1.5B')

    const wallets = [{ id: 'w1', name: 'GTB', type: 'bank', balance: 200000, is_active: true }]
    const tx = [
      { id: 't1', wallet_id: 'w1', type: 'credit', amount: 50000, category: 'Salary', transaction_date: '2026-12-10', voided: false },
      { id: 't2', wallet_id: 'w1', type: 'debit', amount: 15000, category: 'Transport', transaction_date: '2026-12-12', voided: false },
    ]
    const pos = monthPosition({ wallets, rows: tx, goals: [], budgetTarget: 85000, today: '2026-12-26' })
    assert.equal(pos.income, 50000)
    assert.equal(pos.spent, 15000)
    assert.equal(pos.netWorth, 200000)

    const prevPos = monthPosition({ wallets, rows: tx, goals: [], budgetTarget: 85000, today: '2026-12-26', month: '2026-11-01' })
    assert.equal(prevPos.spent, 0)

    const np = netPosition({ netWorth: pos.netWorth, debts: [{ id: 'd1', direction: 'i_owe', principal: 40000, amount_paid: 10000 }] })
    assert.equal(np.netPosition, 170000)
    assert.equal(debtTotals([{ id: 'd1', direction: 'i_owe', principal: 40000, amount_paid: 10000 }]).iOwe, 30000)
    assert.ok(planPayoff([{ id: 'd1', name: 'Loan', direction: 'i_owe', principal: 40000, amount_paid: 10000 }], 15000, 'snowball').months >= 2)

    const item = nutritionFor({ kcal_per_100g: 200, protein_per_100g: 20, carbs_per_100g: 10, fat_per_100g: 5 }, 150)
    assert.equal(sumNutrition([item]).kcal, 300)

    const ctx = askContext({ wallets, transactions: tx, goals: [], debts: [], today: '2026-12-26' })
    const q = runQuery({ function: 'spendThisMonth', args: {} }, ctx)
    assert.equal(q.ok, true)
    assert.equal(q.result.spent, 15000)

    const gtb = parseGTBankEmail('DEBIT transaction\nDescription : POS TEST\nAmount : NGN 3500\nValue Date : 2026-12-26\nAvailable Balance : NGN 50000\nDocument Number : DOC99')
    assert.equal(gtb.amount, 3500)
    const opay = parseOpayEmail('Your transfer of ₦2,600.00 is successful.\nTransaction No.: 998877\nTransaction Date: Dec 26th, 2026 11:00:00')
    assert.equal(opay.amount, 2600)
  })
})

describe('Android chatbot offline money answers & rough calorie estimator', () => {
  it('answers spending, safe-to-spend, and category queries with speech output', () => {
    const wallets = [{ id: 'w1', name: 'OPay', type: 'bank', balance: 64500, is_active: true }]
    const tx = [
      { id: 't1', wallet_id: 'w1', type: 'credit', amount: 150000, category: 'Salary', transaction_date: '2026-12-20', voided: false },
      { id: 't2', wallet_id: 'w1', type: 'debit', amount: 28500, category: 'Food', transaction_date: '2026-12-22', voided: false },
    ]
    const ctx = askContext({ wallets, transactions: tx, goals: [], debts: [], today: '2026-12-26' })
    const foodAns = answerMoneyQuestionLocally('How much did I spend on food this month?', { ctx, today: '2026-12-26' })
    assert.equal(foodAns.matched, true)
    assert.ok(foodAns.text.includes('₦28,500'))
    assert.ok(foodAns.spokenText.includes('28,500 naira'))

    const safeAns = answerMoneyQuestionLocally('What is safe to spend?', { ctx, today: '2026-12-26' })
    assert.equal(safeAns.matched, true)
    assert.equal(safeAns.fn, 'safeToSpend')
  })

  it('estimates rough calories and macros for meal descriptions', () => {
    const est = estimateCaloriesLocally('jollof rice and 2 boiled eggs')
    assert.equal(est.matched, true)
    assert.ok(est.total_calories > 550)
    assert.ok(est.spokenText.includes('Rough estimate'))
    assert.equal(est.items.length, 2)
  })
})
