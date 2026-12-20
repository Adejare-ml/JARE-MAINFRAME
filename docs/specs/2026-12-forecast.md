# Payday forecast with a ledger-grade chart, behind a backtest gate: implementation spec (track 4, revised)

Repository: `/home/user/JARE-MAINFRAME`, branch `claude/affectionate-cori-g5fh8e`. Every claim below was re-checked against the code after the two reviews. The maths was prototyped outside the repo (`/tmp/claude-0/-home-user-JARE-MAINFRAME/fc7b27b8-563f-549f-986f-2fe82f7227c8/scratchpad/rev4/pin.mjs` and `/tmp/claude-0/-home-user-JARE-MAINFRAME/fc7b27b8-563f-549f-986f-2fe82f7227c8/scratchpad/rev4/proto.mjs`); the worked numbers in section 9 come from those runs.

## 0. What ships

Budget gains a "Balance ahead" panel, labelled Preview, on the current month only. It shows: a figure "per day until money next arrives" (the most that can be spent each day, today included, without any low point going below zero); a second figure with the lowest point and its date, which switches to the scrubbed day while a finger is on the chart; one hand-rolled SVG chart (recorded history in solid ink, forecast in dashed pencil with a usual-range band, cliffs where dated payments land, ticks for dated events, a ring on the low point, a ruled margin column of figures); how far off the forecast was when replayed over stored `wallet_snapshots`; which wallets are covered; how many unreviewed rows it relies on. No existing Budget figure changes. Nothing is wired into Daily HQ, `insight.js`, `reminders.js` or the push. No migration. No animation.

## 1. Goals and non-goals

Goals
1. `src/lib/forecast.js` (pure): row classification, dated events, daily liquid projection, low point, per-day allowance, low/high band, wallet coverage, backtest, gate.
2. Income: detect recurring credits; fall back to end of month or 30 days; owner can pin a date and amount.
3. `src/components/ui/TimeSeries.jsx` with geometry and scrub logic in `src/lib/timeseries.js`.
4. Budget forecast panel with all wording in a pure module; NetWorthSparkline swapped through a wrapper.
5. Kit section, fixture data in live shapes, a scrub capture in `scripts/shots.mjs`.

Non-goals (do not build)
- Daily HQ hero, `src/lib/insight.js`, `src/lib/reminders.js`, `scripts/remind.mjs`, any push.
- Any edit to `src/lib/recurring.js` (zero bytes change), `src/components/daily/UpcomingBills.jsx`, `src/lib/summary.js`, `src/lib/refunds.js`, `src/lib/queries.js`, `src/lib/sparkline.js`, `src/components/diet/WeightTab.jsx`, `src/index.css`.
- A variable-amount "regular" class, weekday baselines, interest, more than one pin, weekly or fortnightly pins, a pin name, haptics on scrub, a reveal animation, a migration, new npm dependencies.

## 2. The model (binding definitions)

D1. Covered wallets: `type` in `bank|mobile|cash` and `is_active !== false`. Start balance = sum of their `balance`; identical to `liquidBalance` in Budget.jsx line 225.

D2. History wallets: every wallet of a liquid type, active or not (the rule at Budget.jsx lines 245 to 247), plus rows with no `wallet_id`.

D3. Row classes. A row is valid when it is not voided, `amount > 0`, `type` is `debit` or `credit`, and `transaction_date` is a real date. Classification follows what happened to the covered total, not the category, because the Routine files salary and every "other credit" as `Cash Received` (docs/routine-prompt.md line 63) and the ingest function rewrites a transfer whose counterparty is not the owner to `Uncategorized` LOW (055 lines 322 to 331).
- Pairing (own-wallet moves). Candidates are valid rows with a `wallet_id` whose category is in `TRANSFER_CATEGORIES` or is `Uncategorized`. A debit and a credit pair when: different wallets, equal amount to the kobo, dates at most 1 day apart, at least one of the two categories is in `TRANSFER_CATEGORIES`, and at least one wallet is a history wallet. Debits are taken in (date, id) order; each takes the unused credit that is same-day if any, else the earliest, then lowest id. Each row pairs once.
- Paired, both wallets are history wallets: both `internal` (ignored).
- Paired, the other wallet is savings or investment: `ownMove`, signed (credit +, debit -).
- Unpaired, category in `['Savings Transfer', 'Savings', 'Investment']`: `ownMove`, signed.
- Unpaired credit with category `Cash Received` on a wallet whose type is `cash`: `cashSurplus` (the evening cash check found more than recorded; CashReconciliation.jsx writes exactly this row). It reduces that day's spending.
- Every other credit on a history wallet: `income` (this includes unpaired `Cash Received` on bank or mobile wallets and unpaired `Transfer In`).
- Every other debit on a history wallet: `spend` (this includes unpaired `Cash Withdrawal` and `Transfer Out`: the money left the covered wallets).
- Rows on savings or investment wallets are in no class.

D4. Refunds. `excludeRefunded` (src/lib/refunds.js) is run on shallow copies of the `spend` and `income` rows whose category is replaced by `'Miscellaneous'` when it is in `TRANSFER_CATEGORIES` (its `usable()` at lines 40 to 42 would otherwise drop the `Cash Received` credits the Routine uses for refunds). Both legs of each returned pair are removed from `spend` and `income` by id. The originals are never mutated.

D5. Unreviewed rows are counted, not excluded. A row with `reviewed === false` takes part in everything: pairing, bill and income detection, the baseline, and settling an expected payment. Its amount, date, direction and payee are certain (routine prompt: "the direction and the amount are always certain"); only its category is a guess, and after D3 the category no longer decides anything. Leaving such rows out would make a rent paid by transfer look unpaid (subtracted twice), an arrived salary look still expected (added twice), and usual spending look lower than it is. The panel states how many unreviewed rows from the baseline window the estimate relies on and their naira total, with a Review link. This departs from the brief's "exclude from baselines"; see Decisions.

D6. Dated events (predicted one by one):
- Bills: debit candidates from the untouched `detectRecurring`, fed `spend` rows of the last 100 days.
- Income: `detectIncome` (new, `src/lib/schedule.js`) over `income` rows of the last 130 days; plus the owner's pin.
- Debts: instalments and one-off due dates for loans I owe; the next ajo or esusu contribution; payouts (inflow).
- Goal commitments: what is still to save on current-period `save_at_least` goals that move money out of the covered wallets.
- An expected payment that the ledger shows already happened is dropped (section 5.5, settlement).
- Money owed to me is never counted; it is listed as not counted.

D7. Baseline (predicted statistically). Daily totals = `spend` debits minus `cashSurplus` credits, floored at 0 per day, leaving out: members of a detected bill cluster, rows that settled an expected payment, and in live mode rows with a `debt_id`, rows in `Loan Repayment` when an open loan I owe exists, and rows in `Ajo / Esusu` when an open rotating debt exists. Window: 56 days ending on the last fully booked day (live: `settledThrough`, normally yesterday; replay: the origin day), not starting before the first row on record. Days above the 95th percentile (nearest rank) are capped at it. `typical` = mean of the capped series, `sd` = its population standard deviation. Fewer than 14 days means insufficient history. One-off large purchases are therefore not forecast; the backtest's bias figure reports the cost of that choice.

D8. Own-savings moves are not predicted and are not in the baseline. The backtest removes them from the actual series.

D9. Projection, end-of-day values, day 0 = today.
- Bank balances move once a day (audit 08:00 UTC; snapshot dated D written 10:00 UTC on D+1, 037 lines 11 to 13). So the balance now is the close of the last booked day plus whatever of today is already recorded. Today is a spending day.
- `pre[0] = startBalance - dayZeroSpend`; `pre[i] = value[i-1] - typical` for i >= 1.
- `trough[i] = pre[i] - outflow[i]` (money out lands before money in); `value[i] = trough[i] + inflow[i]`.
- `spread[i] = BAND_Z * sd * sqrt(i + openDays)`; `low = value - spread`, `high = value + spread`.
- Live: `openDates` = the days after `settledThrough` up to today (one day when the audit ran today, two when it has not, at most three). `booked(d)` = baseline-eligible spending already in the ledger dated d. `gone` = sum over open dates before today of `max(0, typical - booked(d))`. `dayZeroSpend = gone + max(0, typical - booked(today))`. `openDays = openDates.length`.
- Replay: `dayZeroSpend = 0`, `openDays = 0`. A live forecast on day T with balance B and no rows dated T equals a replay from origin T-1 with balance B, day for day. This is tested.

D10. Low point: the day with the smallest `trough` (earliest on ties): `{date, value: trough, i, beforeInflow: inflow[i] > 0}`. The band low point is `trough[i] - spread[i]` at its own minimum.

D11. Per-day allowance: the largest constant daily spend, today included, that keeps every trough in the horizon at or above zero.
- Each inflow event has a `bankDate`: its date when firm (pinned, payout); `date + lateDays` when detected (the latest it has been observed to arrive, section 5.2); none when it is already late (a late income is drawn on the chart from tomorrow but never counted on).
- Checkpoints: every `bankDate` inside the horizon, and the horizon end.
- `avail(c) = (startBalance - gone) + inflows with bankDate < c - outflows dated <= c`; `n(c) = diffDays(today, c) + 1`.
- `perDay = max(0, floor(min over c of avail(c) / n(c)))`. The binding checkpoint gives `until`, `days = n`, `committed` (outflows dated today to `until`), `short` when its `avail < 0`.
- With every `bankDate` equal to its date, projecting with `typical = dayZeroSpend = avail/n` puts the trough at the binding date at exactly zero, so headline and chart cannot contradict each other. This is tested.

D12. Backtest: three non-overlapping 30-day windows with origins 31, 61 and 91 days back (shifted back up to 2 days to find a usable snapshot). For origin S: start balance = `closeOfDay` of the snapshot dated S over the window's wallets (liquid-type ids present in `by_wallet` at S); the forecast is rebuilt in replay mode from rows with `transaction_date <= S` and `created_at` earlier than that snapshot's `created_at` (what the app knew then), with no debts, goals or pin (those tables have no history). Actual for day d = `closeOfDay(d)` minus signed own moves dated in (S, d]. Errors compare end-of-day `value` with actual.

D13. Snapshot semantics. The row dated D holds balances as of about 10:00 UTC on D+1, so it already contains the early-morning rows of D+1. `closeOfDay(snapshot) = sum of by_wallet over the ids - signed sum of rows on those wallets with transaction_date > D and created_at before the snapshot's created_at` (fallback instant `D+1 T10:00Z` when `created_at` is missing). A snapshot is usable only when `by_wallet` is non-empty and its `created_at`, read in Lagos time (UTC+1), falls on D+1 (snapshots written by the old Actions script ran late and are skipped). Rows that reach the ledger days after their date still blur the actual series for those days; this is not corrected because balances follow the alert's stated balance and row-level correction would be a guess. It is stated in the code comment and in the details copy.

## 3. Storage of the pinned income: no migration

`user_settings` is a text key/value table with a unique index on `key` and owner RLS (013, 015) and is already in `EXPORT_TABLES` (export.js line 40). The pin is one row: key `expected_income`, value JSON text `{"v":1,"date":"2026-12-27","amount":420000,"repeat":"monthly"}`, `repeat` is `none|monthly`.

No schema change, so no `056+` file, no `GATED_COLUMNS` entry, no `scripts/db-test.mjs` change. Pre-migration behaviour: not applicable. A missing row, an unreadable value or a failed read all mean "no pin" (`console.warn` on a failed read). Columns the forecast reads that arrive with older migrations are gated the usual way: `transactions.voided` (006), `transactions.debt_id` (029), `wallet_snapshots.total_balance` (018), `goals.metric` (009), `goals.plan_status` (011, through `excludeDrafts`), `sync_runs.job` (025, through `useSystemStatus`). `debts` is read with `select('*')`, so `monthly_payment` (021) and `match_payee` (039) are simply absent when missing.

## 4. Files

New
- `src/lib/dayMath.js`, `src/lib/schedule.js`, `src/lib/forecast.js`, `src/lib/forecastCopy.js`, `src/lib/timeseries.js`, `src/lib/forecastData.js`
- `src/components/ui/TimeSeries.jsx`
- `src/components/budget/ForecastPanel.jsx`, `src/components/budget/ExpectedIncomeSheet.jsx`
- `src/dev/KitCharts.jsx`, `src/dev/forecastFixture.js`
- `tests/recurring.pin.test.js`, `tests/dayMath.test.js`, `tests/schedule.test.js`, `tests/forecast.test.js`, `tests/forecast.backtest.test.js`, `tests/forecastCopy.test.js`, `tests/timeseries.test.js`, `tests/timeseries.render.test.js`, `tests/readout.whole.test.js`, `tests/forecastData.test.js`, `tests/forecastFixture.test.js`, `tests/forecast.style.test.js`

Changed
- `src/lib/debts.js`: new `debtEvents` appended; nothing existing edited.
- `src/lib/planning.js`: new `goalCommitments` appended, one import line added; nothing existing edited.
- `src/components/ui/NetWorthSparkline.jsx`: becomes a wrapper over `TimeSeries` (same file, default export and `snapshots` prop).
- `src/pages/Budget.jsx`: one import, one JSX line.
- `tests/debts.test.js`, `tests/planning.test.js`: new describe blocks.
- `src/dev/fixture.js`: forecast data, two debts, a real `range()`.
- Shared with the other track (section 12): `src/components/ui/Readout.jsx`, `src/dev/Kit.jsx`, `scripts/shots.mjs`, `docs/design-system.md`, `.github/workflows/ci.yml`.

Not changed, by design: `src/lib/recurring.js`, `tests/recurring.test.js`, `src/index.css`.

## 5. Pure modules

All imports between `src/lib` modules use the explicit `.js` extension (CI loads them under plain Node).

### 5.1 `src/lib/dayMath.js`

UTC arithmetic on `YYYY-MM-DD` strings; no `Date` in any signature; no `Intl`.

