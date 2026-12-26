import { describe, it, expect } from 'vitest'
import {
  isTaskDone,
  daysBetween,
  weeksRemaining,
  goalProgress,
  pace,
  projectedCompletion,
  decomposeMonthly,
  decomposeWeekly,

  reconcileGenerated,
  periodWindow,
  GENERATED_SLOT_BASE,
  MAX_GENERATED_PER_DAY,
  REPO_METRIC,
  staleGoals,
  rolledTargetDate,
  goalCommitments,
} from '../src/lib/planning.js'

/** August 2026: the 1st is a Saturday, the 10th a Monday, the 31st a Monday. */
const AUG_END = '2026-08-31'

describe('daysBetween', () => {
  it('counts both ends', () => {
    // A goal due on the 31st can still be worked on during the 31st. Counting
    // exclusively is how a plan quietly loses its last day.
    expect(daysBetween('2026-08-10', '2026-08-10')).toBe(1)
    expect(daysBetween('2026-08-10', '2026-08-16')).toBe(7)
  })

  it('crosses months and years', () => {
    expect(daysBetween('2026-08-31', '2026-09-01')).toBe(2)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(2)
  })

  it('returns 0 for junk rather than NaN', () => {
    // NaN propagates into a division and renders as "₦NaN", which looks like a
    // bug in the money rather than in the date.
    expect(daysBetween(null, '2026-08-10')).toBe(0)
    expect(daysBetween('not-a-date', '2026-08-10')).toBe(0)
  })
})

describe('weeksRemaining', () => {
  it('counts the current part-week as one', () => {
    // Mon 10th to Sun 30th is three calendar weeks; the 31st starts a fourth.
    expect(weeksRemaining(AUG_END, '2026-08-10')).toBe(3)
  })

  it('never returns zero', () => {
    // Dividing by zero makes the weekly target Infinity, which renders as a
    // nonsense number instead of an honest "this is due now".
    expect(weeksRemaining(AUG_END, AUG_END)).toBe(1)
    expect(weeksRemaining('2026-08-01', '2026-08-20')).toBe(1)
    expect(weeksRemaining(null, '2026-08-20')).toBe(1)
  })

  it('shrinks as the month runs out', () => {
    const early = weeksRemaining(AUG_END, '2026-08-03')
    const late = weeksRemaining(AUG_END, '2026-08-24')
    expect(early).toBeGreaterThan(late)
  })
})

describe('goalProgress', () => {
  const saving = {
    metric: 'save_at_least',
    target_amount: 40000,
    metric_category: 'Savings',
  }

  it('reads a savings goal from the ledger instead of a checkbox', () => {
    // The point of the whole feature: the goal answers for itself from the
    // transactions the Gmail sync already imported.
    const result = goalProgress(saving, [
      { type: 'credit', amount: 15000, category: 'Savings' },
      { type: 'credit', amount: 10000, category: 'Savings' },
      { type: 'credit', amount: 99000, category: 'Salary' },
    ])
    expect(result.done).toBe(25000)
    expect(result.target).toBe(40000)
    expect(result.met).toBe(false)
    expect(result.measured).toBe(true)
  })

  it('says how it knows', () => {
    // A number the app computed has to be able to explain itself.
    expect(goalProgress(saving, []).source).toContain('Savings')
    expect(goalProgress({ metric: 'manual' }).source).toBe('ticked by hand')
  })

  it('meets a savings goal only once the target is reached', () => {
    expect(goalProgress(saving, [{ type: 'credit', amount: 40000, category: 'Savings' }]).met).toBe(true)
    expect(goalProgress(saving, [{ type: 'credit', amount: 39999, category: 'Savings' }]).met).toBe(false)
  })

  it('meets a spending cap while you are still under it', () => {
    // Opposite comparison to saving, same number. Getting this backwards would
    // report a blown budget as a success.
    const cap = { metric: 'spend_under', target_amount: 20000, metric_category: 'Food' }
    expect(goalProgress(cap, [{ type: 'debit', amount: 5000, category: 'Food' }]).met).toBe(true)
    expect(goalProgress(cap, [{ type: 'debit', amount: 25000, category: 'Food' }]).met).toBe(false)
  })

  it('does not count a transfer as spending', () => {
    // Moving money to PiggyVest writes a debit on GTBank. Counting it as
    // spending made saving look like overspending -- the same bug summarizeMonth
    // was fixed for.
    const cap = { metric: 'spend_under', target_amount: 20000, metric_wallet_id: 'w1' }
    const result = goalProgress(cap, [
      { type: 'debit', amount: 50000, category: 'Savings Transfer', wallet_id: 'w1' },
      { type: 'debit', amount: 3000, category: 'Food', wallet_id: 'w1' },
    ])
    expect(result.done).toBe(3000)
    expect(result.met).toBe(true)
  })

  it('DOES count a transfer toward a savings goal', () => {
    // The mirror of the above: a savings transfer is exactly what this asks for.
    const result = goalProgress(
      { metric: 'save_at_least', target_amount: 10000, metric_category: 'Savings' },
      [{ type: 'credit', amount: 10000, category: 'Savings' }],
    )
    expect(result.done).toBe(10000)
  })

  it('scopes to the wallet when one is named', () => {
    const g = { metric: 'save_at_least', target_amount: 100, metric_wallet_id: 'w1' }
    const result = goalProgress(g, [
      { type: 'credit', amount: 60, wallet_id: 'w1' },
      { type: 'credit', amount: 40, wallet_id: 'w2' },
    ])
    expect(result.done).toBe(60)
  })

  it('ignores voided rows', () => {
    const result = goalProgress(saving, [
      { type: 'credit', amount: 5000, category: 'Savings' },
      { type: 'credit', amount: 5000, category: 'Savings', voided: true },
    ])
    expect(result.done).toBe(5000)
  })

  it('leaves savings-wallet debits out of a spending cap when told which wallets are liquid', () => {
    const cap = { metric: 'spend_under', target_amount: 20000 }
    const rows = [
      { type: 'debit', amount: 3000, category: 'Food', wallet_id: 'bank' },
      { type: 'debit', amount: 50, category: 'Bank Charges', wallet_id: 'piggy' },
    ]
    expect(goalProgress(cap, rows, { liquidWalletIds: ['bank'] }).done).toBe(3000)
    expect(goalProgress(cap, rows).done).toBe(3050)
  })

  it('does not count salary as saving when the goal names no category or wallet', () => {
    const g = { metric: 'save_at_least', target_amount: 20000 }
    const result = goalProgress(g, [
      { type: 'credit', amount: 150000, category: 'Salary', transaction_date: '2026-10-01' },
      { type: 'credit', amount: 5000, category: 'Transfer In', transaction_date: '2026-10-02' },
      { type: 'debit', amount: 8000, category: 'Savings Transfer', transaction_date: '2026-10-03' },
      { type: 'credit', amount: 8000, category: 'Savings', transaction_date: '2026-10-03' },
      { type: 'credit', amount: 2500, category: 'Investment', transaction_date: '2026-10-04' },
    ])
    // The two legs of the 8,000 move count once; salary and a transfer in not at all.
    expect(result.done).toBe(10500)
    expect(result.met).toBe(false)
  })

  it('never divides by a zero target', () => {
    expect(goalProgress({ metric: 'save_at_least', target_amount: 0 }, []).share).toBe(0)
  })
})

