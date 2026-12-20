import { describe, it, expect } from 'vitest'
import { describeForecastPanel, describeForecastState, plainText } from '../src/lib/forecastCopy.js'
import { projectBalance, lowPoint, firstBelowZero, dailyAllowance, buildForecast, describeAccuracy } from '../src/lib/forecast.js'
import { addDays } from '../src/lib/dayMath.js'
import { formatNairaWhole } from '../src/lib/formatters.js'

/** Every string is checked as the owner would read it: money through the whole-naira formatter. */
const text = (segments) => plainText(segments, formatNairaWhole)
const texts = (lines) => lines.map(text)

const TODAY = '2026-12-18' // a Friday
const DSTV = { id: 'bill:dstv', date: '2026-12-20', amount: 15700, direction: 'out', kind: 'bill', label: 'DSTV', source: 'detected', bankDate: null, meta: { key: 'dstv' } }
const LANDLORD = { id: 'bill:landlord', date: '2026-12-24', amount: 52000, direction: 'out', kind: 'bill', label: 'Landlord', source: 'detected', bankDate: null, meta: { key: 'landlord' } }
const HALDEN = {
  id: 'income:halden',
  date: '2026-12-27',
  amount: 420000,
  direction: 'in',
  kind: 'income',
  label: 'Halden Ltd',
  source: 'detected',
  bankDate: '2026-12-27',
  meta: { key: 'halden ltd::gt', interval: 'monthly', lateDays: 0 },
}
const GOAL = { id: 'goal:g1', date: '2026-12-28', amount: 20000, direction: 'out', kind: 'goal', label: 'Emergency fund', source: 'goal', bankDate: null, meta: { goalId: 'g1' } }

const GT = { id: 'gt', name: 'GTBank', type: 'bank', balance: 190000, note: null, daysSince: 0 }
const OPAY = { id: 'opay', name: 'OPay', type: 'mobile', balance: 22860, note: null, daysSince: 1 }
const NOT_COUNTED = { receivables: [], overdueDebts: [], undatedDebts: 0, lapsedBills: [], lapsedIncome: [], lateIncome: [], pinArrived: null, pinExpired: false }

/**
 * The spec's worked example in the shape buildForecast returns: Friday 18 Dec,
 * 212,860 in hand, 9,000 on a usual day, salary on the 27th.
 */
function forecastOf({ events = [DSTV, LANDLORD, HALDEN, GOAL], startBalance = 212860, typical = 9000, sd = 4000, horizon = { days: 16, end: '2027-01-03', mode: 'arrival' }, ...over } = {}) {
  const days = projectBalance({ startBalance, today: TODAY, horizonDays: horizon.days, events, typicalDaily: typical, sd })
  return {
    status: 'ok',
    today: TODAY,
    mode: 'live',
    horizon,
    coverage: { covered: [GT, OPAY], excluded: [], coveredIds: new Set(['gt', 'opay']), liquidIds: new Set(['gt', 'opay']), startBalance },
    startBalance,
    gone: 0,
    dayZeroSpend: typical,
    openDays: 1,
    baseline: { insufficient: false, days: 56, from: '2026-10-23', to: '2026-12-17', typical, sd, cap: 20000, total: typical * 56 },
    bills: [],
    incomes: [],
    events,
    arrival: null,
    incomeSource: 'detected',
    days,
    low: lowPoint(days),
    lowBand: lowPoint(days, { band: true }),
    firstNegative: firstBelowZero(days),
    allowance: dailyAllowance({ startBalance, today: TODAY, events, horizonEnd: horizon.end, typicalDaily: typical }),
    notCounted: NOT_COUNTED,
    quality: { unreviewed: { count: 0, debitTotal: 0, share: 0 }, refundsNetted: 0, flags: [] },
    history: [],
    ...over,
  }
}

const NONE = { kind: 'none', months: 0, lowError: null, endError: null, bias: null, snapshotDays: 12, neededDays: 31 }
const ONE = { kind: 'partial', months: 1, lowError: 8200, endError: 11500, bias: 8200, snapshotDays: 45, neededDays: 31 }
const FULL = { kind: 'full', months: 3, lowError: 8200, endError: 11500, bias: 6000, snapshotDays: 96, neededDays: 31 }

const panel = (over = {}, { accuracy = FULL, scrub = null } = {}) => describeForecastPanel({ forecast: forecastOf(over), accuracy, scrub })

/** A point as the chart hands it to onScrub. */
const pointOn = (forecast, date) => {
  const day = forecast.days.find((d) => d.date === date)
  const today = date === forecast.today
  return { ...day, segment: today ? 'today' : 'forecast', value: today ? forecast.startBalance : day.value, close: day.value }
}