```js
export function isYmd(s)                       // strict /^\d{4}-\d{2}-\d{2}$/ and a real date
export function dayNumber(ymd)                 // days since epoch (UTC); NaN when invalid
export function ymdFromDayNumber(n)
export function addDays(ymd, n)
export function diffDays(a, b)                 // b minus a, whole days
export function monthEnd(ymd)
export function addMonthsClamped(ymd, months, dayOfMonth) // dayOfMonth defaults to ymd's own; clamped to the target month's length
export function eachDay(from, to)              // inclusive; [] when to < from; capped at 400
export function ymdAtOffset(iso, offsetMinutes) // the calendar date of an ISO instant at a fixed UTC offset; null when unreadable
export function formatDay(ymd)                 // 'Sat 26 Dec' from fixed arrays
export function shortDay(ymd)                  // '26 Dec'
export function monthName(ymd)                 // 'December'
```

### 5.2 `src/lib/schedule.js` (new; `recurring.js` is not edited)

Reviewer 1 was right that `recurring.js` already declares `addDays`, `daysBetween` and `median` at module level (lines 36, 43, 51), so importing day helpers into it would not parse. The revision goes further: nothing is added to `recurring.js` at all. Imports: `./dayMath.js` only.

```js
/** The same three cadences detectRecurring uses (recurring.js lines 30 to 34). One table for detection and lateness. */
export const CADENCES = [
  { label: 'weekly', days: 7, slack: 2 },
  { label: 'biweekly', days: 14, slack: 3 },
  { label: 'monthly', days: 30, slack: 5 },
]
export const SLACK_DAYS = { weekly: 2, biweekly: 3, monthly: 5 }

/** The key detectRecurring gives a row's cluster: `${who}::${wallet_id || ''}::${type}`, who = (recipient || description).trim().toLowerCase(); null when who is empty. */
export function billKey(t)

/** A payee string with months, digits, punctuation and bank boilerplate removed. '' when nothing is left. */
export function payeeKey(t)
```
`payeeKey`: lowercase `recipient || description`; remove whole-word month names and their short forms (jan, january ... sep, sept, september ... dec, december); replace every non-letter run with a space; keep words of 3 or more letters not in `['the','and','for','from','nip','trf','transfer','payment','ref','via','ussd','web','mob','mobile','app','inward','outward','credit','alert']`; join with single spaces. `'NOVEMBER SALARY 2026 HALDEN LTD'` gives `'salary halden ltd'`; `'NIP/TRF FROM ADEWALE T. REF 20391'` gives `'adewale'`; `'00123'` gives `''`.