describe('pace', () => {
  it('rounds the per-period figure UP', () => {
    // Three slices of ₦3,333 is ₦9,999 -- a plan that never quite arrives.
    const p = pace({ target_amount: 10000 }, { done: 0 }, 3)
    expect(p.perPeriod).toBe(3334)
  })

  it('raises the number when you fall behind, rather than shrinking the goal', () => {
    // The honest direction. A plan that adjusts downward every time you miss it
    // will always report success.
    const onSchedule = pace({ target_amount: 40000 }, { done: 20000 }, 2)
    const behind = pace({ target_amount: 40000 }, { done: 0 }, 2)
    expect(behind.perPeriod).toBeGreaterThan(onSchedule.perPeriod)
  })

  it('asks for nothing once the target is met or passed', () => {
    expect(pace({ target_amount: 100 }, { done: 100 }, 4).remaining).toBe(0)
    expect(pace({ target_amount: 100 }, { done: 250 }, 4).remaining).toBe(0)
  })

  it('survives a zero or missing period count', () => {
    expect(pace({ target_amount: 100 }, { done: 0 }, 0).perPeriod).toBe(100)
    expect(Number.isFinite(pace({ target_amount: 100 }, { done: 0 }, undefined).perPeriod)).toBe(true)
  })
})

describe('projectedCompletion', () => {
  const saving = { period: 'monthly', metric: 'save_at_least', target_date: '2026-08-01' }

  it('is null for an unmeasured (manual) goal', () => {
    expect(
      projectedCompletion({ metric: 'manual' }, { measured: false }, '2026-08-10'),
    ).toBeNull()
  })

  it('is null once the goal is already met -- nothing left to project', () => {
    expect(
      projectedCompletion(saving, { measured: true, met: true, done: 150000, target: 150000 }, '2026-08-10'),
    ).toBeNull()
  })

  it('offers no completion date for a spending cap', () => {
    // There is nothing to "finish" about staying under a monthly limit.
    const cap = { period: 'monthly', metric: 'spend_under', target_date: '2026-08-01' }
    expect(
      projectedCompletion(cap, { measured: true, met: false, done: 5000, target: 20000 }, '2026-08-10'),
    ).toBeNull()
  })

  it('holds back for the first two days, same guard as runway', () => {
    // One deposit on day one reads as a blistering daily rate.
    expect(
      projectedCompletion(saving, { measured: true, met: false, done: 5000, target: 150000 }, '2026-08-01'),
    ).toBeNull()
    expect(
      projectedCompletion(saving, { measured: true, met: false, done: 5000, target: 150000 }, '2026-08-02'),
    ).toBeNull()
  })

  it('projects forward from the actual daily rate so far', () => {
    // ₦30,000 done in 10 days (2026-08-01 through 2026-08-10 inclusive) is
    // ₦3,000/day; ₦120,000 left needs 40 more days from the 10th.
    const date = projectedCompletion(
      saving,
      { measured: true, met: false, done: 30000, target: 150000 },
      '2026-08-10',
    )
    const expected = new Date('2026-08-10T00:00:00Z')
    expected.setUTCDate(expected.getUTCDate() + 40)
    expect(date).toBe(expected.toISOString().slice(0, 10))
  })

  it('is null when nothing has been contributed yet -- no rate to extrapolate', () => {
    expect(
      projectedCompletion(saving, { measured: true, met: false, done: 0, target: 150000 }, '2026-08-10'),
    ).toBeNull()
  })

  it('is null when the projection lands more than a year out', () => {
    // ₦10 done in 10 days against a ₦150,000 target is nowhere near soon.
    expect(
      projectedCompletion(saving, { measured: true, met: false, done: 10, target: 150000 }, '2026-08-10'),
    ).toBeNull()
  })
})