describe('plainText', () => {
  it('joins strings and money into one string', () => {
    expect(text(['About ', { money: 420000 }, ' on Sunday.'])).toBe('About ₦420,000 on Sunday.')
    expect(text([])).toBe('')
    expect(text(['Plain.'])).toBe('Plain.')
  })

  it('rounds to whole naira and signs only when asked', () => {
    expect(text([{ money: 143215.73 }])).toBe('₦143,216')
    expect(text([{ money: 420000, sign: true }])).toBe('+₦420,000')
    expect(text([{ money: -15700, sign: true }])).toBe('−₦15,700')
    expect(text([{ money: -15700 }])).toBe('−₦15,700')
    expect(text([{ money: 0, sign: true }])).toBe('₦0')
  })

  it('has a plain fallback when no formatter is given, and survives junk', () => {
    expect(plainText(['Low ', { money: 55160.4 }, '.'])).toBe('Low 55160.')
    expect(plainText([{ money: 500, sign: true }])).toBe('+500')
    expect(plainText(null)).toBe('')
    expect(plainText(['a', null, undefined, 'b'], formatNairaWhole)).toBe('ab')
  })
})

describe('describeForecastPanel: headline', () => {
  it('counts the days to the money that arrives next', () => {
    const { headline } = panel()
    expect(headline.label).toBe('Per day until money next arrives')
    expect(headline.value).toBe(14516)
    expect(headline.unit).toBe('a day')
    expect(headline.tone).toBe('default')
    expect(headline.lines).toHaveLength(2)
    expect(text(headline.lines[0])).toBe('10 days, today included, to Halden Ltd: about ₦420,000, expected Sun 27 Dec.')
  })

  it('money is a segment, not text, so the panel can blur it', () => {
    expect(panel().headline.lines[0]).toEqual(['10 days, today included, to Halden Ltd: about ', { money: 420000 }, ', expected Sun 27 Dec.'])
  })

  it('a payout from an ajo is money arriving too', () => {
    const payout = { id: 'payout:ajo1:2026-12-27', date: '2026-12-27', amount: 300000, direction: 'in', kind: 'payout', label: 'Mama Tolu payout', source: 'debt', bankDate: '2026-12-27', meta: { debtId: 'ajo1' } }
    const { headline } = panel({ events: [DSTV, payout] })
    expect(headline.label).toBe('Per day until money next arrives')
    expect(text(headline.lines[0])).toBe('10 days, today included, to Mama Tolu payout: about ₦300,000, expected Sun 27 Dec.')
  })

  it('says 1 day when the money is due today', () => {
    // With 5,000 in hand, today is the day that binds; with more, the rest of the horizon would.
    const today = { ...HALDEN, date: TODAY, bankDate: TODAY }
    const { headline } = panel({ events: [today], startBalance: 5000 })
    expect(headline.value).toBe(5000)
    expect(text(headline.lines[0])).toBe('1 day, today included, to Halden Ltd: about ₦420,000, expected Fri 18 Dec.')
  })

  it('says when the date is the owner\'s own pin', () => {
    const pin = { id: 'pin:2026-12-27', date: '2026-12-27', amount: 400000, direction: 'in', kind: 'income', label: 'Expected income', source: 'pinned', bankDate: '2026-12-27', meta: { repeat: 'monthly' } }
    const { headline } = panel({ events: [DSTV, pin] })
    expect(text(headline.lines[0])).toBe('10 days, today included, to Expected income: about ₦400,000, expected Sun 27 Dec. Pinned by you.')
  })

  it('says how late the income has been before, and that the figure lasts until then', () => {
    const late2 = { ...HALDEN, bankDate: '2026-12-29', meta: { ...HALDEN.meta, lateDays: 2 } }
    const { headline } = panel({ events: [DSTV, LANDLORD, late2, GOAL] })
    expect(headline.value).toBe(10430)
    expect(text(headline.lines[0])).toBe(
      '12 days, today included, to Halden Ltd: about ₦420,000, expected Sun 27 Dec. It has come up to 2 days late before, so this lasts to Tue 29 Dec.',
    )
    const late1 = { ...HALDEN, bankDate: '2026-12-28', meta: { ...HALDEN.meta, lateDays: 1 } }
    expect(text(panel({ events: [late1] }).headline.lines[0])).toBe(
      '11 days, today included, to Halden Ltd: about ₦420,000, expected Sun 27 Dec. It has come up to 1 day late before, so this lasts to Mon 28 Dec.',
    )
  })

  it('an income that is late is named first, and not counted on', () => {
    const overdue = { ...HALDEN, id: 'income:halden:late', date: '2026-12-19', overdue: true, originalDate: '2026-12-14', bankDate: null, meta: { ...HALDEN.meta, late: true } }
    const next = { ...HALDEN, date: '2027-01-14', bankDate: '2027-01-14' }
    const { headline } = panel({
      events: [overdue, LANDLORD, next],
      horizon: { days: 34, end: '2027-01-21', mode: 'arrival' },
      notCounted: { ...NOT_COUNTED, lateIncome: [{ label: 'Halden Ltd', originalDate: '2026-12-14', amount: 420000 }] },
    })
    expect(text(headline.lines[0])).toBe(
      'Halden Ltd was expected Mon 14 Dec and has not arrived, so this figure does not count on it. 28 days, today included, to Halden Ltd: about ₦420,000, expected Thu 14 Jan.',
    )
    expect(headline.value).toBe(Math.floor((212860 - 52000) / 28))
  })

  it('when the payments due come to more than is there, it says by how much', () => {
    const { headline } = panel({ startBalance: 40000 })
    expect(headline.value).toBe(0)
    expect(headline.tone).toBe('danger')
    expect(headline.label).toBe('Per day until money next arrives')
    expect(text(headline.lines[0])).toBe('Payments due by 27 Dec come to ₦67,700, ₦27,700 more than is there.')
  })

  it('a figure under the usual day is a warning, not a fault', () => {
    const { headline } = panel({ startBalance: 130000 })
    expect(headline.value).toBe(6230)
    expect(headline.tone).toBe('warn')
    expect(text(headline.lines[0])).toBe('10 days, today included, to Halden Ltd: about ₦420,000, expected Sun 27 Dec.')
  })

  it('with no income in sight the label names the end of the month', () => {
    const { headline } = panel({ events: [DSTV, LANDLORD], horizon: { days: 13, end: '2026-12-31', mode: 'monthEnd' }, incomeSource: 'none' })
    expect(headline.label).toBe('Per day to the end of December')
    expect(headline.value).toBe(Math.floor((212860 - 67700) / 14))
    expect(text(headline.lines[0])).toBe(
      'No regular income found in the last four months. Pin the date you next expect money. At your usual ₦9,000 a day this would last to Sat 2 Jan.',
    )
  })

  it('or the next 30 days when the month is nearly over', () => {
    const { headline } = panel({ events: [], horizon: { days: 30, end: '2027-01-17', mode: 'days30' }, incomeSource: 'none' })
    expect(headline.label).toBe('Per day for the next 30 days')
    expect(text(headline.lines[0])).toBe(
      'No regular income found in the last four months. Pin the date you next expect money. At your usual ₦9,000 a day this would last to Sat 9 Jan.',
    )
  })

  it('without a usual day there is no "would last to"', () => {
    const { headline } = panel({ events: [], typical: 0, sd: 0, horizon: { days: 13, end: '2026-12-31', mode: 'monthEnd' }, incomeSource: 'none' })
    expect(text(headline.lines[0])).toBe('No regular income found in the last four months. Pin the date you next expect money.')
  })

  it('when the end of the horizon binds although money arrives before it', () => {
    // A small credit on the 20th, then school fees on the 2nd that it does not cover.
    const small = { ...HALDEN, id: 'income:gig', label: 'Gig', date: '2026-12-20', bankDate: '2026-12-20', amount: 10000 }
    const fees = { ...LANDLORD, id: 'bill:fees', label: 'School fees', date: '2027-01-02', amount: 150000 }
    const { headline } = panel({ events: [small, fees] })
    expect(headline.label).toBe('Per day to 3 Jan')
    expect(headline.value).toBe(Math.floor((212860 + 10000 - 150000) / 17))
    expect(text(headline.lines[0])).toBe('Money arriving before then does not cover the payments after it.')

    const fixed = panel({ events: [small, fees], horizon: { days: 16, end: '2027-01-03', mode: 'fixed' } })
    expect(fixed.headline.label).toBe('Per day to 3 Jan')
  })

  it('short at the end of the horizon names that date', () => {
    const fees = { ...LANDLORD, id: 'bill:fees', label: 'School fees', date: '2026-12-30', amount: 250000 }
    const { headline } = panel({ events: [fees], horizon: { days: 13, end: '2026-12-31', mode: 'monthEnd' }, incomeSource: 'none' })
    expect(headline.tone).toBe('danger')
    expect(text(headline.lines[0])).toBe('Payments due by 31 Dec come to ₦250,000, ₦37,140 more than is there.')
  })

  it('line 2 says how far to trust it', () => {
    expect(text(panel({}, { accuracy: NONE }).headline.lines[1])).toBe('Not checked against the past yet: 12 of 31 days of balances.')
    expect(text(panel({}, { accuracy: ONE }).headline.lines[1])).toBe('Checked on 1 past month: off by about ₦8,200 at the lowest close.')
    expect(text(panel({}, { accuracy: FULL }).headline.lines[1])).toBe('Checked on 3 past months: off by about ₦8,200 at the lowest close.')
    expect(text(describeForecastPanel({ forecast: forecastOf() }).headline.lines[1])).toBe('Not checked against the past yet: 0 of 31 days of balances.')
  })
})