```js
export const INCOME_MIN_OCCURRENCES = 3
export const INCOME_MAX_OCCURRENCES = 6
export const INCOME_AMOUNT_TOLERANCE = 0.25
export const INCOME_MIN_AMOUNT = 5000

/**
 * Recurring credits. The caller passes rows it already considers income; category is not looked at.
 * @returns {Array<{key, label, type: 'credit', amount, interval, occurrences, lastDate, nextExpected,
 *   stepDays, anchorDay: number|null, lateDays, missedCycles: 0|1}>} largest amount first
 */
export function detectIncome(rows, today, { minAmount = INCOME_MIN_AMOUNT } = {})
```
Algorithm:
1. Keep rows with `type === 'credit'`, not voided, amount > 0, a real date `<= today`.
2. Group by `` `${payeeKey(t) || 'unnamed'}::${t.wallet_id || ''}` ``. Inside a group sum rows of the same day into one occurrence. Drop occurrences under `minAmount`. Keep the most recent 6.
3. Need at least 3 occurrences. `m` = median amount; every amount within 25% of `m`, else skip the group.
4. Gaps between consecutive occurrences. Take the first cadence for which every gap is within `slack` of `days`, allowing at most one gap within `2 * slack` of `2 * days` (one missed cycle; `missedCycles = 1`; that gap is halved before any median). No cadence: skip.
5. `stepDays = round(median(gaps))`; `next = addDays(lastDate, stepDays)`. Day-of-month anchoring happens only for monthly groups whose days of month all lie within 3 of each other without wrapping (`max(day) - min(day) <= 3`): `anchorDay = round(median(days))`, and `nextExpected` is the date with that day of month (clamped to the month's length) nearest to `next`, chosen from `addMonthsClamped(next, k, anchorDay)` for k in -1, 0, 1 and at least 15 days after `lastDate`. Otherwise `anchorDay = null` and `nextExpected = next`. (The first draft took a median of days of month, which is wrong for pay that straddles a month boundary; reviewer 1 was right.)
6. `lateDays`: anchored, `clamp(max over occurrences of (day of month - anchorDay), 0, slack)`; otherwise `clamp(ceil(max(gaps) - median(gaps)), 0, slack)`.
7. `amount` = median of the last 3 occurrence amounts. `label` = trimmed `recipient` of the latest row, else `payeeKey` with a capital first letter, else `'Income'`.
8. Sort by `amount` descending. Never throws; junk input returns `[]`.

Prototype results (use as test expectations): credits on 28 Sep, 30 Oct (420,000) and 27 Nov (455,000) 2026 described "September salary", "October salary", "November salary" on wallet `gt` give one candidate: key `salary::gt`, monthly, `stepDays 30`, `anchorDay 28`, `nextExpected '2026-12-28'`, `lateDays 2`, `amount 420000`. 31 Jan, 1 Mar, 31 Mar, 1 May give `anchorDay null`, `nextExpected '2026-05-31'`. 30 Jun, 31 Jul, 1 Sep, 1 Oct, 31 Oct, 1 Dec give `nextExpected '2027-01-01'`. 1 Apr, 1 May, 30 May give `'2026-06-29'`. 25 Sep, 23 Oct, 25 Nov give `anchorDay 25`, `'2026-12-25'`, `lateDays 0`. 27 Jul, 27 Aug, 27 Oct, 27 Nov give `missedCycles 1`, `'2026-12-27'`.

```js
/**
 * The dated occurrences of a recurring candidate (a detectRecurring bill or a detectIncome credit) inside [today, to].
 * @param {{lastDate, nextExpected, interval, stepDays?, anchorDay?}} candidate
 * @param {{today: string, to: string, lateOffset?: 0|1}} window - 0 for money out (due today), 1 for money in (not before tomorrow)
 * @returns {{occurrences: Array<{date, overdue: boolean, originalDate: string|null}>, missed: 0|1, lapsed: boolean}}
 */
export function scheduleOccurrences(candidate, { today, to, lateOffset = 0 })
```
- `step(d)`: with `anchorDay`, `addMonthsClamped(d, 1, anchorDay)`; otherwise `addDays(d, candidate.stepDays ?? max(1, diffDays(lastDate, nextExpected)))`.
- `late = diffDays(nextExpected, today)`, `slack = SLACK_DAYS[interval]`.
- `late <= 0`: cursor = `nextExpected`.
- `0 < late <= slack`: push `{date: addDays(today, lateOffset), overdue: true, originalDate: nextExpected}`; cursor = `step(nextExpected)`.
- `late > slack`: `missed = 1`; cursor = `step(nextExpected)`; if cursor < today return `{occurrences: [], missed: 1, lapsed: true}`.
- Then push `{date: cursor, overdue: false, originalDate: null}` while `cursor <= to`, at most 100 times.

Why the Upcoming bills card stays byte-for-byte the same: `recurring.js`, `UpcomingBills.jsx` and `reminders.js` are not edited; `tests/recurring.pin.test.js` is committed first, passes on the untouched tree, and pins the file's SHA-256. The forecast's bill list can differ from the card's on purpose: the card feeds every non-voided row of every wallet, the forecast feeds liquid-wallet spending after refund netting. The spec makes no claim that they agree.

### 5.3 `src/lib/debts.js` (append only; no new imports)

```js
/**
 * Dated money movements the debts table implies inside the next `horizonDays`.
 * @param {object[]} debts
 * @param {{now?: Date, horizonDays?: number, paidByDebt?: Record<string, number>}} [options]
 * @returns {{
 *   events: Array<{id, date, amount, direction: 'in'|'out', kind: 'debt'|'ajo'|'payout', label, source: 'debt',
 *     certainty: 'firm', overdue: boolean, originalDate: string|null, meta: {debtId}}>,
 *   notCounted: {receivables: Array<{debtId, label, amount, date: string|null}>, overdue: Array<{debtId, label, amount, date}>, undated: number}
 * }}
 */
export function debtEvents(debts, { now = new Date(), horizonDays = 45, paidByDebt = {} } = {})
```
Uses the module's own `daysUntil`, `nextDueDate`, `addMonths`, `dateOnly`, `outstanding`, `cycleStatus`, `isRotating`. For each debt that is not settled:
- Rotating (ajo, esusu). Payout: `payout_date` with `0 <= daysUntil <= horizonDays` and `cycleStatus(debt)?.expectedPot > 0` gives an `in` event, kind `payout`, amount `expectedPot`, label `` `${counterparty} payout` ``. Contribution: `contribution > 0` and `due_date`; `d = daysUntil(due_date, now)`; `-7 <= d < 0` gives an event today with `overdue: true, originalDate: due_date`; `d < -7` gives nothing; `0 <= d <= horizonDays` gives an event on `due_date`. Kind `ajo`, amount `contribution`, label `counterparty`. One event only (the cadence is not stored; a detected cluster supplies it, section 5.5).
- Loan owed to me: `left = outstanding(debt, paidByDebt[id])`; when `left > 0` add to `notCounted.receivables` (`date = due_date || null`). No event.
- Loan I owe: `left = outstanding(...)`; skip when `<= 0`. No `due_date`: `undated += 1`.
  - With `monthly_payment > 0`: `first = nextDueDate(debt, now)`. `prev` = one month before `first` on the original day of month; when `prev >= due_date` and it fell 1 to 7 days ago, push an event today with `overdue: true, originalDate: prev`, amount `min(monthly_payment, left)`, and subtract it from `left` (nextDueDate, lines 337 to 350, rolls a passed date forward, so without this a missed instalment would vanish the next morning). Then from `first`: while within the horizon and `left > 0`, push `min(monthly_payment, left)`, subtract, step one month with `addMonths` keeping the original day of month.
  - Without a monthly payment: `d = daysUntil(due_date, now)`; `-30 <= d < 0` gives an event today with `overdue: true`; `d < -30` goes to `notCounted.overdue`; `0 <= d <= horizonDays` gives an event on `due_date`; amount `left`.
  - Kind `debt`, label `counterparty`.
- `id` = `` `${kind}:${debt.id}:${originalDate || date}` ``. Events sorted by date.

Whether an event has already been paid is decided in `buildEvents`, not here, because nothing in the app ever advances `due_date` (only the form at Debts.jsx line 208 writes it).

### 5.4 `src/lib/planning.js` (append only; add `import { addDays } from './dayMath.js'`)

```js
/**
 * What is still to be saved on current-period savings goals, as dated outflows from the covered wallets.
 * @returns {Array<{id, date, amount, direction: 'out', kind: 'goal', label, source: 'goal', certainty: 'firm',
 *   overdue: false, originalDate: null, meta: {goalId, period}}>}
 */
export function goalCommitments(goals, transactions, today, { liquidWalletIds = null } = {})
```
- Considered: `metric === 'save_at_least'`, not `completed`, `plan_status` absent or `'active'`, `periodWindow(goal)` exists with `from <= today <= to`.
- Skip a goal whose `metric_wallet_id` is in `liquidWalletIds` (goalProgress counts credits on that wallet, lines 204 to 206; money arriving in a covered wallet is not an outflow from the covered total).
- Skip a goal whose `parent_id` is the id of another considered goal.
- `progress = goalProgress(goal, rows with from <= transaction_date <= to, { liquidWalletIds })`; `remaining = max(0, target - done)`; skip when 0.
- Daily: one event today. Weekly: one event on `window.to`. Monthly: `weeks = weeksRemaining(window.to, today)`, `per = pace(goal, progress, weeks).perPeriod`; dates are `min(endOfWeek(today), window.to)` then +7 days each, clamped to `window.to`; amounts are built cumulatively, `min(per, left)` with `left` reduced each time, and the loop stops when `left` reaches 0, so the parts always sum to `remaining`.
- `label = goal.title`; `id` = `` `goal:${goal.id}:${date}` ``.

### 5.5 `src/lib/forecast.js`

Imports: `./dayMath.js`, `./summary.js` (`TRANSFER_CATEGORIES`), `./refunds.js` (`excludeRefunded`), `./recurring.js` (`detectRecurring`), `./schedule.js`, `./debts.js` (`debtEvents`, `paidTotals`, `isRotating`, `outstanding`, `cycleStatus`), `./planning.js` (`goalCommitments`), `./health.js` (`walletAlertStatus`).

Constants (all exported):
```js
export const LIQUID_TYPES = ['bank', 'mobile', 'cash']
export const OWN_SAVING_CATEGORIES = ['Savings Transfer', 'Savings', 'Investment']
export const BASELINE_DAYS = 56
export const MIN_BASELINE_DAYS = 14
export const WINSOR_PERCENTILE = 0.95
export const BAND_Z = 1
export const BILL_LOOKBACK_DAYS = 100
export const INCOME_LOOKBACK_DAYS = 130
export const ARRIVAL_LOOKAHEAD_DAYS = 38
export const HORIZON_MIN_DAYS = 14
export const HORIZON_MAX_DAYS = 45
export const HORIZON_AFTER_ARRIVAL_DAYS = 7
export const FALLBACK_DAYS = 30
export const FALLBACK_MONTH_END_MIN_DAYS = 10
export const MAX_OPEN_DAYS = 3
export const PIN_REPLACES_WITHIN_DAYS = 10
export const BACKTEST_WINDOW_DAYS = 30
export const BACKTEST_WINDOWS = 3
export const LOOKBACK_DAYS = 225
export const SNAPSHOT_LOOKBACK_DAYS = 96
export const LAGOS_OFFSET_MINUTES = 60
export const EXPECTED_INCOME_KEY = 'expected_income'
export const FORECAST_GATE = {
  minWindows: 3,
  maxMedianLowErrorDays: 3,   // median |error at the lowest close|, in days of usual spending
  maxWorstLowErrorDays: 7,
  maxBiasDays: 2,             // |median signed error|, in days of usual spending
  minBandHit: 0.6,            // share of compared days whose actual sat inside the band
  maxUnreviewedShare: 0.25,   // unreviewed spending as a share of baseline-window spending
}
```

Rows, coverage, baseline:
```js
export function isUnreviewed(t)                // t.reviewed === false
export function percentile(values, p)          // nearest rank: sorted[max(0, ceil(p * n) - 1)]; 0 for an empty list

/**
 * @returns {{covered: Array<{id, name, type, balance, note: null|'cash'|'by_hand'|'quiet'|'never', daysSince: number|null}>,
 *   excluded: Array<{id, name, type, reason: 'savings'|'investment'|'inactive'}>,
 *   coveredIds: Set<string>, liquidIds: Set<string>, startBalance: number}}
 */
export function coverage(wallets, now = new Date())
```
`note`: `cash` for `type === 'cash'`; `by_hand` for a bank or mobile wallet with no `alert_sender` (walletAlertStatus answers `n/a` for it, health.js lines 326 to 328, but it only moves when the owner logs); otherwise `quiet` or `never` from `walletAlertStatus(wallet, now).status`; else null.

```js
/**
 * D3 and D4 in one pass.
 * @returns {{spend: object[], income: object[], cashSurplus: object[], ownMoves: Array<{id, date, signed}>,
 *   internalIds: Set<string>, refundsNetted: number}}
 */
export function prepareRows(transactions, { liquidIds, cashIds = new Set() })

/** @returns {{insufficient: boolean, days, from, to, typical, sd, cap, total}} */
export function spendBaseline({ spend, cashSurplus = [], to, firstDate, excludeIds = new Set() })
```
`spendBaseline`: `from = max(addDays(to, -(BASELINE_DAYS - 1)), firstDate)`; `days = diffDays(from, to) + 1`; per-day totals as D7; `days < MIN_BASELINE_DAYS` returns `insufficient: true` with zeros. `cap = percentile(totals, WINSOR_PERCENTILE)`; when `cap > 0` each day is `min(total, cap)`. `typical` = mean of capped, `sd` = population sd of capped, `total` = uncapped sum.

Pinned income:
```js
export function parseExpectedIncome(value)     // string|null -> {date, amount, repeat}|null; never throws
export function serializeExpectedIncome(pin)   // JSON string with v: 1
export function validateExpectedIncome({ date, amount, repeat }, today) // {ok, errors: {date?, amount?}}
export function pinnedOccurrences(pin, { today, to }) // {occurrences: string[], expired: boolean}
```
`parse`: real `date`, finite `amount > 0`, `repeat` falls back to `'none'` unless it is `'monthly'`; anything else gives null. `validate` messages: `'Pick a date'`, `'Pick today or a later date'` (repeat `none` only), `'Enter an amount above zero'`. `pinnedOccurrences`: `none` gives `[date]` when `today <= date <= to` and `expired: true` when `date < today`; `monthly` rolls forward with `addMonthsClamped(d, 1, dayOfPinDate)` until `>= today`, then lists to `to`.

Day-zero timing:
```js
/**
 * The last day whose spending is believed to be fully in the balances.
 * @param {{today: string, lastAuditDate: string|null}} input - local date of the newest ok 'claude-audit' run
 */
export function settledThrough({ today, lastAuditDate })
```
`lastAuditDate` null or `>= today`: `addDays(today, -1)`. Otherwise `max(addDays(lastAuditDate, -1), addDays(today, -MAX_OPEN_DAYS))` (as strings).

Events:
```js
/**
 * Merge every source into one sorted list, drop what the ledger shows already happened, remove double counting.
 * @returns {{events: Event[], settledRowIds: Set<string>,
 *   notCounted: {receivables, overdueDebts, undatedDebts: number, lapsedBills: Array<{label, lastDate}>,
 *     lapsedIncome: Array<{label, lastDate}>, lateIncome: Array<{label, originalDate, amount}>,
 *     pinArrived: {date, amount}|null, pinExpired: boolean}}}
 */
export function buildEvents({ today, to, mode, bills, incomes, pin, debts, paidByDebt, goals, transactions, prep, liquidIds })
```
`Event = {id, date, amount, direction: 'in'|'out', kind: 'bill'|'income'|'debt'|'ajo'|'payout'|'goal', label, source: 'detected'|'pinned'|'debt'|'goal', certainty: 'firm'|'detected', overdue, originalDate, bankDate: string|null, meta}`.

Settlement, one helper used by every source (exported for tests):
```js
/** The first unused ledger row that already settles an expected occurrence, or null. */
export function findSettlingRow(occurrence, rows, { today, lookBackDays, tolerance, match, used })
```
A row settles an occurrence when it is not in `used`, `match(row)` is true, `|row.amount - occurrence.amount| <= tolerance * occurrence.amount`, and `addDays(due, -lookBackDays) <= row.transaction_date <= today` where `due = occurrence.originalDate || occurrence.date`. Only near occurrences are checked: overdue ones and those dated `<= addDays(today, nearDays)`. A settled occurrence is dropped and its row id is added to `used` and to `settledRowIds`.

| Source | Rows searched | match | tolerance | lookBackDays and nearDays |
|---|---|---|---|---|
| Detected bill | `prep.spend` dated after the cluster's `lastDate` | same non-empty `payeeKey` as the cluster label | 0.05 | `SLACK_DAYS[interval]` |
| Detected income | `prep.income` dated after `lastDate` | same non-empty `payeeKey` | 0.25 | `SLACK_DAYS[interval]` |
| Pin | `prep.income` | any | 0.25 | 7 |
| Debt or ajo outflow | valid debits on history wallets | `debt_id` equals the debt, else `match_payee` is contained in recipient or description, else category is `Ajo / Esusu` (rotating) or `Loan Repayment` (loan) | 0.10 | 10 |
| Payout | `prep.income` | any | 0.10 | 7 |

Steps:
1. Bills: for each debit candidate `scheduleOccurrences(c, {today, to, lateOffset: 0})`; `lapsed` goes to `notCounted.lapsedBills`; each occurrence is an `out` event, kind `bill`, amount `c.amount`, label `c.label`, source `detected`, certainty `detected`, `meta: {key: c.key}`. Settle near ones (covers a bill paid from a different wallet this month).
2. Income: `scheduleOccurrences(c, {today, to, lateOffset: 1})`; `lapsed` goes to `lapsedIncome`; `in` events, kind `income`, certainty `detected`. Not overdue: `bankDate = addDays(date, c.lateDays)`. Overdue: `bankDate = null`, `meta.late = true`, and an entry in `notCounted.lateIncome`. Settle near ones.
3. Pin (live only): `pinnedOccurrences`; `in` events, source `pinned`, certainty `firm`, label `'Expected income'`, `bankDate = date`. `expired` sets `pinExpired`. A near pinned occurrence settled by an income row is dropped and recorded in `pinArrived`. Then drop a detected income event that lies within `PIN_REPLACES_WITHIN_DAYS` of a pinned event when the pin repeats monthly or the two amounts are within 25% of each other (a one-off client payment pinned for the 22nd must not delete the salary on the 28th).
4. Debts (live only): `debtEvents(debts, {now: new Date(`${today}T12:00:00`), horizonDays: diffDays(today, to), paidByDebt})`; payout `bankDate = date`. Settle near ones.
5. Debt and bill overlap (live only). A bill cluster is debt-linked when any member row (`billKey(row) === c.key`) has the `debt_id` of an open debt `D`. Then its events take kind `ajo` when `isRotating(D.kind)` else `debt`, label `D.counterparty`, `meta.debtId`; for a loan the amounts are consumed against `outstanding(D, paidByDebt[D.id])` (last one partial, then stop); for a rotating debt at most `cycleStatus(D)?.roundsLeft + 1` events when that is known; and every `debtEvents` outflow of `D` is dropped. Otherwise, for each remaining debt outflow `E`, drop one bill occurrence within 5% of `E.amount` and 5 days of `E.date`.
6. Goals (live only): `goalCommitments(goals, transactions, today, {liquidWalletIds: liquidIds})`.
7. Keep events with `today <= date <= to`; sort by date, then `in` before `out`, then label.

Projection and allowance:
```js
export function chooseHorizon({ today, arrivalDate }) // {days, end, mode: 'arrival'|'monthEnd'|'days30'}
export function projectBalance({ startBalance, today, horizonDays, events, typicalDaily, sd, dayZeroSpend = typicalDaily, openDays = 1, z = BAND_Z })
// -> Array<{i, date, pre, trough, value, low, high, inflow, outflow, events: Event[]}>   (D9; horizonDays + 1 entries)
export function lowPoint(days, { band = false } = {})   // D10
export function firstBelowZero(days)                    // first day whose trough < 0, or null
export function dailyAllowance({ startBalance, today, events, horizonEnd, typicalDaily })
// -> {perDay, days, until, untilKind: 'income'|'payout'|'end', untilEvent: Event|null, committed, short, shortBy, tight, lastsUntil: string|null}
```
- `chooseHorizon`: `arrivalDate` within 38 days gives `days = clamp(diffDays(today, arrivalDate) + 7, 14, 45)`. Else `m = diffDays(today, monthEnd(today))`; `m >= 10` gives `monthEnd`, else 30 days.
- The arrival used for the horizon is the main arrival: the `in` event with a `bankDate` and the largest amount among those dated within 38 days (earliest on ties). A small credit two days out therefore cannot shorten the horizon in front of the salary.
- `dailyAllowance` implements D11; `startBalance` passed to it is already `startBalance - gone`. `tight` = not short and `perDay < typicalDaily`. `shortBy` = `-avail` at the binding checkpoint when short. `lastsUntil`: only when no inflow has a `bankDate` in the horizon and `typicalDaily > 0`: `addDays(today, floor(max(0, avail(end)) / typicalDaily) - 1)`, null when that is before today or more than 365 days out.

History and snapshots:
```js
export function snapshotUsable(snapshot)                 // D13
export function closeOfDay(snapshot, rows, ids)          // D13; null when no id of `ids` is in by_wallet
/** Closing balances per day. strict: a day is null unless every id is present and the snapshot is usable. */
export function liquidHistory(snapshots, ids, { from, to, rows = [], strict = false } = {}) // Array<{date, value}>
export function historyWindowDays(horizonDays)           // clamp(round(horizonDays / 2), 7, 15)
```
`historyWindowDays` plus the 45-day horizon cap keeps the chart at 60 days or fewer, which is 4px per day at a 242px plot.

```js
/**
 * @param {{today: string, now?: Date, mode?: 'live'|'replay', wallets?: object[], transactions: object[],
 *   debts?: object[], linkedRows?: object[], goals?: object[], expectedIncome?: object|null, snapshots?: object[],
 *   settledThrough?: string, startBalance?: number, liquidIds?: Set<string>, cashIds?: Set<string>,
 *   horizonDays?: number, truncated?: boolean}} input
 */
export function buildForecast(input)
```
Never throws (body in try/catch; a caught error returns `{status: 'error', message}`). Steps:
1. Live: `cov = coverage(wallets, now)`; no covered wallet returns `{status: 'insufficient', reason: 'no_wallets', coverage: cov}`. `cashIds` = ids of liquid wallets of type `cash`. Replay: `startBalance`, `liquidIds`, `cashIds` come from the input; `coverage` is null.
2. `rows` = transactions dated `<= today`. `prep = prepareRows(rows, {liquidIds, cashIds})`.
3. `bills = detectRecurring(prep.spend dated >= today - 100, today).filter(c => c.type === 'debit')`. `memberIds` = ids of `prep.spend` rows whose `billKey` is a bill key.
4. `incomes = detectIncome(prep.income dated >= today - 130, today)`.
5. `built = buildEvents({... to: addDays(today, HORIZON_MAX_DAYS), paidByDebt: paidTotals(debts, linkedRows) ...})`.
6. `settled` = live: `input.settledThrough ?? addDays(today, -1)`; replay: `today`. `baseline = spendBaseline({spend: prep.spend, cashSurplus: prep.cashSurplus, to: settled, firstDate, excludeIds})` with `excludeIds = memberIds + built.settledRowIds +` the live-only debt exclusions of D7. No rows or `baseline.insufficient` returns `{status: 'insufficient', reason: 'history', daysOfHistory: baseline.days || 0, coverage, startBalance, history}`.
7. `gone`, `dayZeroSpend`, `openDays` per D9.
8. Main arrival; `horizon = input.horizonDays ? {days, end, mode: 'fixed'} : chooseHorizon(...)`; trim events to `<= horizon.end`.
9. `days = projectBalance(...)`; `low`, `lowBand`, `firstNegative`; `allowance = dailyAllowance({startBalance: startBalance - gone, ...})`.
10. `history` (live): `liquidHistory(snapshots, cov.coveredIds, {from: addDays(today, -historyWindowDays(horizon.days)), to: addDays(today, -1), rows})`.
11. `quality`: `unreviewed = {count, debitTotal, share}` over `prep.spend` and `prep.income` rows with `reviewed === false` dated from `baseline.from` to today (`share` = unreviewed spending inside the baseline window divided by `baseline.total`, 0 when that is 0); `refundsNetted`; `flags` from `unreviewed_heavy` (share > 0.25), `history_truncated`, `income_none`, `income_pinned`, `income_late`, `stale_wallet`, `by_hand_wallet`, `audit_behind` (`openDays > 1`).
12. Return `{status: 'ok', today, mode, horizon, coverage, startBalance, gone, dayZeroSpend, openDays, baseline, bills, incomes, events, arrival: mainArrival ? {date, amount, label, source, kind, lateDays, bankDate} : null, incomeSource: 'pinned'|'detected'|'none', days, low, lowBand, firstNegative, allowance, notCounted, quality, history}`.

Backtest and gate:
```js
/**
 * @returns {{windows: Array<{origin, end, valid, reason?: 'no_snapshot'|'no_wallets'|'history'|'gaps'|'truncated',
 *     startBalance, daysCompared, predictedLow, actualLow, lowError, lowErrorDays, endError, endErrorDays, bandHit, scaleDaily}>,
 *   valid: number, medianLowError, medianEndError, medianLowErrorDays, worstLowErrorDays, bias, biasDays, bandHit, snapshotDays}}
 */
export function backtestForecast({ today, wallets, transactions, snapshots, coveredFrom = null, windows = BACKTEST_WINDOWS, windowDays = BACKTEST_WINDOW_DAYS })
export function forecastGate(backtest, quality, gate = FORECAST_GATE) // {passed: boolean, reasons: string[]}
export function describeAccuracy(backtest) // {kind: 'none'|'partial'|'full', months, lowError, endError, bias, snapshotDays, neededDays}
```
Per window j (1 to `windows`):
- `S0 = addDays(today, -(1 + j * windowDays))`; origin `S` = the first of `S0, S0-1, S0-2` with a usable snapshot; none: `no_snapshot`. `end = addDays(S, windowDays)`.
- `ids` = liquid-type wallet ids that are keys of `by_wallet` at S; empty: `no_wallets`. `cashIds` = those of type `cash`.
- `coveredFrom` set (the read was cut short) and `addDays(S, -BASELINE_DAYS) < coveredFrom`: `truncated`.
- `known` = rows with `transaction_date <= S` and `created_at` before the origin snapshot's `created_at`. `fc = buildForecast({mode: 'replay', today: S, startBalance: closeOfDay(snapshot S, transactions, ids), liquidIds: ids, cashIds, transactions: known, horizonDays: windowDays})`; not ok: `history`.
- `moves = prepareRows(rows dated <= addDays(end, 1), {liquidIds: ids, cashIds}).ownMoves`; `actual(d)` = strict `liquidHistory` value at d minus the sum of `moves.signed` with `S < date <= d`; null when the strict value is null.
- Compared days = i in 1..windowDays with a non-null actual. Need `daysCompared >= 0.8 * windowDays` and one compared day in the last 3 days of the window, else `gaps`.
- `predictedLow`, `actualLow`: minimum of `fc.days[i].value` and of `actual` over the compared days (earliest on ties). `lowError = predictedLow.value - actualLow.value` (positive: the forecast ran high). `endError`: the same difference on the last compared day.
- `scaleDaily = max(fc.baseline.typical, 1)`; `lowErrorDays = |lowError| / scaleDaily`; `endErrorDays` likewise. `bandHit` = share of compared days with `low <= actual <= high`.
Aggregates over valid windows: medians of the absolute errors; `worstLowErrorDays` = max; `bias` = median signed `lowError`; `biasDays` = `|bias|` over the median `scaleDaily`; `bandHit` = mean. `snapshotDays` = usable snapshots. `describeAccuracy`: `none` when `valid === 0`, `partial` for 1 or 2, `full` for 3; `neededDays = BACKTEST_WINDOW_DAYS + 1`.

`forecastGate` reasons, in this order, plain sentences:
- `` `checked against ${valid} of ${minWindows} months` ``
- `` `the lowest close was off by ${n} days of usual spending (${max} or fewer needed)` `` (n to one decimal)
- `` `one month was off by ${n} days of usual spending` ``
- `` `it ran ${bias > 0 ? 'high' : 'low'} by ${n} days of usual spending` ``
- `` `the usual range held on ${pct}% of days (${min}% needed)` ``
- `` `${pct}% of recent spending is unreviewed` ``
`passed` when the list is empty. This is the threshold that later allows promotion to Daily HQ. Nothing in this build reads it; it is exported and tested only.

### 5.6 `src/lib/forecastCopy.js` (every word the panel shows)

Imports `./dayMath.js` only. A segment is a string or `{money: number, sign?: boolean}`; the panel renders money segments with `<Money kobo={false}>`.

```js
/**
 * @param {{forecast: object, accuracy: object, scrub: object|null}} input - forecast.status === 'ok'
 * @returns {{
 *   headline: {label: string, value: number, unit: 'a day', tone: 'default'|'warn'|'danger', lines: Seg[][]},
 *   second: {label: string, value: number, tone: 'default'|'warn'|'danger', lines: [Seg[], Seg[]]},
 *   legend: Array<{key: 'forecast'|'band'|'out'|'in', text: string}>,
 *   status: Seg[], details: Seg[][], showReview: boolean, pinAction: 'Pin income'|'Edit income'}}
 */
export function describeForecastPanel({ forecast, accuracy, scrub = null })
export function describeForecastState(forecast)   // one sentence for status 'insufficient' or 'error'
export function plainText(segments, formatMoney)  // joins segments into a string; used by tests and aria
```
Headline
- `label`: `untilKind` `income` or `payout`: `Per day until money next arrives`. `end` with horizon mode `monthEnd`: `` `Per day to the end of ${monthName(today)}` ``; `days30`: `Per day for the next 30 days`; `arrival`: `` `Per day to ${shortDay(horizon.end)}` ``.
- `value = allowance.perDay`; tone `danger` when short, `warn` when tight.
- Line 1. Short: `Payments due by ${shortDay(until)} come to ` money(committed) `, ` money(shortBy) ` more than is there.` Income or payout: `` `${days} day${s}, today included, to ${label}: about ` `` money(amount) `` `, expected ${formatDay(date)}.` `` then ` Pinned by you.` for a pin, and when `lateDays > 0`: `` ` It has come up to ${lateDays} day${s} late before, so this lasts to ${formatDay(until)}.` `` End with no income in the horizon: `No regular income found in the last four months. Pin the date you next expect money.` then, with `lastsUntil`, ` At your usual ` money(typical) `` ` a day this would last to ${formatDay(lastsUntil)}.` `` End with income before it: `Money arriving before then does not cover the payments after it.`
- When `notCounted.lateIncome` has an entry, line 1 is prefixed with `` `${label} was expected ${formatDay(originalDate)} and has not arrived, so this figure does not count on it. ` ``
- Line 2 (how far to trust it, beside the number it qualifies). `none`: `` `Not checked against the past yet: ${snapshotDays} of ${neededDays} days of balances.` `` Otherwise: `` `Checked on ${months} past month${s}: off by about ` `` money(lowError) ` at the lowest close.`

Second figure
- Resting: label `Lowest point`; `value = low.value`; tone `danger` when `low.value < 0`, `warn` when `lowBand.value < 0`. Line 1: `` `${formatDay(low.date)}${low.beforeInflow ? ', before money arrives' : ''}.` `` Line 2: danger `` `Short from ${formatDay(firstNegative.date)}.` ``; warn `A heavy week could take it below zero.`; otherwise empty.
- Scrub on history: label `` `Closing balance · ${formatDay(date)}` ``, value, two empty lines.
- Scrub on today: label `` `Now · ${formatDay(date)}` ``; value = the recorded balance (`startBalance`); line 1 `By tonight about ` money(close) `.`; line 2 the events line.
- Scrub on a forecast day: label `` `Forecast · ${formatDay(date)}` ``; value = that day's close; tone `danger` when negative. Line 1: when `inflow > 0` and `trough < value`, `Low ` money(trough) ` before money arrives.`; otherwise `Usually ` money(low) ` to ` money(high) `.` Line 2: the events line.
- Events line: empty with no events; else `` `${label} ` `` money(signed amount, `sign: true`) and, with more, `` ` and ${n} more` ``.

Legend: `Forecast`, `Usual range`, `Payment due`, `Money in`.

Status (always visible, one sentence or two): `` `Covers ${names}.` `` (commas and `and`), then when `unreviewed.count > 0`: `` ` ${count} unreviewed row${s} counted as recorded.` ``

Details (behind the disclosure), in order, each its own sentence group:
1. `none`: `` `It needs ${neededDays} days of daily balances to check itself and has ${snapshotDays}.` `` Otherwise `` `Checked against the last ${months} month${s}: off by about ` `` money(lowError) ` at the lowest closing balance and ` money(endError) ` at the end.` and, when `months >= 2` and `bias !== 0`, ` It has tended to run ` money(|bias|) `` ` ${bias > 0 ? 'high' : 'low'}.` ``
2. `Your own moves to and from savings are not predicted. Alerts that arrive days late blur the check.`
3. `Today counts as a full spending day, less what is already recorded.` plus, with `audit_behind`, ` Bank alerts have not been read today, so yesterday is estimated too.`
4. Per covered wallet with a note: `cash` `` `${name} only changes when you do the cash check.` ``; `by_hand` `` `${name} has no bank alerts, so it only changes when you log.` ``; `quiet` `` `${name} has been quiet for ${daysSince} days, so its balance may be old.` ``; `never` `` `${name} has never sent an alert.` ``
5. Excluded savings or investment wallets: `` `${names} ${isAre} left out: savings and investments are not spending money.` ``
6. Unreviewed: `` `${count} unreviewed row${s} from the last 8 weeks (` `` money(debitTotal) `` ` of spending) ${isAre} counted as recorded. Reviewing them can change this.` `` (`showReview` true).
7. Not counted: receivables `Not counted: ` money `` ` ${label} owes you${date ? `, due ${formatDay(date)}` : ''}.` ``; overdue debts `Not counted: ` money `` ` to ${label}, overdue since ${formatDay(date)}.` ``; `` `${n} debt${s} with no due date ${isAre} not counted.` ``; lapsed bills `` `${label} is more than a cycle late and is not counted.` ``; lapsed income `` `${label} has missed two cycles and is no longer expected. Pin a date if it is still coming.` ``; `pinArrived` `` `Your pinned income looks to have arrived on ${formatDay(date)}.` ``; `pinExpired` `Your pinned date has passed. Edit or remove the pin.`; `history_truncated` `The ledger is too long to read in full, so the check against the past may be incomplete.`

`describeForecastState`: `no_wallets` `No active bank, mobile or cash wallet to forecast.`; `history` `` `The forecast needs two weeks of transactions on these wallets. It has ${n} day${s}.` ``; `error` `The forecast could not be worked out.`

### 5.7 `src/lib/timeseries.js`

Geometry in real pixels: the component measures its width and uses a 1:1 viewBox, so circles are round, strokes exact, and pointer x equals model x. Imports `./dayMath.js` and `./formatters.js` (`formatNairaCompact`, `formatNairaWhole`).

```js
export const TS_FULL = { height: 196, padTop: 12, padRight: 56, padBottom: 0, padLeft: 4, rail: 18 }
export const TS_COMPACT = { height: 80, padTop: 8, padRight: 6, padBottom: 6, padLeft: 6, rail: 0 }
export const TS_MARGIN_MIN_WIDTH = 240
export const SCRUB_SLOP_PX = 4
export const SCRUB_HOLD_MS = 120

export function layoutFor(variant, width)      // the pads to use; full under 240px wide gets padRight 6 and margin: false
export function snap(v)                        // Math.floor(v) + 0.5, for 1px lines
export function valueDomain(values)            // {min, max}
export function niceTicks(min, max, target = 3) // ascending; steps of 1, 2 or 5 times a power of ten; includes 0 when the range crosses it
export function formatTick(value)              // formatNairaCompact
export function historyExtremes(history)       // {min: {date, value}, max: {date, value}} | null; earliest on ties
export function buildTimeSeries({ history = [], forecast = [], events = [], low = null, width, height, padTop, padRight, padBottom, padLeft, rail, margin = true })
export function nearestPointIndex(points, x)
export function scrubKeyIndex(index, key, length)
export function scrubReducer(state, event, ctx) // pure; returns the same object when nothing changes
export const SCRUB_IDLE = { index: null, mode: null, armed: null }
export function layoutAxisLabels(labels, { width, charWidth = 7.8, gap = 6 })
export function describeTimeSeries({ label, history, forecast, low, events })
```
- `valueDomain`: finite values only. Equal min and max: pad both sides by `max(1, |v| * 0.05)` so a flat series sits at the vertical middle. Otherwise pad 6% of the range each side. If `min > 0` and `min / max < 0.25`, set `min = 0`.
- `buildTimeSeries` returns `{width, height, plot: {x0, x1, y0, y1}, domain: {from, to, min, max}, historyPath, forecastPath, bandPath, bandUpperPath, bandLowerPath, points, anchor, todayX, zeroY, railY, eventTicks, lowMark, yTicks, extremes}`.
  - Plot box: `x0 = padLeft`, `x1 = width - padRight`, `y0 = padTop`, `y1 = height - padBottom - rail`.
  - X is proportional to the calendar: `x(date) = x0 + (dayNumber(date) - dayNumber(from)) / span * (x1 - x0)`; one date only: the centre.
  - Y domain covers history values and every forecast `start`, `pre`, `trough`, `value`, `low`, `high`, and `low.value`.
  - `anchor`: with a forecast, today's x and `forecast[0].start ?? forecast[0].pre ?? forecast[0].value` (the recorded balance); else the last history point. `todayX = snap(anchor.x)` with a forecast, else null.
  - `historyPath`: `M`/`L` through history points, then `L` to the anchor when a forecast exists.
  - `forecastPath`: `M anchor`. For each day: `L x,y(pre)` (for day 0 only when it differs from the anchor). If neither `trough` nor `value` differs from `pre`, nothing more. If only one vertical move is needed (out only or in only), `L x,y(trough)` then `L x,y(value)` as applicable. If the day has both money out and money in, the vertical is drawn once as its own subpath from the lowest to the highest of the three values and the pen moves to the close: `M x,y(lo) L x,y(hi) M x,y(value)`, so a dashed stroke never retraces itself out of phase. Missing `pre`/`trough` default to `value`.
  - `bandPath`: only when at least two forecast points have `high > low`. Upper edge left to right through `(x, pre + s)` and `(x, value + s)`; lower edge right to left through `(x, value - s)` and `(x, pre - s)`; closed with `Z`; `s = high - value`. `bandUpperPath` and `bandLowerPath` are the two edges as open paths, for a 1px stroke.
  - `points`: one per date, ascending: `{date, x, y, value, segment: 'history'|'today'|'forecast', low, high, pre, trough, close, inflow, outflow, events}`. Today appears once with `segment: 'today'`, `value` = the anchor value and `close` = `forecast[0].value`. Forecast points use `value` = close. Each point carries the events of its date, so the scrub handler never filters the events array.
  - `eventTicks`: events grouped by date and direction inside the domain: `{date, x: snap(x), direction, amount, count, labels}`.
  - `lowMark`: `{x, y, date, value, onToday}` or null. `zeroY`: `snap(y(0))` when 0 is inside the domain, else null. `railY = snap(plot.y1 + 9)`. `yTicks`: `niceTicks(domain.min, domain.max)` as `{value, y: snap(y), text: formatTick(value)}`, dropping any tick whose y is less than `plot.y0 + 18` (no room for its figure above the rule). `extremes`: history min and max, each `{date, value, x, y}`.
  - Path coordinates use one decimal. Empty input returns empty strings and arrays and never throws.
- `nearestPointIndex`: binary search on `x`; clamps; -1 for no points.
- `scrubKeyIndex`: `ArrowLeft`/`ArrowDown` -1, `ArrowRight`/`ArrowUp` +1, `PageDown` -7, `PageUp` +7, `Home` 0, `End` last; clamped; null for any other key.
- `scrubReducer(state, event, {length, homeIndex})`, state `{index, mode: null|'pointer'|'key', armed: null|{index, x}}`:
  - `{type: 'down', pointerType, index, x}`: touch arms (`armed: {index, x}`, nothing shown yet); mouse or pen shows at once (`index`, `mode: 'pointer'`).
  - `{type: 'move', pointerType, index, x}`: armed and `|x - armed.x| >= SCRUB_SLOP_PX` becomes active at `index`; armed and under the slop keeps arming with the new index; `mode: 'pointer'` updates `index`; idle with a mouse (hover) becomes active; otherwise unchanged.
  - `{type: 'hold'}`: armed becomes active at `armed.index`.
  - `{type: 'up', pointerType}`: touch or pen clears; mouse leaves the hover as it is. `{type: 'cancel'}` and `{type: 'leave'}` clear a pointer scrub or an armed state and leave a keyboard scrub alone.
  - `{type: 'focus', focusVisible}`: only when `focusVisible` and idle: `index = homeIndex`, `mode: 'key'`. Focus that follows a tap or click changes nothing (this is what stopped focus and pointer fighting).
  - `{type: 'blur'}`: clears a keyboard scrub. `{type: 'key', key}`: `Escape` clears a keyboard scrub; otherwise `scrubKeyIndex(state.index ?? homeIndex, key, length)`; null leaves the state unchanged.
- `layoutAxisLabels`: input `[{id, x, text, priority}]`; width `text.length * charWidth`; centred on `x` and clamped into `[0, width]`; processed by priority descending; a label that would come within `gap` of one already placed is hidden; output keeps input order with `{left, width, visible}`.
- `describeTimeSeries`: sentences joined by a space: `` `${label}.` ``; history of 2 or more points: `` `From ${shortDay(first)} to ${shortDay(last)} it went from ${a} to ${b}.` ``; forecast: `` `Forecast to ${formatDay(end)}: about ${endValue} at the end.` ``; low: `` `Lowest about ${v} on ${formatDay(d)}.` ``; the largest money-in event: `` `${amount} expected on ${formatDay(d)}.` ``; events: `` `${n} dated payments are marked.` `` Amounts through `formatNairaWhole`.

### 5.8 `src/lib/forecastData.js` (takes the client)

Imports: `hasColumn` from `./schema.js`; `excludeVoided`, `excludeDrafts`, `startOfMonth`, `startOfWeek` from `./queries.js`; `addDays` from `./dayMath.js`; constants and `parseExpectedIncome`, `serializeExpectedIncome` from `./forecast.js`. (The first draft named `./export.js` for all three helpers; reviewer 1 was right that only `fetchAll` lives there, and `fetchAll` has no page cap, so this module pages by itself.)

```js
export const FORECAST_PAGE_SIZE = 1000
export const FORECAST_MAX_PAGES = 8
export function forecastColumns()
/** @returns {Promise<{transactions, linkedRows, snapshots, debts, goals, expectedIncome, truncated: boolean, coveredFrom: string|null}>} */
export async function loadForecastInputs(client, { today })
export async function saveExpectedIncome(client, pin /* object or null */)
```
- `forecastColumns()`: `id, type, amount, category, wallet_id, transaction_date, created_at, recipient, description, confidence, reviewed`, plus `voided` when `hasColumn('transactions.voided')`, plus `debt_id` when `hasColumn('transactions.debt_id')`.
- Transactions (required; an error throws): `excludeVoided(client.from('transactions').select(forecastColumns()).gte('transaction_date', addDays(today, -LOOKBACK_DAYS))).order('transaction_date', {ascending: false}).order('id', {ascending: false}).range(from, to)`, page by page, stopping on a short page or after 8 pages. Newest first, so a cut-off read loses the oldest rows, not the most recent. The rows are de-duplicated by id and returned ascending. `truncated` is true when the eighth page was full; `coveredFrom` is then the earliest date read, else null.
- Soft reads (an error logs a warning and yields the empty value): snapshots `select('snapshot_date, total_balance, by_wallet, created_at').gte('snapshot_date', addDays(today, -SNAPSHOT_LOOKBACK_DAYS)).order('snapshot_date')` only when `hasColumn('wallet_snapshots.total_balance')`; debts `select('*').eq('settled', false)`; linked rows `select('id, debt_id, type, amount, voided').not('debt_id', 'is', null)` only when `hasColumn('transactions.debt_id')`; goals, only when `hasColumn('goals.metric')`, `excludeDrafts(client.from('goals').select('*').eq('metric', 'save_at_least').in('period', ['daily', 'weekly', 'monthly']).gte('target_date', the earlier of startOfMonth() and startOfWeek()))`; the pin `client.from('user_settings').select('key, value').eq('key', EXPECTED_INCOME_KEY).maybeSingle()` parsed with `parseExpectedIncome`.
- `saveExpectedIncome`: null deletes the row; otherwise the select-then-update-or-insert pattern of Settings.jsx lines 196 to 211 with `value: serializeExpectedIncome(pin)`. Throws on error.

## 6. Components

### 6.1 `src/components/ui/Readout.jsx` (shared file; two small edits)

Readout formats every figure-size naira value under 100,000 with kobo (line 32) and has no way to turn that off, so a floored estimate would read `₦16,128.00`. Add a `whole` prop:
- Signature: add `whole = false`.
- `exact = whole ? formatNairaWhole(n) : formatNairaSigned(n)`.
- Figure branch: `text = formatNairaSigned(n, { kobo: !whole && Math.abs(n) < 100000 })`.
- JSDoc line: `@param {boolean} [props.whole] - whole naira at figure size, for estimates`.
Nothing else in the file changes; the display branch is already whole naira. If the other track has restructured the file, apply the same three changes to its version.

### 6.2 `src/components/ui/TimeSeries.jsx`

```jsx
<TimeSeries
  label="Liquid balance, history and forecast"   // required accessible name
  history={[{ date, value }]}
  forecast={[{ date, value, pre, trough, low, high, start, inflow, outflow }]}   // optional; forecast[0] is today, start = balance now
  events={[{ date, amount, direction, label }]}   // optional
  low={{ date, value, tone }}                      // optional ring; tone 'default'|'warn'|'danger'
  axisLabels={[{ date, text, priority }]}          // optional extra labels under true points
  variant="full"                                   // or 'compact'
  onScrub={(point | null) => {}}                   // optional; absent means not interactive
  width={302}                                      // optional; skips measuring (tests, Kit)
/>
```
Exported as `memo(TimeSeries)`. It holds no scrub state, so the parent re-rendering on each scrub step does not re-render it as long as the parent passes stable references.

Structure
- `<figure className="relative">` with `<figcaption className="sr-only">` holding `describeTimeSeries(...)`.
- A wrapper div measured with `ResizeObserver` inside `useLayoutEffect` (width floored; state starts at the `width` prop or 0; until measured only a fixed-height box renders). Height from `layoutFor(variant, width)`.
- `<svg width height viewBox="0 0 w h" aria-hidden="true" focusable="false">`. Never `preserveAspectRatio`.
- Every piece of text is an HTML sibling positioned over the svg, so type classes, the 12px floor and zen mode apply.

What is drawn. Colours are `var(--color-*)` only; no alpha, gradient, blur, shadow or filter. The first draft drew rules, rail and band in `surface-2` alone, which is 1.11:1 on `card` in dark; reviewer 2 was right.
1. Ruled lines at each `yTick`: 1px, `--color-border`, `strokeDasharray="1 3"`, `shapeRendering="crispEdges"`, from `plot.x0` to `width - 4` (they run on under the margin figures, like a ruled ledger column). The zero rule is solid `--color-border-strong`.
2. Margin column (full variant with `margin`): one figure per tick, HTML, right-aligned 4px from the edge, its 18px line box sitting directly above its rule; `money font-sans font-medium text-body-sm text-muted tabular-nums`; text `tick.text`.
3. Band: `bandPath` filled `--color-surface-2`; `bandUpperPath` and `bandLowerPath` stroked 1px `--color-border`, no fill.
4. Today rule: 1px solid `--color-border` at `todayX` from `plot.y0` to the bottom of the rail, `crispEdges`.
5. History: `historyPath`, `--color-foreground`, width 1.75, round joins.
6. Forecast: `forecastPath`, `--color-muted`, width 1.5, `strokeDasharray="5 4"`, butt caps. Recorded money is ink; expected money is pencil.
7. Event rail: a 1px `--color-border` line at `railY`; per tick a 2px by 7px rect at its true x, `crispEdges`: money out hangs below the line in `--color-foreground`, money in stands above it in `--color-accent` (positive money is the one permitted colour).
8. Anchor dot at today: r 3.5, fill `--color-foreground`, 2px stroke `--color-card`. Not drawn when `lowMark.onToday` (the ring marks the spot).
9. Low ring: r 4.5, fill `--color-card`, stroke 1.75 in `--color-foreground`, `--color-warn` or `--color-danger` by `low.tone`. The words for the colour are in the panel's second figure.
10. Crosshair group, hidden by default: a 1px `--color-foreground` vertical line over plot and rail at a snapped x, and a dot r 4 fill `--color-foreground` with a 2px `--color-card` stroke.
11. Axis strip (HTML, 20px, under the svg, `type-data text-muted-dim`): labels at their true x through `layoutAxisLabels`. Defaults: first history date (`shortDay`, priority 1), `Today` (priority 5, only with a forecast), last date (priority 2), the low date (priority 3); plus `axisLabels`.
12. Compact variant: items 5 and 8 (the dot on the last point), hollow rings (r 3, fill `--color-card`, stroke `--color-muted`) at `extremes.min` and `extremes.max`, and the axis strip with the first and last dates. No rules, margin, rail, scrub, role or tab stop.

Scrub (only when `onScrub` is given)
- The wrapper is the control: `role="slider"`, `tabIndex={0}`, `aria-label={label}`, `aria-valuemin={0}`, `aria-valuemax={points.length - 1}`, `aria-valuenow` and `aria-valuetext` rendered from props only (the home point) so React never overwrites the imperative writes; `className` includes `touch-pan-y select-none`; attribute `data-timeseries-plot`.
- `aria-valuetext`: `` `${segmentWord}, ${formatDay(date)}, ${formatNairaWhole(value)}` `` plus `` `, ${n} dated payment${s}` `` when the day has events; segment words `Closing balance`, `Now`, `Forecast`.
- Handlers translate DOM events into `scrubReducer` events. The wrapper's left edge is read once on `pointerdown` (and `pointerenter` for a mouse) and cached; `pointermove` uses `clientX - left` and `nearestPointIndex`. A touch `pointerdown` starts a `SCRUB_HOLD_MS` timer that dispatches `hold`; `pointerup`, `pointercancel` and `lostpointercapture` clear it. `setPointerCapture?.(pointerId)` on down. `onFocus` passes `event.currentTarget.matches(':focus-visible')`. `onKeyDown` calls `preventDefault` when the reducer changed the state.
- When the reducer returns a new state whose `index` differs: write the crosshair straight to the DOM through refs (`transform` on the group, `cy` on the dot, `visibility`, the two aria attributes), then call `onScrub(point)` or `onScrub(null)`. No transition, no animation frame, no React state: once active, the crosshair is under the finger's day in the same event.
- Touch behaviour that follows from the reducer: a drag of 4px or a 120ms press starts the scrub; a vertical page scroll that starts on the chart fires `pointercancel` before either and nothing flashes; a bare tap does nothing.
- If props change while a scrub is active, the state resets to idle and `onScrub(null)` is called.

No reveal animation. The forecast is simply there when the data arrives.

### 6.3 `src/components/ui/NetWorthSparkline.jsx` (decision: swap, through a wrapper)

Keep the file, the default export and the `snapshots` prop, so Budget.jsx line 342 and the design-system table stay valid.
- Fewer than 2 snapshots: the same sentence as today.
- Otherwise `history = useMemo(() => snapshots.map(s => ({date: s.snapshot_date, value: Number(s.total_balance)})), [snapshots])`, `<TimeSeries variant="compact" label="Total net worth, last 90 days" history={history} />`, then `<div className="flex flex-wrap gap-x-3 type-data text-muted-dim mt-1">` with two whole spans, `Low <Money kobo={false} tone="muted"/> on {shortDay}` and `High <Money .../> on {shortDay}`, from `historyExtremes(history)`.

It is a clean swap: same data, place and empty state; it removes the stretched viewBox and the labels that paired the first date with the minimum and the last date with the maximum. The line goes from accent to foreground, which is what the colour rule asks of neutral information.

WeightTab is left alone: its points are sparse and evenly spaced today, a calendar-proportional axis would change the shape of the line, the unit is kilograms and it belongs to the Diet module. `src/lib/sparkline.js` and its tests stay for it.

### 6.4 `src/components/budget/ForecastPanel.jsx`

Props: `{ wallets }`.

State and data
- `today = toDateOnly(new Date())`.
- `const { rows: runs } = useSystemStatus()`; `lastAuditDate` = `toDateOnly(new Date(finished_at))` of the newest row with `job === 'claude-audit'` and `ok`, or null; `settled = settledThrough({today, lastAuditDate})`.
- `walletKey = wallets.map(w => `${w.id}:${w.balance}:${w.is_active}`).join('|')`.
- One effect keyed on `walletKey` and `reloadKey`: `loadForecastInputs(supabase, {today})` with a cancelled flag; `inputs`, `error`. The skeleton shows only while `inputs` is null; a later refetch keeps the previous result on screen, so the chart never unmounts under a finger.
- `result = useMemo(() => { forecast = buildForecast({today, wallets, settledThrough: settled, ...inputs}); backtest = backtestForecast({today, wallets, transactions, snapshots, coveredFrom}); accuracy = describeAccuracy(backtest) }, [inputs, walletKey, settled, today])` (wallets read through a ref). Budget calls `setWallets` with a new array on every realtime refresh (line 148), and a scrub re-renders this component on every step; neither may recompute the forecast.
- `chartProps = useMemo(...)` for `history`, `forecast`, `events`, `low` and `axisLabels`, keyed on `result`. `onScrub` is the stable `setScrub`.
- `copy = describeForecastPanel({forecast, accuracy, scrub})`; `open` (details) and `sheetOpen` state.

Layout inside `<Panel label="Balance ahead" meta="Preview">`, body wrapper `min-h-[620px]` (see the note on height):
1. `<Readout whole size="figure" label value unit="a day" tone sub />` from `copy.headline`; its lines wrap naturally.
2. A wrapper `h-[88px] overflow-hidden mt-3` holding `<Readout whole size="figure" .../>` from `copy.second`, with `sub` = two `<span className="block truncate">` lines (an empty line renders a non-breaking space). Fixed height, so the chart below never moves while scrubbing.
3. `<TimeSeries label="Liquid balance, history and forecast" {...chartProps} onScrub={setScrub} />`. `forecast` rows are `forecast.days` with `start: forecast.startBalance` on day 0; `low = {date, value, tone}`; `axisLabels` = the arrival date at priority 4.
4. Legend: `<ul className="flex flex-wrap gap-x-3 gap-y-1 type-data text-muted-dim mt-2">`, four items, each an `aria-hidden` swatch span and a word: a 16px dashed top border in `border-muted`; a 16px by 8px `bg-surface-2` block with `border-y border-border`; a 2px by 8px `bg-foreground` tick; a 2px by 8px `bg-accent` tick. Two rows at 360px.
5. `<p className="text-body-sm text-muted mt-3">` with `copy.status`.
6. A row of two ghost buttons, `size="sm"`: `How this is worked out` with `aria-expanded` and `aria-controls`, and `copy.pinAction`, which opens the sheet.
7. When open: a `div` with that id, `space-y-2 text-body-sm text-muted`, one `<p>` per `copy.details` entry, and when `copy.showReview` a `<Button size="sm" variant="ghost" to="/transactions?filter=Review">Review</Button>`.

Height. The default view (items 1 to 6) is about 620px at 360px wide. The skeleton is `<Skeleton className="h-[620px]" />` and the loaded body has the same minimum, so Wallets and This month do not jump when the forecast lands. The builder measures the loaded default view in the Kit at 360px and sets the one shared constant to the measured value.

States
- Loading (no inputs yet): the Panel with the skeleton.
- Load error: `The forecast could not load.` and a ghost `Retry` (bumps `reloadKey`). Budget is unaffected.
- `insufficient` or `error`: the sentence from `describeForecastState`; for `history` with 2 or more history points, a compact, non-interactive `<TimeSeries variant="compact" label="Liquid balance" history={forecast.history} />` under it. The pin button is still offered.
- Every amount goes through `Money` or `Readout`, so zen mode blurs it.

### 6.5 `src/components/budget/ExpectedIncomeSheet.jsx`

Props: `{ isOpen, onClose, pin, suggestion, today, onSaved }`. `<Sheet isOpen onClose title="Expected income">` with body `<div className="px-4 pb-4 space-y-3 overflow-y-auto">` (the sheet panel is `overflow-hidden flex flex-col`, so the body must scroll itself, as Debts.jsx and GoalForm.jsx do).
- `<p className="text-title">Expected income</p>` and one `text-body-sm text-muted` line: with a suggestion and no pin `Filled in from your last three payments. Change it if it is wrong.`; otherwise `Tell the forecast when money next arrives.`
- `<Input label="Date" type="date" />` (no `min`: a monthly pin may start in the past), `<Input label="Amount" inputMode="numeric" placeholder="0" />`, `<Segmented label="Repeats" full options={[{value: 'none', label: 'Once'}, {value: 'monthly', label: 'Monthly'}]} />`.
- Initial values: the pin; else the suggestion (`forecast.arrival` when detected: its date and amount, `monthly` when the candidate is monthly, else `none`); else empty with `monthly`.
- `Save` (primary, full, loading): strip commas and spaces from the amount, `validateExpectedIncome`; errors go to the fields; then `saveExpectedIncome(supabase, pin)`, `toast.success('Expected income saved')`, `onSaved(pin)`, `onClose()`. Failure: `toast.error('Could not save: ' + message)`.
- With an existing pin: `<Button variant="ghost" full>Remove pin</Button>` calls `saveExpectedIncome(supabase, null)`, `toast.info('Pin removed')`, `onSaved(null)`.
- No autofocus.
- `onSaved` in the panel sets `inputs.expectedIncome` locally; nothing is refetched. This is also what lets pin, edit and remove be exercised against the dev fixture, whose writes are no-ops.

### 6.6 `src/pages/Budget.jsx`

- Add `import ForecastPanel from '../components/budget/ForecastPanel'`.
- After the "Total net worth" `</Panel>` (line 351) and before the Wallets comment (line 353): `{isCurrent && <ForecastPanel wallets={wallets} />}`.
- Nothing else. The central `Promise.all`, every existing figure and the one `display` Readout are untouched.

## 7. Kit, fixture, shots, docs, CI

`src/dev/forecastFixture.js` (pure, deterministic, no clock, no `Math.random`)
```js
export function buildForecastFixture({ today, wallets, recentRows = [] }) // {transactions, snapshots}
```
Rows are in the shapes the live ledger has, so the tests do not pass on data that cannot exist in production:
- A seeded linear congruential generator. For each day from 95 to 10 days before `today`: 1 to 3 debits on the bank, mobile and cash wallets (`reviewed: true`, HIGH, spending categories, recipient `Shop N`).
- Salary: credits of 420,000, category `Cash Received`, HIGH, recipient `Halden Ltd`, description `` `${monthName} salary` ``, at 33, 64 and 94 days back.
- Rent: 52,000 to `Landlord`, category `Rent`, on the 5th of each month; the most recent one is `reviewed: false, confidence: 'LOW'` (a transfer to a person waiting in the queue).
- One unpaired ATM run: a 20,000 `Cash Withdrawal` debit on the bank wallet with no cash-wallet leg.
- One own-wallet pair a day apart: a 30,000 `Transfer Out` debit on the bank wallet and a 30,000 `Transfer In` credit on the mobile wallet the next day.
- Every row has `created_at` at noon UTC of its date. The random debit amounts are scaled by one factor (rounded to 50) so the liquid closing balance 96 days back is 60,000.
- Snapshots for 95 down to 1 days back: `by_wallet[w]` = current balance minus the signed sum of rows on `w` dated after that day (generated rows plus `recentRows`); non-liquid wallets constant; `total_balance` the sum; `created_at` 10:00 UTC the following day.

`src/dev/fixture.js`
- GTBank balance 182450.75 becomes 482450.75 (the salary three days back otherwise implies a negative balance last week).
- The existing salary row becomes category `Cash Received` with `recipient: 'Halden Ltd'` (both `Transfer In` and `Cash Received` are transfer categories, so no fixture total changes).
- Merge `buildForecastFixture({today, wallets, recentRows: transactions})`: push its transactions; add `wallet_snapshots: snapshots`.
- Add two well-formed debts: an ajo (`direction: 'i_owe', kind: 'ajo', contribution: 30000, cycle_size: 10, cycle_position: 4, due_date: +9 days, payout_date: +24 days, principal: 0, amount_paid: 0`) and a loan (`direction: 'i_owe', kind: 'loan', principal: 120000, amount_paid: 40000, monthly_payment: 20000, due_date: +12 days`). Both dates are more than 7 days out, so Daily HQ's fixture attention list does not change.
- Make the fake builder's `range(from, to)` real (store it, slice in `run`).

`src/dev/KitCharts.jsx` and `src/dev/Kit.jsx`
- `KitCharts` builds everything from `buildForecastFixture` and `buildForecast` at the fixed date `2026-12-18` and renders `<Panel label="Time series" meta="7 states" id="kit-charts">` with: (1) the full forecast with both readouts driven by `describeForecastPanel`, scrubbable; (2) shortfall (start balance cut until the low is below zero, danger ring); (3) a pinned income with a bill and the income on the same day, and income due today (retraced cliff, ring on the anchor); (4) the longest span, 45 days ahead and 15 back with no income (density); (5) the same chart at `width={220}` (margin column hidden); (6) compact history (the NetWorthSparkline wrapper); (7) no data. When `new URLSearchParams(location.search).get('section') === 'charts'` it scrolls itself into view on mount.
- `Kit.jsx`: `import KitCharts from './KitCharts'` and `<KitCharts />` between the "Type scale" panel and the "Glyphs" panel. Two lines.

`scripts/shots.mjs`
- New option `--scrub <0..1>`: after the two existing screenshots, find the first `[data-timeseries-plot][role="slider"]`, `scrollIntoViewIfNeeded`, move the mouse to that fraction of its width at mid height (a mouse hover scrubs at once), screenshot to `<name>-scrub.png`. None found: print a warning and continue. Add the option to the header comment.
- The report gains one check: any `section` (a Panel, which is `overflow-hidden`) whose `scrollWidth` exceeds its `clientWidth` by more than 1px is reported as `clipped panel`, because clipped content inside a panel does not show up as page overflow.
- Captures: `npm run shots -- /budget "/__kit?section=charts" --themes dark,light,oled --scrub 0.72`.

`docs/design-system.md`
- Primitives table: a `TimeSeries` row with the props above and the note "1:1 pixels, text in HTML, a text summary is built in"; `Readout` gains `whole`.
- New section "Charts" before "Status rail": recorded values are solid foreground; forecasts are dashed muted; a range is a `surface-2` fill with `border` edges; rules and rails are `border`, never `surface-2` (1.1:1 on a card); accent is only for money in; warn and danger only on the low marker and always with words beside it; no `preserveAspectRatio`; every label is HTML at 12px or more; 1px lines sit on half pixels; scrubbing writes the crosshair directly and nothing in a chart animates.

`.github/workflows/ci.yml`: add `dayMath schedule forecast forecastCopy timeseries forecastData` to the "Check shared modules load under Node" loop.

## 8. Edge cases

- Negative start balance: projection runs; `perDay` 0; `short` true.
- `typical` 0 or `sd` 0: flat slopes; no band.
- Income expected today: counted today (`bankDate` today, one day). Income late within slack: drawn from tomorrow, not counted on, and said so. Late beyond slack: that cycle is skipped. Two cycles missed: dropped and listed.
- A small credit before the salary: a checkpoint only; the salary date still binds.
- A bill overdue within slack is due today unless a matching payment is in the ledger; beyond slack it is skipped once; beyond a full period it is dropped and listed.
- A monthly instalment missed in the last 7 days is due today unless a payment is found; older than that it is not shown (as on the Debts page today).
- One-off loan overdue more than 30 days: not counted, listed. A debt with no due date: counted in "N debts with no due date".
- Ajo contribution date more than 7 days past: ignored.
- A one-off pin in the past: no event; the panel says the date has passed.
- A pinned income that has visibly arrived: not added again; the panel says when it arrived.
- Audit not yet run today (or failed): yesterday is estimated too, the band is wider, the details say so. `sync_runs` unavailable: the usual morning run is assumed.
- Snapshots with an empty `by_wallet`, or written on the wrong day: not used.
- A wallet created after a backtest origin is not in that window; one deactivated since is, because it was in `by_wallet` then.
- More than 8,000 rows in 225 days: the newest 8,000 are used, `history_truncated` is flagged, and backtest windows whose baseline is not covered report `truncated`.
- Width under 240px: the margin column hides; axis labels thin out by priority.
- Zen mode: every figure, including margin figures, is blurred through `.money`.
- Reduced motion: nothing to turn off; the chart does not animate.

## 9. Tests (each file is written before its implementation)

`tests/recurring.pin.test.js` (first commit; passes on the untouched tree)
- Fixture `PIN_ROWS`, `today = '2026-07-08'`; `row(date, amount, o)` defaults `{type: 'debit', recipient: 'Netflix', wallet_id: 'gt', category: 'Subscriptions'}`: Netflix 4400 on 2026-04-02, 4400 on 05-01, 4500 on 06-03, 4400 on 07-01; `{recipient: null, description: 'DSTV Compact', wallet_id: 'opay'}` 1500 on 06-15, 06-22, 06-29, 07-06; `{recipient: 'I-Fitness', category: 'Personal Care'}` 8000 on 06-05, 06-19, 07-03; `{type: 'credit', recipient: 'Halden Ltd', category: 'Miscellaneous'}` 420000 on 04-27, 05-27, 06-26; `{recipient: 'Landlord', category: 'Rent'}` 52000 on 03-05, 04-05, 05-05; `{recipient: 'Bolt', category: 'Transport'}` 2500 on 06-10, 3100 on 06-11, 1900 on 06-20; `{recipient: 'PiggyVest', category: 'Savings Transfer'}` 5000 on 06-01, 06-08, 06-15; Netflix 4400 on 06-02 with `voided: true`.
- "detectRecurring golden output" (verified by running the real function): `toEqual`, in this order, objects with keys `key, label, category, type, amount, interval, occurrences, lastDate, nextExpected, overdue, confidence`:
  1. `landlord::gt::debit`, Landlord, Rent, debit, 52000, monthly, 3, 2026-05-05, 2026-06-05, true, 0.98
  2. `dstv compact::opay::debit`, DSTV Compact, Subscriptions, debit, 1500, weekly, 4, 2026-07-06, 2026-07-13, false, 1
  3. `i-fitness::gt::debit`, I-Fitness, Personal Care, debit, 8000, biweekly, 3, 2026-07-03, 2026-07-17, false, 1
  4. `halden ltd::gt::credit`, Halden Ltd, Miscellaneous, credit, 420000, monthly, 3, 2026-06-26, 2026-07-26, false, 1
  5. `netflix::gt::debit`, Netflix, Subscriptions, debit, 4400, monthly, 4, 2026-07-01, 2026-07-30, false, 0.89
- "the Upcoming bills card would list exactly these": apply the card's filter (`type === 'debit'`, then `overdue || (daysUntil(nextExpected, new Date('2026-07-08T12:00:00')) ?? 999) <= 10`) and expect `[key, label, overdue, nextExpected, interval, amount]`: Landlord (true, 2026-06-05, monthly, 52000), DSTV Compact (false, 2026-07-13, weekly, 1500), I-Fitness (false, 2026-07-17, biweekly, 8000).
- "candidates carry exactly these keys".
- "src/lib/recurring.js is byte-for-byte unchanged": SHA-256 of the file equals `76859d0971af31e8056026bb13bee27f23ed3ff0370cca40ebccee454c5b04b9`.

`tests/dayMath.test.js`: round trip including 2028-02-29; invalid strings give NaN and `isYmd` false; `addDays('2026-12-31', 1) === '2027-01-01'`; `diffDays` sign; `monthEnd` in December and in February of leap and common years; `addMonthsClamped('2027-01-31', 1) === '2027-02-28'`; `addMonthsClamped('2026-11-27', 1, 31) === '2026-12-31'`; `ymdAtOffset('2026-12-18T23:30:00Z', 60) === '2026-12-19'` and null for junk; `formatDay('2026-12-26') === 'Sat 26 Dec'`; `eachDay` inclusive, empty when reversed, capped.

`tests/schedule.test.js`
- CADENCES equal the literal weekly 7/2, biweekly 14/3, monthly 30/5.
- billKey: for every candidate `detectRecurring` returns on PIN_ROWS, the non-voided rows whose `billKey` equals `candidate.key` number `candidate.occurrences`; a row with no payee gives null.
- payeeKey: the three examples.
- detectIncome: the six prototype cases in 5.2 with their exact outputs ("finds a monthly salary whose narration changes each month", "pay that straddles a month end is not anchored to mid-month" for 31 Jan, 1 Mar, 31 Mar, 1 May, "six occurrences split three and three", "a pay day that moved two days early keeps its anchor", "tolerates one missed cycle", "pay on the 1st that once landed on the 30th"); "rejects two missed cycles"; "rejects amounts more than 25% apart"; "sums two credits of the same day into one occurrence"; "ignores credits under 5,000"; "weekly and biweekly"; "does not look at category: Cash Received and Transfer In rows are detected"; "largest income first"; "junk and empty input give []".
- scheduleOccurrences: "lists every occurrence to the horizon"; "an outflow late within slack is due today and flagged"; "an inflow late within slack is counted from tomorrow"; "late beyond slack skips one cycle"; "late beyond a period is lapsed" (the Landlord candidate at 2026-07-08); "monthly with an anchor day steps by calendar month" (31 Jan, 28 Feb, 31 Mar); "without an anchor it steps by stepDays".

`tests/debts.test.js` additions (debtEvents, `now = new Date('2026-12-18T12:00:00')`): monthly loan gives instalments until the outstanding is used up, last one partial; a monthly instalment that fell 3 days ago is due today and flagged, one that fell 10 days ago is not shown; a paid-off loan (via `paidByDebt`) gives nothing; one-off loan in the window; overdue 10 days is due today and flagged; overdue 45 days goes to `notCounted.overdue`; no due date counts as undated; money owed to me goes to receivables with no event; ajo payout is an inflow of contribution times cycle size; a past payout is ignored; ajo contribution on its due date, today when up to 7 days late, absent when older; settled debts ignored; events sorted.

`tests/planning.test.js` additions (goalCommitments): weekly save goal with 5,000 of 20,000 done gives one 15,000 event on Sunday; a met goal gives nothing; a child whose parent is in the set is skipped; a goal scoped to a liquid wallet by `metric_wallet_id` gives nothing, one scoped to a savings wallet does; a monthly goal splits across the remaining weeks, no part is negative and the parts sum to the remaining amount (include a case where `ceil` makes `per * weeks` exceed it); `spend_under` and manual goals give nothing; a draft and a completed goal give nothing; a goal from last month gives nothing.

`tests/forecast.test.js`
- percentile: nearest rank on 20 and 56 values; empty gives 0.
- coverage: covered and excluded lists; `startBalance` equals Budget's reduce over active liquid wallets; cash is `cash`; a bank with no `alert_sender` is `by_hand`; a bank silent for 9 days is `quiet`; an inactive bank is excluded but its id is in `liquidIds`.
- prepareRows, live shapes: a `Cash Received` HIGH credit on a bank wallet is income; an unpaired `Transfer In` credit is income; a `Transfer Out` debit paired with a `Transfer In` credit on another liquid wallet a day later is internal; a `Transfer In` credit paired with a debit that 055 rewrote to `Uncategorized` is internal; two `Uncategorized` rows of equal amount do not pair; a `Savings Transfer` debit whose credit leg is on a savings wallet is an own move of negative sign; an unpaired `Savings Transfer` debit is an own move; an unpaired `Cash Withdrawal` debit is spend; a `Cash Withdrawal` debit with its `Cash Received` leg on the cash wallet is internal; an unpaired `Cash Received` credit on the cash wallet is cashSurplus; a `Cash Received` LOW refund credit and its charge are both dropped and `refundsNetted` is the amount; an unreviewed LOW transfer to a person is spend; rows on a savings wallet are in no list; rows with no wallet count as liquid; input rows are not mutated.
- spendBaseline, the worked example: twenty days from 2026-11-28 with daily totals `0, 8000, 10000, 12000, 6000, 0, 10000, 90000, 6000, 8000, 0, 12000, 6000, 8000, 10000, 0, 6000, 8000, 10000, 12000` give `days 20, cap 12000, typical 7200, sd` close to `4118.25`, `total 222000`. Also: 13 days is insufficient; excluded ids are left out; a cash surplus lowers its day and never below zero; the window never starts before `firstDate`; all-zero days give typical 0.
- pinned income: parse round trip; malformed JSON, zero amount, bad date give null; an unknown repeat (including `weekly`) becomes `none`; validate messages; `pinnedOccurrences` for none (in window, expired) and monthly from a past date.
- settledThrough: audit today gives yesterday; null gives yesterday; audit yesterday gives the day before yesterday; an audit a week ago is capped at three days back.
- findSettlingRow and buildEvents: (a) rent paid last week by an unreviewed LOW transfer is in the cluster, so no overdue rent event appears; (b) a pinned income that arrived two days early is not added again and `pinArrived` is set; (c) an ajo contribution due 3 days ago with a matching `Ajo / Esusu` debit 2 days ago gives no event, and without that debit gives one due today; a loan instalment due in 5 days with a linked payment yesterday is dropped; (d) a bill paid from a different wallet this month is dropped and its row id is in `settledRowIds`; each row settles at most one occurrence; a monthly pin replaces detected income within 10 days; a one-off pin of a different amount does not replace the salary 6 days later; a debt-linked cluster is relabelled, capped by the outstanding amount, and suppresses the debt's own event; an unlinked bill within 5% and 5 days of a debt event is dropped once; replay mode has no debt, goal or pin events; late income has `bankDate` null and is listed in `lateIncome`; detected income has `bankDate = date + lateDays`; events sorted with inflows first on a day.
- chooseHorizon: arrival in 9 days gives 16; in 3 days gives 14; in 36 days gives 43; in 40 days is ignored; 18 Dec with no arrival gives 13 days to 31 Dec, mode `monthEnd`; 25 Dec gives 30 days.
- projectBalance, the worked example (live defaults): start 212,860 on 2026-12-18, typical 9,000, sd 4,000, 16 days, events DSTV 15,700 out on 12-20, Landlord 52,000 out on 12-24, Halden 420,000 in on 12-27, goal 20,000 out on 12-28. Expected `value`: 12-18 203,860; 12-19 194,860; 12-20 170,160 (`pre` 185,860); 12-24 82,160; 12-26 64,160; 12-27 475,160 with `pre` and `trough` 55,160; 12-28 446,160; 2027-01-03 392,160; 17 entries. Band on 12-18: 199,860 to 207,860. Band on 12-22 (i = 4): 143,215.73 to 161,104.27. With `dayZeroSpend: 0, openDays: 0` day 0 has `value === startBalance` and `low === high`.
- "a live forecast equals a replay from the day before": start 100,000, typical 9,000, sd 4,000; live from 2026-12-18 gives 91,000 on 12-18 with low 87,000 and 46,000 on 12-23; replay from 12-17 gives the same values and bands on the same dates.
- lowPoint on the example: `{date: '2026-12-27', value: 55160, beforeInflow: true}`; band low 42,510.89 on the same day; earliest day wins a tie; with no inflow it is the last day.
- dailyAllowance on the example (every `bankDate` equal to its date, horizon end 2027-01-03): `perDay 14516`, `days 10`, `until '2026-12-27'`, `committed 67700`, not short, not tight. Consistency: projecting the same events with `typicalDaily = dayZeroSpend = 14516` puts the trough on 12-27 at 0. With Halden's `bankDate` on 12-29: `perDay 10430`, `days 12`, `until '2026-12-29'`, `committed 87700`. With a 6,000 inflow on 12-20 added: `until` stays 12-27 and `perDay` is 15,116. With Halden late (`bankDate` null): the binding checkpoint is the horizon end and Halden's amount is not in `avail`. Also: committed above the balance gives `perDay 0`, `short`, `shortBy`; `perDay` below typical gives `tight`; with no inflow `untilKind` is `end` and `lastsUntil` is start divided by typical days from today.
- firstBelowZero: null when never negative; the first date otherwise.
- snapshotUsable, closeOfDay, liquidHistory, historyWindowDays: a snapshot created at 10:00 UTC the next day is usable, one created two days later or with an empty `by_wallet` is not, a missing `created_at` is usable; `closeOfDay` subtracts a credit dated the next day and created before the snapshot, and leaves alone one created after it; `liquidHistory` non-strict sums the ids present and strict gives null when an id is missing; `historyWindowDays(16) === 8`, `(45) === 15`, `(10) === 7`.
- buildForecast: `ok` on a generated two-month ledger with a monthly `Cash Received` salary; `no_wallets`; `history` with `daysOfHistory`; `incomeSource` is `pinned`, `detected`, `none` in three variants; unreviewed rows are counted in bills and baseline and reported in `quality.unreviewed`; a share above 0.25 sets `unreviewed_heavy`; debt-linked rows are out of the live baseline and in the replay baseline; rows dated today reduce `dayZeroSpend` and never push it below zero; `settledThrough` two days back sets `openDays 2` and `audit_behind`; junk input returns `status: 'error'` or `insufficient` and never throws; `startBalance` ignores savings wallets.

`tests/forecast.backtest.test.js` (build a ledger and derive snapshots from it by accumulation, `created_at` 10:00 UTC the next day, so the truth is known)
- "a perfectly regular ledger backtests to near zero error": constant daily spend, a monthly bill and salary; three valid windows; `medianLowErrorDays < 0.5`; `bandHit` 1.
- "window origins are 31, 61 and 91 days back and do not overlap".
- "an origin without a usable snapshot shifts back up to two days, then the window is invalid".
- "a credit that lands early on the day after the origin is not counted twice": a salary dated S+1 with `created_at` 05:00 UTC, present in the snapshot dated S, produces the same errors as the same ledger with the salary a week later.
- "rows that reached the ledger after the origin are not used to build that window's forecast": a row dated before S with `created_at` after the origin snapshot changes only the actuals.
- "a transfer to savings inside a window is not scored as an error".
- "a salary filed as Cash Received is predicted, not subtracted from the actuals" (errors stay near zero; under the first draft's classification this window would have hidden it).
- "a wallet created after the origin is left out of that window".
- "a window with more than 20% of days missing is invalid (gaps)".
- "a cut-off read invalidates the windows it cannot cover (truncated)".
- "an unforeseen large debit shows up as a positive low error and a positive bias".
- forecastGate: passes on the regular ledger; each of the six reasons appears alone when its condition is broken, with the exact wording; reasons keep their order.
- describeAccuracy: `none` with `snapshotDays` and `neededDays 31`, `partial` with 1 or 2 months, `full` with 3.

`tests/forecastCopy.test.js` (exact strings through `plainText` with `formatNairaWhole`): headline label for each of the four cases; the income line `10 days, today included, to Halden Ltd: about ₦420,000, expected Sun 27 Dec.`; singular `1 day`; the pinned suffix; the late-before suffix with `lateDays 2`; the late-income prefix; the short line; the no-income line with and without `lastsUntil`; accuracy line 2 for `none`, one month and three months; resting second figure in default, warn and danger; scrub on history, on today (`Now`, value equal to the recorded balance, `By tonight about ₦203,860.`), on a plain forecast day (`Usually ₦143,216 to ₦161,104.`) and on an inflow day (`Low ₦55,160 before money arrives.`); the events line with one event and with three; status with and without unreviewed rows; every details sentence, each produced alone by a forecast that triggers only it; `showReview`; `pinAction`; the three state sentences.

`tests/timeseries.test.js`
- valueDomain: flat series padded and centred; a near-zero minimum pulls the domain to 0; negatives kept.
- niceTicks: steps are 1, 2 or 5 times a power of ten; includes 0 when the range crosses it; two to four ticks; for ranges from thousands to tens of millions, positive and negative, every `formatTick` label is 6 characters or fewer.
- buildTimeSeries: empty input gives empty paths and no points; x is proportional to days; the lowest value maps to the bottom of the plot and the highest to the top; a flat series sits at the vertical middle; the history path ends at the anchor; the anchor is the `start` value, not the close; the forecast path has a vertical segment on an event day and none on a plain day; a day with money out and money in draws its vertical once (one `M ... L ...` subpath spanning lowest to highest, no vertex visited twice); the band is closed and absent when `low === high` everywhere; `points` are unique by date, today appears once with `segment: 'today'`, `value` equal to `start` and `close` equal to the day's value; each point carries its own events; event ticks merge same-day, same-direction events; `lowMark.onToday` is true when the low is today; `zeroY` is null when 0 is outside the domain; every rule y, `railY`, `todayX` and tick x ends in .5; ticks within 18px of the top are dropped; at width 302 with 45 forecast days and 15 history days the plot gives at least 4px per day; `layoutFor('full', 220)` has `margin: false` and `padRight 6`; `extremes` and `historyExtremes` pick the true minimum and maximum dates.
- nearestPointIndex: exact hit, midpoint, left and right of the range, no points gives -1.
- scrubKeyIndex: each key; clamping; unknown key gives null.
- scrubReducer: mouse down shows at once; mouse hover shows without a button; mouse up keeps the hover and leave clears it; touch down shows nothing; touch move under 4px shows nothing; touch move of 4px or more shows; `hold` shows; `cancel` before either leaves the state idle (the returned object is the same reference); touch up clears; focus that is not focus-visible changes nothing; focus-visible shows the home index; arrow keys move and clamp; `Escape` and blur clear a keyboard scrub; a pointer leave does not clear a keyboard scrub; the full tap sequence (down, up, focus not visible) ends idle.
- layoutAxisLabels: labels are clamped inside the width; the lower priority of two overlapping labels is hidden; non-overlapping labels all show.
- describeTimeSeries: the exact string for a three-point history with a forecast, a low and an income event.

`tests/readout.whole.test.js` (`renderToStaticMarkup`): `<Readout value={16128} whole />` contains `₦16,128` and no `.00`, and its `title` is whole too; without `whole` the same value renders `₦16,128.00`; the figure still has the `money` class; a value of 250,000 is unchanged by `whole`.

`tests/timeseries.render.test.js` (`renderToStaticMarkup`, `width={302}`)
- svg `width="302"`, `viewBox="0 0 302 196"`, no `preserveAspectRatio` attribute.
- exactly one path with `stroke-dasharray="5 4"`.
- with `onScrub`: `role="slider"`, `tabindex="0"`, `aria-valuemin`, `aria-valuemax` equal to points minus one, `aria-valuetext` starting `Now, `. Without `onScrub`, and always in compact: no role, no tabindex.
- the figcaption text equals `describeTimeSeries(...)`.
- every `stroke=` and `fill=` value is `none` or `var(--color-...)`; the markup has no `#` hex colour and no `rgb`.
- margin figures number the y ticks at width 302 and zero at width 220; each has the `money` class.
- without a `width` prop the server render is a fixed-height box with no svg.
- "chart colours clear 3:1": read the dark and light token values from `src/index.css` and assert, with `contrastRatio`, `border` on `card` and on `surface-2`, `border-strong`, `muted`, `foreground` and `accent` on `card`, `muted` on `surface-2`, and `warn` and `danger` on `card` are each at least 3.

`tests/forecastData.test.js` (a small fake client that records calls and serves pages): reads pages of 1000 newest first and stops on a short page; returns rows ascending; with 8,001 rows keeps the newest 8,000, sets `truncated` and `coveredFrom`; orders by date then id, both descending; selects `created_at`; omits `voided`, `debt_id` and the linked-rows read when `setSchemaCapabilities` marks them missing; skips snapshots when `wallet_snapshots.total_balance` is missing and otherwise selects `created_at`; a failed debts, goals, snapshots or settings read yields the empty value and does not throw; a failed transactions read throws; the pin is parsed; `saveExpectedIncome` updates an existing row, inserts when there is none, deletes on null.

`tests/forecastFixture.test.js`: deterministic for a fixed date; every liquid closing balance is above zero; the last snapshot plus today's rows equals the wallet balances; the salary is detected from its `Cash Received` shape as a monthly arrival; the unreviewed LOW rent row is inside the Landlord cluster; the ATM withdrawal is in `spend` and the own-wallet pair is internal; `buildForecast` is `ok` with a low point on or before the arrival date; `backtestForecast` has 3 valid windows.

`tests/forecast.style.test.js`: created in task 17 with `checkFiles` clean for `src/lib/forecast.js`, `src/lib/forecastCopy.js`, `src/lib/timeseries.js`, `src/lib/dayMath.js`, `src/lib/schedule.js`, `src/dev/KitCharts.jsx`, `src/dev/forecastFixture.js` (`src/components/ui` is already covered by `tests/style.test.js`). In task 21 it gains `src/lib/forecastData.js`, `src/components/budget` (the directory does not exist before then, and check-style reports a missing path as a problem) and the source check that `Budget.jsx` has exactly one `size="display"`.

Existing suites that must stay green untouched: `tests/recurring.test.js`, `tests/reminders.test.js`, `tests/sparkline.test.js`, `tests/summary.test.js`, `tests/refunds.test.js`, `tests/style.test.js`, `tests/contrast.test.js`, and the existing cases of `tests/debts.test.js` and `tests/planning.test.js`.

## 10. Ordered tasks

Each task: write the tests, see them fail, implement, see them pass. Three commit groups on one branch: lib (2 to 12), chart (13 to 18), page (19 to 22).

1. Baseline. `npm test && npm run lint && npm run build && node scripts/check-style.mjs`. Expect 1351 passing.
2. Pin. Add `tests/recurring.pin.test.js`. Verify: `npx vitest run tests/recurring.pin.test.js` passes with no source change. Commit.
3. `src/lib/dayMath.js`, `tests/dayMath.test.js`. Verify: `npx vitest run tests/dayMath.test.js`.
4. `src/lib/schedule.js`, `tests/schedule.test.js`. Verify: `npx vitest run tests/schedule.test.js tests/recurring.pin.test.js tests/recurring.test.js tests/reminders.test.js`.
5. `debtEvents` in `src/lib/debts.js`. Verify: `npx vitest run tests/debts.test.js`.
6. `goalCommitments` in `src/lib/planning.js`. Verify: `npx vitest run tests/planning.test.js` and `node --input-type=module -e "await import('./src/lib/planning.js')"`.
7. `src/lib/forecast.js` part 1: constants, `isUnreviewed`, `percentile`, `coverage`, `prepareRows`, `spendBaseline`. Verify: `npx vitest run tests/forecast.test.js -t "percentile|coverage|prepareRows|spendBaseline"`.
8. Part 2: pinned income functions, `settledThrough`, `findSettlingRow`, `buildEvents`. Verify: `npx vitest run tests/forecast.test.js -t "pinned|settledThrough|findSettlingRow|buildEvents"`.
9. Part 3: `chooseHorizon`, `projectBalance`, `lowPoint`, `firstBelowZero`, `dailyAllowance`. Verify: `npx vitest run tests/forecast.test.js -t "chooseHorizon|projectBalance|replay|lowPoint|dailyAllowance|firstBelowZero"`.
10. Part 4: `snapshotUsable`, `closeOfDay`, `liquidHistory`, `historyWindowDays`, `buildForecast`. Verify: `npx vitest run tests/forecast.test.js`.
11. Part 5: `backtestForecast`, `forecastGate`, `describeAccuracy`. Verify: `npx vitest run tests/forecast.backtest.test.js` and `node --input-type=module -e "await import('./src/lib/forecast.js')"`.
12. `src/lib/forecastCopy.js`, `tests/forecastCopy.test.js`. Verify: `npx vitest run tests/forecastCopy.test.js`.
13. `src/lib/timeseries.js`, `tests/timeseries.test.js`. Verify: `npx vitest run tests/timeseries.test.js`.
14. `Readout` `whole` prop, `tests/readout.whole.test.js`. Verify: `npx vitest run tests/readout.whole.test.js tests/style.test.js`.
15. `src/components/ui/TimeSeries.jsx`, `tests/timeseries.render.test.js`. Verify: `npx vitest run tests/timeseries.render.test.js tests/style.test.js`, `npm run lint`.
16. `src/dev/forecastFixture.js`, `tests/forecastFixture.test.js`. Verify: `npx vitest run tests/forecastFixture.test.js`.
17. `src/dev/KitCharts.jsx`, the two lines in `src/dev/Kit.jsx`, `tests/forecast.style.test.js` (chart files). Verify: `npx vitest run tests/forecast.style.test.js`, `npm run lint`, then `npm run dev` and open `/__kit?section=charts` in dark, light and OLED: hover-scrub with a mouse, drag-scrub with touch emulation, start a vertical scroll on the chart (nothing flashes), tab to the chart and use the arrow keys.
18. `src/components/ui/NetWorthSparkline.jsx` wrapper. Verify: the compact state in the Kit shows low and high with their own dates; `npm run lint`.
19. `src/lib/forecastData.js`, `tests/forecastData.test.js`. Verify: `npx vitest run tests/forecastData.test.js` and `node --input-type=module -e "await import('./src/lib/forecastData.js')"`.
20. `src/dev/fixture.js` changes. Verify: `/?fixture`, `/budget?fixture`, `/debts?fixture`, `/transactions?fixture` render with no page error; Daily HQ's attention list is unchanged.
21. `ExpectedIncomeSheet.jsx`, `ForecastPanel.jsx`, the two lines in `Budget.jsx`; extend `tests/forecast.style.test.js`. Verify: `npx vitest run tests/forecast.style.test.js`; `/budget?fixture` shows the panel with the salary detected; pin, edit and remove change the headline without a reload; `/budget?fixture=stale` shows the "yesterday is estimated too" sentence in the details; `/budget?fixture&month=2026-10` hides the panel; measure the default view at 360px and set the height constant; `npm run lint`.
22. `scripts/shots.mjs`, `docs/design-system.md`, `.github/workflows/ci.yml`. Verify: `node --check scripts/shots.mjs`; when Playwright is installed, `npm run shots -- /budget "/__kit?section=charts" --themes dark,light,oled --scrub 0.72` exits 0 (no overflow, no text under 12px, no clipped panel).
23. Full gate: `npm test`, `npm run lint` (0 errors), `npm run build`, `node scripts/check-style.mjs`, `grep -rl jare_fixture dist` finds nothing, and the six new lib modules load under Node with the loop from ci.yml.

After merge, on the owner's phone (cannot be done by the build): scrub against vertical scrolling, the panel at 360px in all three themes, and a TalkBack pass on the slider (whether its increment and decrement gestures reach the arrow-key handler).

## 11. What the reviewers got right, and where the design was kept

Fixed as asked (each verified in the code first): income classified by money movement instead of category; today counted as a spending day, with live equal to replay; the backtest's ledger cut and snapshot de-smear by `created_at`; expected payments checked against the ledger; the allowance as a minimum over checkpoints; the month-boundary anchor; newest-first paging; the duplicate declarations in `recurring.js` and the wrong import sources; whole-naira figures; fixed height under the finger; focus against pointer; the "Now" figure; the legend wrap; chart contrast; the style test ordering; copy and scrub logic in tested pure modules; the fixture verification step; reserved height and no skeleton on refetch.

Kept or changed from what a reviewer asked:
- Detected income is counted from `date + lateDays` (its own observed lateness, capped at the cadence slack), not from `date + full slack`. A salary that has never been late should not cost five days of allowance.
- The two-directional snapshot correction (also adding rows that arrived late) is not built: balances follow the alert's stated balance, so a per-row correction would be a guess. The forward correction, which is the one that double-counted a salary, is built.
- A missed monthly instalment shows as due today for 7 days, not until paid: without a link to the payment it would otherwise read overdue for ever for someone who pays in cash.
- The 95th-percentile cap stays; the bias it can cause is now measured, shown in words and part of the gate.
- No test "documenting" that the forecast and the Upcoming bills card differ; the spec simply no longer claims they agree.

## 12. Shared files with the other track

- `src/components/ui/Readout.jsx`: the `whole` prop only (section 6.1).
- `src/dev/Kit.jsx`: one import and one element between the "Type scale" and "Glyphs" panels.
- `scripts/shots.mjs`: the `--scrub` option, its header line, and the clipped-panel check in the report.
- `docs/design-system.md`: one Primitives row, `whole` on the Readout row, a "Charts" section before "Status rail".
- `.github/workflows/ci.yml`: six names added to the module-load loop.
- `src/dev/fixture.js`: probably this track only.
- `src/index.css` is no longer touched by this track.
- `src/components/ui/Sheet.jsx` is used through its current props (`isOpen`, `onClose`, `title`, children) and not edited.