describe('decomposeMonthly', () => {
  // target_date is the period the goal is FOR -- the 1st for a monthly goal --
  // not a free-form deadline. The deadline is derived as the end of that month,
  // which is what keeps (period, target_date, slot) meaning "one set of goals
  // per period" across all three cadences.
  const monthly = {
    id: 'm1',
    period: 'monthly',
    title: 'Laptop fund',
    target_date: '2026-08-01',
    metric: 'save_at_least',
    target_amount: 150000,
    metric_category: 'Savings',
  }

  it('derives its deadline from the month it is anchored to', () => {
    // Same answer whichever day of August the goal is anchored to, because the
    // month's end is what matters -- storing a deadline separately would let
    // the two disagree.
    const fromFirst = decomposeMonthly(monthly, { done: 0 }, '2026-08-10')
    const fromTenth = decomposeMonthly({ ...monthly, target_date: '2026-08-10' }, { done: 0 }, '2026-08-10')
    expect(fromFirst.target_amount).toBe(fromTenth.target_amount)
  })

  it('produces one weekly goal for the current week', () => {
    const row = decomposeMonthly(monthly, { done: 0 }, '2026-08-10')
    expect(row.period).toBe('weekly')
    expect(row.target_date).toBe('2026-08-10')
    expect(row.parent_id).toBe('m1')
    expect(row.generated).toBe(true)
    expect(row.slot).toBeGreaterThanOrEqual(GENERATED_SLOT_BASE)
  })

  it('divides by the weeks actually left, not by four', () => {
    // A goal created mid-month must not pretend the earlier weeks are still
    // available -- that understates every remaining week.
    const early = decomposeMonthly(monthly, { done: 0 }, '2026-08-03')
    const late = decomposeMonthly(monthly, { done: 0 }, '2026-08-24')
    expect(late.target_amount).toBeGreaterThan(early.target_amount)
  })

  it('says nothing once the goal is met', () => {
    // A task telling you to save money you have already saved is noise, and
    // noise teaches you to ignore the list.
    expect(decomposeMonthly(monthly, { done: 150000 }, '2026-08-10')).toBe(null)
  })

  it('ignores manual goals and non-monthly goals', () => {
    expect(decomposeMonthly({ ...monthly, metric: 'manual' }, { done: 0 }, '2026-08-10')).toBe(null)
    expect(decomposeMonthly({ ...monthly, period: 'weekly' }, { done: 0 }, '2026-08-10')).toBe(null)
    expect(decomposeMonthly(null, { done: 0 }, '2026-08-10')).toBe(null)
  })

  it('carries the metric down so the child can measure itself too', () => {
    const row = decomposeMonthly(monthly, { done: 0 }, '2026-08-10')
    expect(row.metric).toBe('save_at_least')
    expect(row.metric_category).toBe('Savings')
  })
})

describe('decomposeWeekly', () => {
  const weekly = {
    id: 'w1',
    period: 'weekly',
    title: 'Laptop fund',
    metric: 'save_at_least',
    target_amount: 35000,
    metric_category: 'Savings',
  }

  it('produces today’s task', () => {
    const row = decomposeWeekly(weekly, { done: 0 }, '2026-08-10')
    expect(row.period).toBe('daily')
    expect(row.target_date).toBe('2026-08-10')
    expect(row.parent_id).toBe('w1')
    expect(row.generated).toBe(true)
  })

  it('divides by days LEFT in the week, not by seven', () => {
    // Created on Friday, it must ask for a Friday-sized share rather than
    // pretending Monday is still available.
    const monday = decomposeWeekly(weekly, { done: 0 }, '2026-08-10')
    const friday = decomposeWeekly(weekly, { done: 0 }, '2026-08-14')
    expect(monday.target_amount).toBe(5000)
    expect(friday.target_amount).toBe(11667)
  })

  it('handles the last day of the week without dividing by zero', () => {
    const sunday = decomposeWeekly(weekly, { done: 0 }, '2026-08-16')
    expect(sunday.target_amount).toBe(35000)
    expect(Number.isFinite(sunday.target_amount)).toBe(true)
  })

  it('says nothing once the week’s target is met', () => {
    expect(decomposeWeekly(weekly, { done: 35000 }, '2026-08-12')).toBe(null)
  })
})