describe('describeForecastPanel: second figure', () => {
  it('resting, it is the lowest point and its date', () => {
    const { second } = panel()
    expect(second.label).toBe('Lowest point')
    expect(second.value).toBe(55160)
    expect(second.tone).toBe('default')
    expect(texts(second.lines)).toEqual(['Sun 27 Dec, before money arrives.', ''])
  })

  it('a low on a day with no money arriving is just the date', () => {
    const { second } = panel({ events: [DSTV, LANDLORD], horizon: { days: 13, end: '2026-12-31', mode: 'monthEnd' } })
    expect(second.value).toBe(212860 - 14 * 9000 - 67700)
    expect(texts(second.lines)).toEqual(['Thu 31 Dec.', ''])
  })

  it('warns when only a heavy week takes it below zero', () => {
    const { second } = panel({ startBalance: 165000 })
    expect(second.value).toBe(7300)
    expect(second.tone).toBe('warn')
    expect(texts(second.lines)).toEqual(['Sun 27 Dec, before money arrives.', 'A heavy week could take it below zero.'])
  })

  it('is a fault when the low point itself is below zero, and says from when', () => {
    const { second } = panel({ startBalance: 130000 })
    expect(second.value).toBe(-27700)
    expect(second.tone).toBe('danger')
    expect(texts(second.lines)).toEqual(['Sun 27 Dec, before money arrives.', 'Short from Thu 24 Dec.'])
  })

  it('scrub on history shows that day\'s closing balance', () => {
    const { second } = panel({}, { scrub: { date: '2026-12-10', segment: 'history', value: 183000, events: [] } })
    expect(second).toEqual({ label: 'Closing balance · Thu 10 Dec', value: 183000, tone: 'default', lines: [[], []] })
  })

  it('scrub on today shows the recorded balance and where tonight is expected to end', () => {
    const forecast = forecastOf()
    const { second } = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, TODAY) })
    expect(second.label).toBe('Now · Fri 18 Dec')
    expect(second.value).toBe(212860)
    expect(second.tone).toBe('default')
    expect(texts(second.lines)).toEqual(['By tonight about ₦203,860.', ''])
  })

  it('scrub on today lists a payment due today', () => {
    const today = { ...DSTV, date: TODAY }
    const forecast = forecastOf({ events: [today, HALDEN] })
    const { second } = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, TODAY) })
    expect(second.value).toBe(212860)
    expect(texts(second.lines)).toEqual(['By tonight about ₦188,160.', 'DSTV −₦15,700'])
  })

  it('scrub on a plain forecast day shows its close and the usual range', () => {
    const forecast = forecastOf()
    const { second } = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, '2026-12-22') })
    expect(second.label).toBe('Forecast · Tue 22 Dec')
    expect(second.value).toBe(152160)
    expect(second.tone).toBe('default')
    expect(texts(second.lines)).toEqual(['Usually ₦143,216 to ₦161,104.', ''])
  })

  it('scrub on a day money arrives shows how low it gets first', () => {
    const forecast = forecastOf()
    const { second } = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, '2026-12-27') })
    expect(second.label).toBe('Forecast · Sun 27 Dec')
    expect(second.value).toBe(475160)
    expect(texts(second.lines)).toEqual(['Low ₦55,160 before money arrives.', 'Halden Ltd +₦420,000'])
    expect(second.lines[1]).toEqual(['Halden Ltd ', { money: 420000, sign: true }])
  })

  it('the events line names the first and counts the rest', () => {
    const sameDay = [HALDEN, { ...LANDLORD, date: '2026-12-27' }, { ...GOAL, date: '2026-12-27' }]
    const forecast = forecastOf({ events: sameDay })
    const { second } = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, '2026-12-27') })
    expect(text(second.lines[1])).toBe('Halden Ltd +₦420,000 and 2 more')

    const one = forecastOf()
    expect(text(describeForecastPanel({ forecast: one, accuracy: FULL, scrub: pointOn(one, '2026-12-20') }).second.lines[1])).toBe('DSTV −₦15,700')
    expect(text(describeForecastPanel({ forecast: one, accuracy: FULL, scrub: pointOn(one, '2026-12-20') }).second.lines[0])).toBe('Usually ₦163,232 to ₦177,088.')
  })

  it('a forecast day below zero is a fault', () => {
    const forecast = forecastOf({ startBalance: 130000 })
    const { second } = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, '2026-12-25') })
    expect(second.value).toBe(-9700)
    expect(second.tone).toBe('danger')
  })

  it('scrubbing changes the second figure only', () => {
    const forecast = forecastOf()
    const resting = describeForecastPanel({ forecast, accuracy: FULL })
    const scrubbed = describeForecastPanel({ forecast, accuracy: FULL, scrub: pointOn(forecast, '2026-12-22') })
    expect({ ...scrubbed, second: null }).toEqual({ ...resting, second: null })
  })
})

describe('describeForecastPanel: legend, status, actions', () => {
  it('the legend names the four marks', () => {
    expect(panel().legend).toEqual([
      { key: 'forecast', text: 'Forecast' },
      { key: 'band', text: 'Usual range' },
      { key: 'out', text: 'Payment due' },
      { key: 'in', text: 'Money in' },
    ])
  })

  it('status says which wallets are covered', () => {
    const cover = (covered) => ({ covered, excluded: [] })
    expect(text(panel().status)).toBe('Covers GTBank and OPay.')
    expect(text(panel({ coverage: cover([GT]) }).status)).toBe('Covers GTBank.')
    expect(text(panel({ coverage: cover([GT, OPAY, { ...GT, id: 'cash', name: 'Cash' }]) }).status)).toBe('Covers GTBank, OPay and Cash.')
  })

  it('and how many unreviewed rows it counted', () => {
    const quality = (count) => ({ unreviewed: { count, debitTotal: 94000, share: 0.1 }, refundsNetted: 0, flags: [] })
    expect(text(panel({ quality: quality(3) }).status)).toBe('Covers GTBank and OPay. 3 unreviewed rows counted as recorded.')
    expect(text(panel({ quality: quality(1) }).status)).toBe('Covers GTBank and OPay. 1 unreviewed row counted as recorded.')
    expect(panel({ quality: quality(3) }).showReview).toBe(true)
    expect(panel().showReview).toBe(false)
  })

  it('offers to pin, or to edit the pin when there is one', () => {
    expect(panel().pinAction).toBe('Pin income')
    expect(panel({ quality: { unreviewed: { count: 0, debitTotal: 0, share: 0 }, refundsNetted: 0, flags: ['income_pinned'] } }).pinAction).toBe('Edit income')
  })
})