describe('reconcileGenerated', () => {
  /** A task derived from weekly goal `w1`, for Monday 10 August. */
  const candidate = {
    parent_id: 'w1',
    period: 'daily',
    target_date: '2026-08-10',
    title: 'Set aside ₦5,000 today',
    target_amount: 5000,
    generated: true,
  }

  const stored = (over = {}) => ({ ...candidate, id: 'g1', slot: 10, completed: false, ...over })

  it('writes a task that does not exist yet, in the generated slot range', () => {
    const { write } = reconcileGenerated([candidate], [])
    expect(write).toHaveLength(1)
    expect(write[0].slot).toBeGreaterThanOrEqual(GENERATED_SLOT_BASE)
  })

  it('updates an untouched task in place when its number changes', () => {
    const { write } = reconcileGenerated([candidate], [stored({ title: 'Set aside ₦4,000 today', target_amount: 4000 })])
    expect(write).toHaveLength(1)
    // Identified by its slot, not by its id. PostgREST refuses a bulk upsert
    // whose objects have differing keys, and this array mixes updates with
    // inserts as soon as a second goal appears -- so nothing carries an id and
    // the unique index on (period, target_date, slot) does the arbitrating.
    expect(write[0].slot).toBe(10)
    expect(write[0]).not.toHaveProperty('id')
    expect(write[0].slot).toBe(10)
  })

  it('writes nothing when nothing has changed', () => {
    // Generation runs on every page load. Without this, opening Daily HQ twice
    // costs a write that sets a row to the value it already holds.
    const { write, unchanged } = reconcileGenerated([candidate], [stored()])
    expect(write).toHaveLength(0)
    expect(unchanged).toHaveLength(1)
  })

  it('never unticks a completed task', () => {
    // Mirrors DailyHQ's priority upsert, which omits `completed` on purpose so
    // an edit cannot untick a ticked box.
    const { write, kept } = reconcileGenerated([candidate], [stored({ completed: true, target_amount: 1 })])
    expect(write).toHaveLength(0)
    expect(kept).toHaveLength(1)
  })

  it('never overwrites something a person typed', () => {
    const { write, kept } = reconcileGenerated([candidate], [
      stored({ generated: false, title: 'Buy mum a gift' }),
    ])
    expect(write).toHaveLength(0)
    expect(kept[0].title).toBe('Buy mum a gift')
  })

  // The bug this rewrite exists for. Keying on (period, target_date, slot) meant
  // slots were handed out by array position, so adding one goal renumbered the
  // rest and goal A's task landed on the row belonging to goal B -- rewriting
  // it, with no error anywhere.
  it('keeps each goal on its own row when another goal appears', () => {
    const fromW1 = { ...candidate, parent_id: 'w1', title: 'W1 task' }
    const fromW2 = { ...candidate, parent_id: 'w2', title: 'W2 task' }

    const first = reconcileGenerated([fromW1], [])
    const w1Slot = first.write[0].slot

    // Next run, a second goal exists and sorts ahead of it.
    const second = reconcileGenerated(
      [fromW2, fromW1],
      [{ ...fromW1, id: 'g1', slot: w1Slot, completed: false }],
    )

    const w1Row = second.write.concat(second.unchanged).find((r) => r.parent_id === 'w1')
    const w2Row = second.write.find((r) => r.parent_id === 'w2')

    expect(w1Row.slot).toBe(w1Slot)
    expect(w2Row.slot).not.toBe(w1Slot)
  })

  it('gives two new goals on the same day distinct slots', () => {
    const { write } = reconcileGenerated(
      [
        { ...candidate, parent_id: 'a' },
        { ...candidate, parent_id: 'b' },
      ],
      [],
    )
    expect(new Set(write.map((r) => r.slot)).size).toBe(2)
  })

  it('steps over a slot already taken by a hand-typed row', () => {
    const { write } = reconcileGenerated([candidate], [
      { period: 'daily', target_date: '2026-08-10', slot: 10, generated: false, title: 'mine' },
    ])
    expect(write[0].slot).toBeGreaterThan(10)
  })

  it('restarts numbering on a different day', () => {
    const { write } = reconcileGenerated(
      [
        { ...candidate, parent_id: 'a', target_date: '2026-08-10' },
        { ...candidate, parent_id: 'b', target_date: '2026-08-11' },
      ],
      [],
    )
    expect(write.map((r) => r.slot)).toEqual([GENERATED_SLOT_BASE, GENERATED_SLOT_BASE])
  })

  it('caps how many derived tasks land on one day', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...candidate, parent_id: `p${i}` }))
    expect(reconcileGenerated(many, []).write).toHaveLength(MAX_GENERATED_PER_DAY)
  })

  it('treats a different day as a different row', () => {
    const { write } = reconcileGenerated([candidate], [
      stored({ target_date: '2026-08-09', completed: true }),
    ])
    expect(write).toHaveLength(1)
  })

  it('survives nulls and missing arguments', () => {
    expect(reconcileGenerated([null, candidate], [null]).write).toHaveLength(1)
    expect(reconcileGenerated([candidate]).write).toHaveLength(1)
    expect(reconcileGenerated([], []).write).toHaveLength(0)
  })
})

describe('isTaskDone', () => {
  const saving = {
    metric: 'save_at_least',
    target_amount: 5000,
    metric_category: 'Savings',
    completed: false,
  }

  it('reads the checkbox for a task you typed', () => {
    expect(isTaskDone({ title: 'Call the bank', completed: true }, [])).toBe(true)
    expect(isTaskDone({ title: 'Call the bank', completed: false }, [])).toBe(false)
  })

  it('reads the ledger for a measured task, ignoring the checkbox', () => {
    // A measured task never has `completed` set -- the generator refuses to
    // write it -- so trusting the column would mark every one permanently
    // undone.
    expect(isTaskDone(saving, [{ type: 'credit', amount: 5000, category: 'Savings' }])).toBe(true)
    expect(isTaskDone(saving, [{ type: 'credit', amount: 4999, category: 'Savings' }])).toBe(false)
  })

  it('flips back when the transaction behind it is voided', () => {
    // The reason doneness is derived and not stored. A stored flag would leave
    // the task ticked after the money that satisfied it was struck off.
    const rows = [{ type: 'credit', amount: 5000, category: 'Savings' }]
    expect(isTaskDone(saving, rows)).toBe(true)
    expect(isTaskDone(saving, [{ ...rows[0], voided: true }])).toBe(false)
  })

  it('treats a task with no metric as manual', () => {
    // Every row written before migration 009 is this shape.
    expect(isTaskDone({ title: 'legacy', completed: true })).toBe(true)
  })

  it('survives being handed nothing', () => {
    expect(isTaskDone(null)).toBe(false)
    expect(isTaskDone({})).toBe(false)
  })
})

// ───────────────────────────────────────────────────────────────
// Goals about code
//
// The money metrics compute their answer from transactions the browser is
// already holding. A repo goal cannot: the browser has no GitHub credentials,
// so a scheduled Action writes `evidence` and `verified_at` and this reads
// them. That one difference is what every test below is about.
// ───────────────────────────────────────────────────────────────

const repoGoal = (over = {}) => ({
  id: 'r1',
  period: 'daily',
  target_date: '2026-08-10',
  title: 'Ship the planner',
  metric: REPO_METRIC,
  target_amount: 2,
  ...over,
})

const checked = (counted, extra = {}) => ({
  verified_at: '2026-08-10T21:30:00Z',
  evidence: {
    repo: 'Adejare-ml/JARE-MAINFRAME',
    from: '2026-08-10',
    to: '2026-08-10',
    counted,
    commits: Array.from({ length: counted }, (_, i) => ({ sha: `sha${i}`, message: `work ${i}` })),
  },
  ...extra,
})

describe('periodWindow', () => {
  it('gives a daily goal the one day it is for', () => {
    expect(periodWindow({ period: 'daily', target_date: '2026-08-10' })).toEqual({
      from: '2026-08-10',
      to: '2026-08-10',
    })
  })

  it('gives a weekly goal Monday to Sunday', () => {
    expect(periodWindow({ period: 'weekly', target_date: '2026-08-10' })).toEqual({
      from: '2026-08-10',
      to: '2026-08-16',
    })
  })

  it('gives a monthly goal the whole month, from its anchor', () => {
    // `target_date` is the 1st for a monthly goal, so this looks like a no-op --
    // until a goal is anchored mid-month by hand, which is why it is derived
    // rather than assumed.
    expect(periodWindow({ period: 'monthly', target_date: '2026-08-01' })).toEqual({
      from: '2026-08-01',
      to: '2026-08-31',
    })
  })

  it('does not stop a week at a month boundary', () => {
    // Monday 31 August 2026 runs into September. A window that stopped at the
    // month end would drop six days of a real week.
    expect(periodWindow({ period: 'weekly', target_date: '2026-08-31' })).toEqual({
      from: '2026-08-31',
      to: '2026-09-06',
    })
  })

  it('returns null rather than a window of NaN', () => {
    expect(periodWindow(null)).toBe(null)
    expect(periodWindow({ period: 'daily' })).toBe(null)
    expect(periodWindow({ period: 'daily', target_date: 'whenever' })).toBe(null)
  })
})

describe('goalProgress on a repo goal', () => {
  it('reports nobody having looked as unchecked, not as zero done', () => {
    // The distinction the whole stage turns on. A goal the verifier has not
    // reached yet must not be drawn as a goal that was checked and failed --
    // the same error as reading a sync run that imported nothing as an empty
    // inbox.
    const progress = goalProgress(repoGoal())
    expect(progress.checked).toBe(false)
    expect(progress.met).toBe(false)
    expect(progress.source).toBe('not checked yet')
  })

  it('cannot be met on evidence nobody has verified', () => {
    // Defensive, and deliberately so: a row carrying evidence with no
    // `verified_at` is a half-written update, and treating it as authoritative
    // would let a failed run report success.
    const progress = goalProgress(repoGoal({ evidence: { counted: 99 } }))
    expect(progress.met).toBe(false)
  })

  it('reports a checked-and-empty day as checked, with nothing found', () => {
    const progress = goalProgress(repoGoal(checked(0)))
    expect(progress.checked).toBe(true)
    expect(progress.done).toBe(0)
    expect(progress.met).toBe(false)
  })

  it('is met once the commits reach the target', () => {
    const progress = goalProgress(repoGoal(checked(2)))
    expect(progress.done).toBe(2)
    expect(progress.met).toBe(true)
    expect(progress.share).toBe(1)
  })

  it('names the repository it counted, so the figure can be traced', () => {
    expect(goalProgress(repoGoal(checked(1))).source).toMatch(/Adejare-ml\/JARE-MAINFRAME/)
  })

  it('ignores transactions entirely', () => {
    // Passed the same rows every other goal gets, because the caller does not
    // branch. A repo goal that quietly counted a bank credit would be worse
    // than one that counted nothing.
    const withMoney = goalProgress(repoGoal(checked(1)), [
      { type: 'credit', amount: 500000, category: 'Savings' },
    ])
    expect(withMoney.done).toBe(1)
  })

  it('survives junk in the evidence column', () => {
    for (const evidence of [null, 'nonsense', {}, { counted: -4 }, { counted: 'three' }]) {
      const progress = goalProgress(repoGoal({ verified_at: 'now', evidence }))
      expect(progress.done).toBe(0)
      expect(Number.isFinite(progress.share)).toBe(true)
    }
  })
})

describe('isTaskDone on a repo goal', () => {
  it('lets a tick stand for work that left no commits', () => {
    // Office work, a review, an afternoon of decisions -- none of it shows up
    // in a repository, and a system that called that a failed day would teach
    // you to stop trusting it.
    expect(isTaskDone(repoGoal(checked(0, { completed: true })))).toBe(true)
  })

  it('is done on the evidence alone, with no tick', () => {
    expect(isTaskDone(repoGoal(checked(2)))).toBe(true)
  })

  it('is not done when neither the repo nor you say so', () => {
    expect(isTaskDone(repoGoal(checked(0)))).toBe(false)
    expect(isTaskDone(repoGoal())).toBe(false)
  })

  it('does not extend that loophole to money', () => {
    // The guard on the exception. A savings goal ticked by hand with no
    // matching credit must still read as not done, or the goal and the ledger
    // it is measured against would disagree.
    const savings = {
      metric: 'save_at_least',
      target_amount: 5000,
      metric_category: 'Savings',
      completed: true,
    }
    expect(isTaskDone(savings, [])).toBe(false)
  })
})