describe('describeForecastPanel: details', () => {
  const OWN_MOVES = 'Your own moves to and from savings are not predicted. Alerts that arrive days late blur the check.'
  const TODAY_COUNTS = 'Today counts as a full spending day, less what is already recorded.'
  const CHECKED = 'Checked against the last 3 months: off by about ₦8,200 at the lowest closing balance and ₦11,500 at the end. It has tended to run ₦6,000 high.'
  const details = (over, options) => texts(panel(over, options).details)
  /** The one sentence group a forecast adds to the three that are always there. */
  const added = (over) => {
    const all = details(over)
    expect(all.slice(0, 3)).toEqual([CHECKED, OWN_MOVES, TODAY_COUNTS])
    expect(all).toHaveLength(4)
    return all[3]
  }
  const flagged = (...flags) => ({ unreviewed: { count: 0, debitTotal: 0, share: 0 }, refundsNetted: 0, flags })

  it('with nothing to add: the check, what is not predicted, how today is counted', () => {
    expect(details()).toEqual([CHECKED, OWN_MOVES, TODAY_COUNTS])
  })

  it('1. how the check against the past went', () => {
    expect(details({}, { accuracy: NONE })[0]).toBe('It needs 31 days of daily balances to check itself and has 12.')
    expect(details({}, { accuracy: ONE })[0]).toBe('Checked against the last 1 month: off by about ₦8,200 at the lowest closing balance and ₦11,500 at the end.')
    expect(details({}, { accuracy: { ...FULL, months: 2, kind: 'partial', bias: -6000 } })[0]).toBe(
      'Checked against the last 2 months: off by about ₦8,200 at the lowest closing balance and ₦11,500 at the end. It has tended to run ₦6,000 low.',
    )
    expect(details({}, { accuracy: { ...FULL, bias: 0 } })[0]).toBe(
      'Checked against the last 3 months: off by about ₦8,200 at the lowest closing balance and ₦11,500 at the end.',
    )
  })

  it('3. when the bank alerts have not been read today', () => {
    expect(details({ quality: flagged('audit_behind') })).toEqual([
      CHECKED,
      OWN_MOVES,
      'Today counts as a full spending day, less what is already recorded. Bank alerts have not been read today, so yesterday is estimated too.',
    ])
  })

  it('4. a wallet that only changes by hand, or has gone quiet', () => {
    const cover = (wallet) => ({ covered: [GT, wallet], excluded: [] })
    expect(added({ coverage: cover({ id: 'cash', name: 'Cash', type: 'cash', note: 'cash', daysSince: null }) })).toBe('Cash only changes when you do the cash check.')
    expect(added({ coverage: cover({ id: 'kuda', name: 'Kuda', type: 'bank', note: 'by_hand', daysSince: null }) })).toBe('Kuda has no bank alerts, so it only changes when you log.')
    expect(added({ coverage: cover({ ...OPAY, note: 'quiet', daysSince: 9 }) })).toBe('OPay has been quiet for 9 days, so its balance may be old.')
    expect(added({ coverage: cover({ id: 'stanbic', name: 'Stanbic', type: 'bank', note: 'never', daysSince: null }) })).toBe('Stanbic has never sent an alert.')
    // Two at once share the paragraph.
    const both = { covered: [GT, { ...OPAY, note: 'quiet', daysSince: 9 }, { id: 'cash', name: 'Cash', type: 'cash', note: 'cash', daysSince: null }], excluded: [] }
    expect(added({ coverage: both })).toBe('OPay has been quiet for 9 days, so its balance may be old. Cash only changes when you do the cash check.')
  })

  it('5. savings and investments that are left out', () => {
    const cover = (excluded) => ({ covered: [GT, OPAY], excluded })
    const piggy = { id: 'piggy', name: 'PiggyVest', type: 'savings', reason: 'savings' }
    const rise = { id: 'rise', name: 'Risevest', type: 'investment', reason: 'investment' }
    const cowry = { id: 'cowry', name: 'Cowrywise', type: 'savings', reason: 'savings' }
    expect(added({ coverage: cover([piggy]) })).toBe('PiggyVest is left out: savings and investments are not spending money.')
    expect(added({ coverage: cover([piggy, rise]) })).toBe('PiggyVest and Risevest are left out: savings and investments are not spending money.')
    expect(added({ coverage: cover([piggy, rise, cowry]) })).toBe('PiggyVest, Risevest and Cowrywise are left out: savings and investments are not spending money.')
    // An inactive wallet is not a savings wallet and is not mentioned.
    expect(details({ coverage: cover([{ id: 'old', name: 'Old Zenith', type: 'bank', reason: 'inactive' }]) })).toHaveLength(3)
  })

  it('6. unreviewed rows it counted as recorded', () => {
    const quality = (count, debitTotal) => ({ unreviewed: { count, debitTotal, share: 0.1 }, refundsNetted: 0, flags: [] })
    expect(added({ quality: quality(3, 94000) })).toBe('3 unreviewed rows from the last 8 weeks (₦94,000 of spending) are counted as recorded. Reviewing them can change this.')
    expect(added({ quality: quality(1, 52000) })).toBe('1 unreviewed row from the last 8 weeks (₦52,000 of spending) is counted as recorded. Reviewing them can change this.')
  })

  it('7. what is not counted', () => {
    const not = (over) => added({ notCounted: { ...NOT_COUNTED, ...over } })
    expect(not({ receivables: [{ debtId: 'd1', label: 'Tunde', amount: 50000, date: '2026-12-21' }] })).toBe('Not counted: ₦50,000 Tunde owes you, due Mon 21 Dec.')
    expect(not({ receivables: [{ debtId: 'd1', label: 'Tunde', amount: 50000, date: null }] })).toBe('Not counted: ₦50,000 Tunde owes you.')
    expect(not({ overdueDebts: [{ debtId: 'd2', label: 'Uncle Bayo', amount: 80000, date: '2026-11-01' }] })).toBe('Not counted: ₦80,000 to Uncle Bayo, overdue since Sun 1 Nov.')
    expect(not({ undatedDebts: 2 })).toBe('2 debts with no due date are not counted.')
    expect(not({ undatedDebts: 1 })).toBe('1 debt with no due date is not counted.')
    expect(not({ lapsedBills: [{ label: 'Netflix', lastDate: '2026-10-02' }] })).toBe('Netflix is more than a cycle late and is not counted.')
    expect(not({ lapsedIncome: [{ label: 'Halden Ltd', lastDate: '2026-09-27' }] })).toBe('Halden Ltd has missed two cycles and is no longer expected. Pin a date if it is still coming.')
    expect(not({ pinArrived: { date: '2026-12-16', amount: 420000 } })).toBe('Your pinned income looks to have arrived on Wed 16 Dec.')
    expect(not({ pinExpired: true })).toBe('Your pinned date has passed. Edit or remove the pin.')
    expect(added({ quality: flagged('history_truncated') })).toBe('The ledger is too long to read in full, so the check against the past may be incomplete.')
  })

  it('7. several things not counted share one paragraph, in a fixed order', () => {
    const notCounted = {
      ...NOT_COUNTED,
      receivables: [{ debtId: 'd1', label: 'Tunde', amount: 50000, date: null }, { debtId: 'd3', label: 'Ada', amount: 12000, date: '2026-12-21' }],
      overdueDebts: [{ debtId: 'd2', label: 'Uncle Bayo', amount: 80000, date: '2026-11-01' }],
      undatedDebts: 1,
      lapsedBills: [{ label: 'Netflix', lastDate: '2026-10-02' }],
      pinExpired: true,
    }
    expect(added({ notCounted, quality: flagged('history_truncated') })).toBe(
      'Not counted: ₦50,000 Tunde owes you. Not counted: ₦12,000 Ada owes you, due Mon 21 Dec. Not counted: ₦80,000 to Uncle Bayo, overdue since Sun 1 Nov. ' +
        '1 debt with no due date is not counted. Netflix is more than a cycle late and is not counted. Your pinned date has passed. Edit or remove the pin. ' +
        'The ledger is too long to read in full, so the check against the past may be incomplete.',
    )
  })

  it('everything at once keeps the order 1 to 7', () => {
    const all = details({
      coverage: { covered: [GT, { id: 'cash', name: 'Cash', type: 'cash', note: 'cash', daysSince: null }], excluded: [{ id: 'piggy', name: 'PiggyVest', type: 'savings', reason: 'savings' }] },
      quality: { unreviewed: { count: 2, debitTotal: 30000, share: 0.1 }, refundsNetted: 0, flags: ['audit_behind'] },
      notCounted: { ...NOT_COUNTED, undatedDebts: 3 },
    })
    expect(all).toEqual([
      CHECKED,
      OWN_MOVES,
      'Today counts as a full spending day, less what is already recorded. Bank alerts have not been read today, so yesterday is estimated too.',
      'Cash only changes when you do the cash check.',
      'PiggyVest is left out: savings and investments are not spending money.',
      '2 unreviewed rows from the last 8 weeks (₦30,000 of spending) are counted as recorded. Reviewing them can change this.',
      '3 debts with no due date are not counted.',
    ])
  })
})