describe('decomposing a repo goal', () => {
  const monthly = {
    id: 'm1',
    period: 'monthly',
    target_date: '2026-08-01',
    title: 'Ship the planner',
    metric: REPO_METRIC,
    target_amount: 40,
  }

  it('divides commits by the weeks left, exactly as it divides naira', () => {
    // Nothing about the arithmetic is money-specific, which is the reason this
    // stage could be built before the model-written plans of stage 8: the
    // skeleton was already correct, only the unit and the wording differ.
    const week = decomposeMonthly(monthly, { done: 0 }, '2026-08-10')
    expect(week.target_amount).toBe(Math.ceil(40 / weeksRemaining(AUG_END, '2026-08-10')))
    expect(week.metric).toBe(REPO_METRIC)
  })

  it('states the weekly figure in commits, not in naira', () => {
    const week = decomposeMonthly(monthly, { done: 0 }, '2026-08-10')
    expect(week.title).toMatch(/commits? toward Ship the planner this week/)
    expect(week.title).not.toContain('₦')
  })

  it('states the daily figure in commits too', () => {
    const day = decomposeWeekly(
      { ...monthly, id: 'w1', period: 'weekly', target_date: '2026-08-10', target_amount: 10 },
      { done: 0 },
      '2026-08-10',
    )
    expect(day.title).toMatch(/^Ship \d+ commits? today$/)
    expect(day.target_amount).toBe(2)
  })

  it('says "1 commit", not "1 commits"', () => {
    const day = decomposeWeekly(
      { ...monthly, id: 'w1', period: 'weekly', target_date: '2026-08-16', target_amount: 1 },
      { done: 0 },
      '2026-08-16',
    )
    expect(day.title).toBe('Ship 1 commit today')
  })

  it('carries no category or wallet down the chain', () => {
    // 010's amended check accepts a repo goal without either. A derived row
    // that picked one up from somewhere would be measured against a category on
    // a card about code.
    const week = decomposeMonthly(monthly, { done: 0 }, '2026-08-10')
    expect(week.metric_category).toBe(null)
    expect(week.metric_wallet_id).toBe(null)
  })

  it('leaves the money wording untouched', () => {
    // Regression guard. The three metrics now share a title function, and
    // changing the naira format would rewrite every stored generated row once,
    // because reconcileGenerated compares titles.
    const savings = {
      id: 'm2',
      period: 'monthly',
      target_date: '2026-08-01',
      title: 'Laptop fund',
      metric: 'save_at_least',
      target_amount: 150000,
      metric_category: 'Savings',
    }
    const week = decomposeMonthly(savings, { done: 0 }, '2026-08-10')
    expect(week.title).toMatch(/^Set aside ₦[\d,]+ toward Laptop fund$/)
    expect(week.title).not.toMatch(/\.\d\d/)
  })
})

describe('a planned row is owned twice', () => {
  // The collision the planner creates. It writes one row per week of the month;
  // the generator only ever owns the current week -- so on exactly one week at
  // a time, both want the same (parent, period, target_date).
  const candidate = {
    parent_id: 'm1',
    period: 'weekly',
    target_date: '2026-08-10',
    title: '3 commits toward Ship the planner this week',
    target_amount: 3,
    generated: true,
    metric: REPO_METRIC,
  }

  const planned = {
    id: 'p1',
    parent_id: 'm1',
    period: 'weekly',
    target_date: '2026-08-10',
    slot: 31,
    title: 'Ship the planner',
    focus: 'Cover src/lib/constants.js with tests',
    plan_evidence: { cites: 'src/lib/constants.js', kind: 'path' },
    generated: false,
    completed: false,
  }

  it('gives a planned row its number instead of skipping it', () => {
    // Skipping it -- which treating it as hand-typed did -- left the planned
    // week with no target_amount, so decomposeWeekly had nothing to divide and
    // that week produced no daily task at all. Approving a plan would quietly
    // have emptied the week it was a plan for.
    const { write, kept } = reconcileGenerated([candidate], [planned])
    expect(kept).toEqual([])
    expect(write).toHaveLength(1)
    expect(write[0].target_amount).toBe(3)
    expect(write[0].slot).toBe(31)
  })

  it('never sends the words back, so the arithmetic cannot overwrite them', () => {
    // PostgREST only updates the columns in the body, so leaving these out is
    // what protects them. If they ever appeared in a payload, the next page
    // load would replace a model's sentence with a division.
    const { write } = reconcileGenerated([candidate], [planned])
    expect(write[0]).not.toHaveProperty('focus')
    expect(write[0]).not.toHaveProperty('plan_evidence')
  })

  it('still leaves a genuinely hand-typed row alone', () => {
    // The rule only loosens for rows carrying a plan. A weekly goal you typed
    // yourself is still yours.
    const typed = { ...planned, focus: null, plan_evidence: null }
    const { write, kept } = reconcileGenerated([candidate], [typed])
    expect(write).toEqual([])
    expect(kept).toHaveLength(1)
  })

  it('still leaves a ticked planned row alone', () => {
    const { write, kept } = reconcileGenerated([candidate], [{ ...planned, completed: true }])
    expect(write).toEqual([])
    expect(kept).toHaveLength(1)
  })

  it('prefers the planned row when a generated one is sitting at the same week', () => {
    // Both exist for one week if the generator ran before the plan was
    // approved. Taking whichever came last in the array would make the outcome
    // depend on row order.
    const generatedSibling = { ...planned, id: 'g1', slot: 10, focus: null, generated: true }

    for (const existing of [[generatedSibling, planned], [planned, generatedSibling]]) {
      const { write } = reconcileGenerated([candidate], existing)
      expect(write[0].slot).toBe(31)
    }
  })
})

describe('staleGoals / rolledTargetDate', () => {
  const today = '2026-11-07'
  const goals = [
    { id: 'sep', period: 'monthly', target_date: '2026-09-01', completed: false, plan_status: 'active' },
    { id: 'oct', period: 'monthly', target_date: '2026-10-01', completed: false },
    { id: 'wk', period: 'weekly', target_date: '2026-10-12', completed: false },
    { id: 'done', period: 'monthly', target_date: '2026-08-01', completed: true },
    { id: 'child', period: 'daily', target_date: '2026-09-03', completed: false, parent_id: 'sep' },
    { id: 'draft', period: 'monthly', target_date: '2026-08-01', completed: false, plan_status: 'draft' },
    { id: 'day', period: 'daily', target_date: '2026-10-20', completed: false },
  ]

  it('lists open, hand-made goals whose period ended more than two weeks ago, oldest first', () => {
    const stale = staleGoals(goals, today)
    expect(stale.map((s) => s.goal.id)).toEqual(['sep', 'wk', 'day'])
    expect(stale[0]).toMatchObject({ endedOn: '2026-09-30', daysPast: 38 })
    // October ended 7 days ago: not stale yet.
    expect(stale.find((s) => s.goal.id === 'oct')).toBeUndefined()
    expect(staleGoals(goals, '2026-11-15').map((s) => s.goal.id)).toContain('oct')
  })

  it('rolls into the current period of the same cadence', () => {
    expect(rolledTargetDate({ period: 'monthly' }, today)).toBe('2026-11-01')
    expect(rolledTargetDate({ period: 'weekly' }, today)).toBe('2026-11-02')
    expect(rolledTargetDate({ period: 'daily' }, today)).toBe(today)
  })
})