describe('describeForecastState', () => {
  it('no wallet to forecast', () => {
    expect(describeForecastState({ status: 'insufficient', reason: 'no_wallets' })).toBe('No active bank, mobile or cash wallet to forecast.')
  })

  it('too little history, with how much there is', () => {
    expect(describeForecastState({ status: 'insufficient', reason: 'history', daysOfHistory: 9 })).toBe('The forecast needs two weeks of transactions on these wallets. It has 9 days.')
    expect(describeForecastState({ status: 'insufficient', reason: 'history', daysOfHistory: 1 })).toBe('The forecast needs two weeks of transactions on these wallets. It has 1 day.')
    expect(describeForecastState({ status: 'insufficient', reason: 'history', daysOfHistory: 0 })).toBe('The forecast needs two weeks of transactions on these wallets. It has 0 days.')
    expect(describeForecastState({ status: 'insufficient', reason: 'history' })).toBe('The forecast needs two weeks of transactions on these wallets. It has 0 days.')
  })

  it('an error, or anything it does not know', () => {
    expect(describeForecastState({ status: 'error', message: 'boom' })).toBe('The forecast could not be worked out.')
    expect(describeForecastState(null)).toBe('The forecast could not be worked out.')
    expect(describeForecastState({ status: 'insufficient', reason: 'other' })).toBe('The forecast could not be worked out.')
  })
})