describe('goalCommitments', () => {
  /**
   * Friday 18 Dec 2026: the week is Mon 14 to Sun 20. weeksRemaining counts two
   * weeks from here to the 31st (the same figure the generated weekly goal is
   * divided by), and three from Friday the 11th.
   */
  const today = '2026-12-18'
  const WEEK = '2026-12-14'
  const MONTH = '2026-12-01'
  const liquid = new Set(['gt', 'opay', 'cash'])
  const goal = (o = {}) => ({ id: 'g1', title: 'Emergency fund', metric: 'save_at_least', period: 'weekly', target_date: WEEK, target_amount: 20000, completed: false, ...o })
  const saved = (date, amount, o = {}) => ({ id: `s-${date}-${amount}`, type: 'debit', category: 'Savings Transfer', wallet_id: 'gt', transaction_date: date, amount, ...o })
  const run = (goals, rows = [], options = { liquidWalletIds: liquid }) => goalCommitments(goals, rows, today, options)
  const brief = (e) => [e.date, e.amount]
  const sum = (events) => events.reduce((s, e) => s + e.amount, 0)

  it('a weekly save goal with 5,000 of 20,000 done gives one 15,000 event on Sunday', () => {
    const events = run([goal()], [saved('2026-12-15', 5000)])
    expect(events).toEqual([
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
        meta: { goalId: 'g1', period: 'weekly' },
      },
    ])
  })

  it('counts only what was saved inside the goal period', () => {
    // Last Sunday belongs to last week; next Monday has not happened in this week either.
    const rows = [saved('2026-12-13', 5000), saved('2026-12-21', 4000), saved('2026-12-14', 2000), saved('2026-12-20', 1000)]
    expect(run([goal()], rows).map(brief)).toEqual([['2026-12-20', 17000]])
    expect(run([goal()], [saved('2026-12-15', 5000, { voided: true })]).map(brief)).toEqual([['2026-12-20', 20000]])
  })

  it('a met goal gives nothing', () => {
    expect(run([goal()], [saved('2026-12-15', 20000)])).toEqual([])
    expect(run([goal()], [saved('2026-12-15', 12000), saved('2026-12-16', 9000)])).toEqual([])
    expect(run([goal({ target_amount: 0 })])).toEqual([])
    expect(run([goal({ target_amount: null })])).toEqual([])
  })

  it('a daily goal is one event today', () => {
    const daily = goal({ id: 'd1', period: 'daily', target_date: today, target_amount: 3000 })
    expect(run([daily], [saved(today, 1000)])).toEqual([
      expect.objectContaining({ id: 'goal:d1:2026-12-18', date: today, amount: 2000, meta: { goalId: 'd1', period: 'daily' } }),
    ])
    expect(run([goal({ id: 'd0', period: 'daily', target_date: '2026-12-17' })])).toEqual([])
    expect(run([goal({ id: 'd2', period: 'daily', target_date: '2026-12-19' })])).toEqual([])
  })

  it('a child whose parent is in the set is skipped', () => {
    const month = goal({ id: 'm1', title: 'House fund', period: 'monthly', target_date: MONTH, target_amount: 60000 })
    const week = goal({ id: 'w1', parent_id: 'm1', target_amount: 20000 })
    const day = goal({ id: 'd1', parent_id: 'w1', period: 'daily', target_date: today, target_amount: 5000 })
    const events = run([day, week, month])
    expect(new Set(events.map((e) => e.meta.goalId))).toEqual(new Set(['m1']))
    expect(sum(events)).toBe(60000)
    // With the parent gone (or closed), the child stands for itself.
    expect(run([week]).map(brief)).toEqual([['2026-12-20', 20000]])
    expect(run([week, { ...month, completed: true }]).map((e) => e.meta.goalId)).toEqual(['w1'])
    expect(run([day, week]).map((e) => e.meta.goalId)).toEqual(['w1'])
  })

  it('a goal scoped to a liquid wallet gives nothing, one scoped to a savings wallet does', () => {
    // Credits arriving on a covered wallet do not leave the covered total.
    expect(run([goal({ metric_wallet_id: 'opay' })])).toEqual([])
    const piggy = goal({ id: 'p1', metric_wallet_id: 'piggy' })
    const rows = [
      { id: 'c1', type: 'credit', category: 'Savings', wallet_id: 'piggy', transaction_date: '2026-12-16', amount: 8000 },
      // The sending leg on the bank is not on the goal's wallet, so it is not counted twice.
      saved('2026-12-16', 8000),
    ]
    expect(run([piggy], rows).map(brief)).toEqual([['2026-12-20', 12000]])
    // The ids may come as an array, and with none given nothing is taken as liquid.
    expect(goalCommitments([goal({ metric_wallet_id: 'opay' })], [], today, { liquidWalletIds: ['gt', 'opay'] })).toEqual([])
    expect(goalCommitments([goal({ metric_wallet_id: 'opay' })], [], today).map(brief)).toEqual([['2026-12-20', 20000]])
  })

  it('a monthly goal splits across the remaining weeks and the parts sum to what is left', () => {
    const month = goal({ id: 'm1', title: 'House fund', period: 'monthly', target_date: MONTH, target_amount: 100000 })
    const even = run([month], [saved('2026-12-05', 40000)])
    expect(even.map(brief)).toEqual([
      ['2026-12-20', 30000],
      ['2026-12-27', 30000],
    ])
    expect(even.map((e) => e.id)).toEqual(['goal:m1:2026-12-20', 'goal:m1:2026-12-27'])
    expect(even[0].meta).toEqual({ goalId: 'm1', period: 'monthly' })
    // Each part is the figure the generated weekly goal asks for.
    expect(even[0].amount).toBe(decomposeMonthly(month, { done: 40000 }, today).target_amount)

    // 100,000 over three weeks, a week earlier: the weekly figure rounds up to 33,334, and three of those would be 100,002.
    const uneven = goalCommitments([month], [], '2026-12-11', { liquidWalletIds: liquid })
    expect(uneven.map(brief)).toEqual([
      ['2026-12-13', 33334],
      ['2026-12-20', 33334],
      ['2026-12-27', 33332],
    ])
    expect(sum(uneven)).toBe(100000)
    expect(uneven.every((e) => e.amount > 0)).toBe(true)

    // 55,001 over two weeks: 27,501 then 27,500.
    expect(run([month], [saved('2026-12-05', 44999)]).map(brief)).toEqual([
      ['2026-12-20', 27501],
      ['2026-12-27', 27500],
    ])
  })

  it('a monthly goal stops as soon as nothing is left, and never lists a zero or negative part', () => {
    const month = goal({ id: 'm1', period: 'monthly', target_date: MONTH, target_amount: 100000 })
    // 2 left over three weeks: 1 and 1, and no third part.
    expect(goalCommitments([month], [saved('2026-12-05', 99998)], '2026-12-11').map(brief)).toEqual([
      ['2026-12-13', 1],
      ['2026-12-20', 1],
    ])
    for (const day of ['2026-12-01', '2026-12-06', '2026-12-11', today, '2026-12-22', '2026-12-28', '2026-12-31']) {
      for (const done of [0, 1, 3, 49999, 66667, 99998, 99999]) {
        const events = goalCommitments([month], [saved('2026-12-01', done)], day)
        expect(sum(events)).toBe(100000 - done)
        expect(events.every((e) => e.amount > 0)).toBe(true)
        expect(new Set(events.map((e) => e.date)).size).toBe(events.length)
        expect(events.every((e) => e.date >= day && e.date <= '2026-12-31')).toBe(true)
      }
    }
  })

  it('a monthly goal in the last week of the month is one event on the last day', () => {
    const month = goal({ id: 'm1', period: 'monthly', target_date: MONTH, target_amount: 100000 })
    expect(goalCommitments([month], [saved('2026-12-05', 40000)], '2026-12-29').map(brief)).toEqual([['2026-12-31', 60000]])
    expect(goalCommitments([month], [], '2026-12-31').map(brief)).toEqual([['2026-12-31', 100000]])
    // On a Sunday the first part falls today.
    expect(goalCommitments([month], [], '2026-12-20').map(brief)).toEqual([
      ['2026-12-20', 50000],
      ['2026-12-27', 50000],
    ])
  })

  it('spend_under and manual goals give nothing', () => {
    expect(run([goal({ metric: 'spend_under' })])).toEqual([])
    expect(run([goal({ metric: 'manual' })])).toEqual([])
    expect(run([goal({ metric: undefined })])).toEqual([])
    expect(run([goal({ metric: REPO_METRIC })])).toEqual([])
  })

  it('a draft and a completed goal give nothing', () => {
    expect(run([goal({ plan_status: 'draft' })])).toEqual([])
    expect(run([goal({ plan_status: 'rejected' })])).toEqual([])
    expect(run([goal({ completed: true })])).toEqual([])
    expect(run([goal({ plan_status: 'active' })])).toHaveLength(1)
    expect(run([goal({ plan_status: null })])).toHaveLength(1)
  })

  it('a goal from last month gives nothing, nor one for a period that has not begun', () => {
    expect(run([goal({ period: 'monthly', target_date: '2026-11-01' })])).toEqual([])
    expect(run([goal({ period: 'monthly', target_date: '2027-01-01' })])).toEqual([])
    expect(run([goal({ target_date: '2026-12-07' })])).toEqual([])
    expect(run([goal({ target_date: '2026-12-21' })])).toEqual([])
    expect(run([goal({ target_date: null })])).toEqual([])
    expect(run([goal({ target_date: 'soon' })])).toEqual([])
  })

  it('lists goals in the order given, each with its own dates', () => {
    const month = goal({ id: 'm1', title: 'House fund', period: 'monthly', target_date: MONTH, target_amount: 30000 })
    const events = run([month, goal()])
    expect(events.map((e) => [e.meta.goalId, e.date, e.amount, e.label])).toEqual([
      ['m1', '2026-12-20', 15000, 'House fund'],
      ['m1', '2026-12-27', 15000, 'House fund'],
      ['g1', '2026-12-20', 20000, 'Emergency fund'],
    ])
  })

  it('nothing and junk give [], and the input is not mutated', () => {
    expect(goalCommitments([], [], today)).toEqual([])
    expect(goalCommitments(null, null, today)).toEqual([])
    expect(goalCommitments(undefined, undefined, today)).toEqual([])
    expect(goalCommitments([null, undefined, {}], [null, undefined], today)).toEqual([])
    expect(goalCommitments([goal()], [], 'not a date')).toEqual([])
    expect(goalCommitments([goal()], [], null)).toEqual([])
    const goals = [goal()]
    const rows = [saved('2026-12-15', 5000)]
    const before = JSON.stringify([goals, rows])
    run(goals, rows)
    expect(JSON.stringify([goals, rows])).toBe(before)
  })
})