describe('describeForecastPanel on a forecast straight from buildForecast', () => {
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
    ...o,
  })
  const wallets = [
    { id: 'gt', name: 'GTBank', type: 'bank', balance: 206360, is_active: true, alert_sender: 'gens@gtbank.com', balance_as_of: '2026-12-18T08:41:00Z' },
    { id: 'cash', name: 'Cash', type: 'cash', balance: 6500, is_active: true, alert_sender: null },
    { id: 'piggy', name: 'PiggyVest', type: 'savings', balance: 310000, is_active: true },
  ]
  const ledger = []
  for (let back = 60; back >= 1; back--) ledger.push(row(`d${back}`, addDays(TODAY, -back), back % 2 ? 6000 : 12000))
  for (const [id, date] of [['r1', '2026-09-25'], ['r2', '2026-10-25'], ['r3', '2026-11-24']]) {
    ledger.push(row(id, date, 52000, { recipient: 'Landlord', category: 'Rent', reviewed: id !== 'r3', confidence: id === 'r3' ? 'LOW' : 'HIGH' }))
  }
  for (const [id, date, month] of [['s1', '2026-09-28', 'September'], ['s2', '2026-10-30', 'October'], ['s3', '2026-11-27', 'November']]) {
    ledger.push(row(id, date, 420000, { type: 'credit', category: 'Cash Received', recipient: null, description: `${month} salary` }))
  }
  const debts = [{ id: 'lent', direction: 'owed_to_me', kind: 'loan', counterparty: 'Tunde', principal: 50000, amount_paid: 0, due_date: '2026-12-21', settled: false }]

  it('reads through with no missing field', () => {
    const forecast = buildForecast({ today: TODAY, now: new Date('2026-12-18T12:00:00Z'), wallets, transactions: ledger, debts, settledThrough: '2026-12-16' })
    expect(forecast.status).toBe('ok')
    const copy = describeForecastPanel({ forecast, accuracy: describeAccuracy(null) })

    expect(copy.headline.label).toBe('Per day until money next arrives')
    expect(copy.headline.value).toBe(forecast.allowance.perDay)
    expect(texts(copy.headline.lines)).toEqual([
      '13 days, today included, to Salary: about ₦420,000, expected Mon 28 Dec. It has come up to 2 days late before, so this lasts to Wed 30 Dec.',
      'Not checked against the past yet: 0 of 31 days of balances.',
    ])
    expect(copy.second.label).toBe('Lowest point')
    expect(texts(copy.second.lines)).toEqual(['Mon 28 Dec, before money arrives.', ''])
    expect(text(copy.status)).toBe('Covers GTBank and Cash. 1 unreviewed row counted as recorded.')
    expect(texts(copy.details)).toEqual([
      'It needs 31 days of daily balances to check itself and has 0.',
      'Your own moves to and from savings are not predicted. Alerts that arrive days late blur the check.',
      'Today counts as a full spending day, less what is already recorded. Bank alerts have not been read today, so yesterday is estimated too.',
      'Cash only changes when you do the cash check.',
      'PiggyVest is left out: savings and investments are not spending money.',
      '1 unreviewed row from the last 8 weeks (₦52,000 of spending) is counted as recorded. Reviewing them can change this.',
      'Not counted: ₦50,000 Tunde owes you, due Mon 21 Dec.',
    ])
    expect(copy.showReview).toBe(true)
    expect(copy.pinAction).toBe('Pin income')

    // Every scrubbed day reads through too.
    for (const day of forecast.days) {
      const today = day.date === TODAY
      const scrub = { ...day, segment: today ? 'today' : 'forecast', value: today ? forecast.startBalance : day.value, close: day.value }
      const { second } = describeForecastPanel({ forecast, accuracy: describeAccuracy(null), scrub })
      expect(second.label.startsWith(today ? 'Now · ' : 'Forecast · ')).toBe(true)
      expect(Number.isFinite(second.value)).toBe(true)
      expect(texts(second.lines).join(' ')).not.toMatch(/undefined|NaN|null/)
    }
  })

  it('with a pin it offers to edit it, and says whose date it is', () => {
    const forecast = buildForecast({ today: TODAY, wallets, transactions: ledger, expectedIncome: { date: '2026-12-25', amount: 400000, repeat: 'monthly' } })
    const copy = describeForecastPanel({ forecast, accuracy: describeAccuracy(null) })
    expect(copy.pinAction).toBe('Edit income')
    expect(text(copy.headline.lines[0])).toBe('8 days, today included, to Expected income: about ₦400,000, expected Fri 25 Dec. Pinned by you.')
  })

  it('the state sentences fit what buildForecast returns when it cannot forecast', () => {
    expect(describeForecastState(buildForecast({ today: TODAY, wallets: [], transactions: ledger }))).toBe('No active bank, mobile or cash wallet to forecast.')
    expect(describeForecastState(buildForecast({ today: TODAY, wallets, transactions: ledger.slice(55, 60) }))).toBe(
      'The forecast needs two weeks of transactions on these wallets. It has 5 days.',
    )
    expect(describeForecastState(buildForecast({ today: 'x' }))).toBe('The forecast could not be worked out.')
  })
})
