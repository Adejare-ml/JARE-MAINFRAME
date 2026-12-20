import { describe, it, expect } from 'vitest'
import {
  TS_FULL,
  TS_COMPACT,
  TS_MARGIN_MIN_WIDTH,
  SCRUB_SLOP_PX,
  SCRUB_HOLD_MS,
  SCRUB_IDLE,
  layoutFor,
  snap,
  valueDomain,
  niceTicks,
  formatTick,
  historyExtremes,
  buildTimeSeries,
  nearestPointIndex,
  scrubKeyIndex,
  scrubReducer,
  layoutAxisLabels,
  describeTimeSeries,
} from '../src/lib/timeseries.js'
import { projectBalance, lowPoint } from '../src/lib/forecast.js'
import { addDays, eachDay } from '../src/lib/dayMath.js'

const TODAY = '2026-12-18'
const DSTV = { id: 'bill:dstv', date: '2026-12-20', amount: 15700, direction: 'out', label: 'DSTV' }
const LANDLORD = { id: 'bill:landlord', date: '2026-12-24', amount: 52000, direction: 'out', label: 'Landlord' }
const HALDEN = { id: 'income:halden', date: '2026-12-27', amount: 420000, direction: 'in', label: 'Halden Ltd', bankDate: '2026-12-27' }
const GOAL = { id: 'goal:g1', date: '2026-12-28', amount: 20000, direction: 'out', label: 'Emergency fund' }
const EVENTS = [DSTV, LANDLORD, HALDEN, GOAL]
const START = 212860

/** The spec's worked example as the panel hands it to the chart: day 0 carries the recorded balance as `start`. */
function exampleForecast({ events = EVENTS, startBalance = START, horizonDays = 16, sd = 4000, typical = 9000 } = {}) {
  const days = projectBalance({ startBalance, today: TODAY, horizonDays, events, typicalDaily: typical, sd })
  return days.map((d, i) => (i === 0 ? { ...d, start: startBalance } : d))
}

/** `n` closing balances ending the day before TODAY. */
function exampleHistory(values) {
  return values.map((value, i) => ({ date: addDays(TODAY, i - values.length), value }))
}

const HISTORY = exampleHistory([231000, 226500, 240100, 228900, 221400, 219000, 225300, 212860])

const full = (width = 302) => ({ width, ...layoutFor('full', width) })
const compact = (width = 302) => ({ width, ...layoutFor('compact', width) })

/** A path's commands as [{cmd, x, y}]. */
function commands(d) {
  return [...d.matchAll(/([MLZ])\s*(?:(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?))?/g)].map((m) => ({
    cmd: m[1],
    x: m[2] === undefined ? null : Number(m[2]),
    y: m[3] === undefined ? null : Number(m[3]),
  }))
}

/** The drawn segments of a path: [{x1, y1, x2, y2}] for every L. */
function segments(d) {
  const out = []
  let pen = null
  for (const c of commands(d)) {
    if (c.cmd === 'L' && pen) out.push({ x1: pen.x, y1: pen.y, x2: c.x, y2: c.y })
    if (c.cmd !== 'Z') pen = c
  }
  return out
}

const endsInHalf = (v) => Math.abs((v % 1) - 0.5) < 1e-9

describe('constants and layoutFor', () => {
  it('has the two layouts the spec fixes', () => {
    expect(TS_FULL).toEqual({ height: 196, padTop: 12, padRight: 56, padBottom: 0, padLeft: 4, rail: 18 })
    expect(TS_COMPACT).toEqual({ height: 80, padTop: 8, padRight: 6, padBottom: 6, padLeft: 6, rail: 0 })
    expect(TS_MARGIN_MIN_WIDTH).toBe(240)
    expect(SCRUB_SLOP_PX).toBe(4)
    expect(SCRUB_HOLD_MS).toBe(120)
    expect(SCRUB_IDLE).toEqual({ index: null, mode: null, armed: null })
  })

  it('gives the full pads with a margin column at 302px', () => {
    expect(layoutFor('full', 302)).toEqual({ ...TS_FULL, margin: true })
  })

  it("layoutFor('full', 220) has margin: false and padRight 6", () => {
    const layout = layoutFor('full', 220)
    expect(layout.margin).toBe(false)
    expect(layout.padRight).toBe(6)
    expect(layout.height).toBe(196)
    expect(layout.rail).toBe(18)
  })

  it('keeps the margin at exactly 240px and never gives compact one', () => {
    expect(layoutFor('full', 240).margin).toBe(true)
    expect(layoutFor('full', 239).margin).toBe(false)
    expect(layoutFor('compact', 302)).toEqual({ ...TS_COMPACT, margin: false })
  })

  it('does not hand out the constants themselves', () => {
    layoutFor('full', 302).padRight = 0
    expect(TS_FULL.padRight).toBe(56)
  })
})

describe('snap', () => {
  it('puts a 1px line on the half pixel', () => {
    expect(snap(12)).toBe(12.5)
    expect(snap(12.4)).toBe(12.5)
    expect(snap(12.99)).toBe(12.5)
    expect(snap(0)).toBe(0.5)
  })
})

describe('valueDomain', () => {
  it('pads a flat series on both sides so it sits in the middle', () => {
    const d = valueDomain([5000, 5000, 5000])
    expect(d).toEqual({ min: 4750, max: 5250 })
    expect((d.min + d.max) / 2).toBe(5000)
    expect(valueDomain([0, 0])).toEqual({ min: -1, max: 1 })
    expect(valueDomain([-200])).toEqual({ min: -210, max: -190 })
  })

  it('pads 6% of the range on each side', () => {
    const d = valueDomain([100000, 200000])
    expect(d.min).toBeCloseTo(94000, 6)
    expect(d.max).toBeCloseTo(206000, 6)
  })

  it('pulls a near-zero minimum down to 0', () => {
    const d = valueDomain([10000, 200000])
    expect(d.min).toBe(0)
    expect(d.max).toBeCloseTo(211400, 6)
    // A positive series never gets a negative floor from the padding alone.
    expect(valueDomain([1000, 200000]).min).toBe(0)
  })

  it('leaves the minimum alone at a quarter of the maximum or more', () => {
    expect(valueDomain([50000, 200000]).min).toBeCloseTo(41000, 6)
  })

  it('keeps negatives', () => {
    const d = valueDomain([-5000, 100000])
    expect(d.min).toBeCloseTo(-11300, 6)
    expect(d.max).toBeCloseTo(106300, 6)
  })

  it('looks at finite numbers only', () => {
    const d = valueDomain([NaN, null, undefined, Infinity, '7', 5, 10])
    expect(d.min).toBeCloseTo(4.7, 6)
    expect(d.max).toBeCloseTo(10.3, 6)
    expect(valueDomain([])).toEqual({ min: 0, max: 1 })
    expect(valueDomain(undefined)).toEqual({ min: 0, max: 1 })
  })
})

/** Ranges from thousands to tens of millions: up from zero, down from zero, and across it. */
function tickRanges() {
  const out = []
  for (let exp = 3; exp <= 7; exp++) {
    for (const m of [1, 1.3, 1.7, 2.4, 3, 4.6, 5, 7.5, 9.9]) {
      const size = m * 10 ** exp
      out.push([0, size], [-size, 0], [-size / 3, size], [-size, size])
    }
  }
  return out
}

/** Ranges that do not touch zero, as a balance well above zero gives. */
function offsetRanges() {
  const out = []
  for (let exp = 3; exp <= 7; exp++) {
    for (const m of [1, 1.3, 2.4, 4.6, 6, 8, 9.9]) {
      const size = m * 10 ** exp
      out.push([size * 0.4, size], [size * 0.8, size], [-size, -size * 0.5])
    }
  }
  return out
}

describe('niceTicks', () => {
  it('steps by 1, 2 or 5 times a power of ten, ascending', () => {
    for (const [min, max] of [...tickRanges(), ...offsetRanges()]) {
      const ticks = niceTicks(min, max)
      for (let i = 1; i < ticks.length; i++) expect(ticks[i]).toBeGreaterThan(ticks[i - 1])
      const step = ticks[1] - ticks[0]
      const mantissa = step / 10 ** Math.floor(Math.log10(step) + 1e-9)
      expect([1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-6), `${min}..${max} step ${step}`).toBe(true)
      for (let i = 2; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBeCloseTo(step, 6)
      for (const t of ticks) {
        expect(t).toBeGreaterThanOrEqual(min)
        expect(t).toBeLessThanOrEqual(max)
        expect(Math.abs(t / step - Math.round(t / step))).toBeLessThan(1e-6)
      }
    }
  })

  it('includes 0 when the range crosses it', () => {
    for (const [min, max] of tickRanges()) expect(niceTicks(min, max), `${min}..${max}`).toContain(0)
    expect(niceTicks(-11300, 106300)).toContain(0)
    expect(niceTicks(40000, 100000)).not.toContain(0)
  })

  it('gives two to four ticks', () => {
    for (const [min, max] of [...tickRanges(), ...offsetRanges()]) {
      const n = niceTicks(min, max).length
      expect(n, `${min}..${max}`).toBeGreaterThanOrEqual(2)
      expect(n, `${min}..${max}`).toBeLessThanOrEqual(4)
    }
  })

  it('still gives two to four where 2 would give five ticks and 5 only one', () => {
    expect(niceTicks(6, 14)).toHaveLength(4)
    expect(niceTicks(-4, 4)).toEqual([-4, -2, 0, 2])
    expect(niceTicks(6000, 14000)).toEqual([6000, 8000, 10000, 12000])
  })

  it('gives the round figures a ledger margin would carry', () => {
    expect(niceTicks(0, 211400)).toEqual([0, 100000, 200000])
    expect(niceTicks(41000, 500000)).toEqual([200000, 400000])
    expect(niceTicks(-11300, 106300)).toEqual([0, 50000, 100000])
  })

  it('labels every tick in 6 characters or fewer', () => {
    for (const [min, max] of tickRanges()) {
      for (const t of niceTicks(min, max)) {
        expect([...formatTick(t)].length, `${min}..${max} tick ${t} ${formatTick(t)}`).toBeLessThanOrEqual(6)
      }
    }
  })

  it('answers junk without throwing', () => {
    expect(niceTicks(NaN, 10)).toEqual([])
    expect(niceTicks(5, 5)).toEqual([5])
    expect(niceTicks(10, 0)).toEqual([])
  })
})

describe('formatTick', () => {
  it('is the compact naira form', () => {
    expect(formatTick(150000)).toBe('₦150K')
    expect(formatTick(1500000)).toBe('₦1.5M')
    expect(formatTick(0)).toBe('₦0')
    expect(formatTick(-50000)).toBe('−₦50K')
  })
})

describe('historyExtremes', () => {
  it('picks the true minimum and maximum with their own dates', () => {
    expect(historyExtremes(HISTORY)).toEqual({
      min: { date: '2026-12-17', value: 212860 },
      max: { date: '2026-12-12', value: 240100 },
    })
  })

  it('takes the earliest date on a tie', () => {
    const h = [
      { date: '2026-12-01', value: 5 },
      { date: '2026-12-02', value: 9 },
      { date: '2026-12-03', value: 5 },
      { date: '2026-12-04', value: 9 },
    ]
    expect(historyExtremes(h)).toEqual({ min: { date: '2026-12-01', value: 5 }, max: { date: '2026-12-02', value: 9 } })
  })

  it('is null with nothing to read', () => {
    expect(historyExtremes([])).toBeNull()
    expect(historyExtremes(undefined)).toBeNull()
    expect(historyExtremes([{ date: 'x', value: 1 }, { date: '2026-12-01', value: NaN }])).toBeNull()
  })
})

describe('buildTimeSeries', () => {
  it('returns empty paths and no points for empty input, and never throws', () => {
    const ts = buildTimeSeries({ ...full() })
    expect(ts.historyPath).toBe('')
    expect(ts.forecastPath).toBe('')
    expect(ts.bandPath).toBe('')
    expect(ts.bandUpperPath).toBe('')
    expect(ts.bandLowerPath).toBe('')
    expect(ts.points).toEqual([])
    expect(ts.eventTicks).toEqual([])
    expect(ts.yTicks).toEqual([])
    expect(ts.anchor).toBeNull()
    expect(ts.todayX).toBeNull()
    expect(ts.lowMark).toBeNull()
    expect(ts.extremes).toBeNull()
    expect(ts.plot).toEqual({ x0: 4, x1: 246, y0: 12, y1: 178 })
    expect(() => buildTimeSeries()).not.toThrow()
    expect(() => buildTimeSeries({ history: 'x', forecast: [null, {}], events: [null, 3], low: 7, width: NaN })).not.toThrow()
    expect(buildTimeSeries({ history: [{ date: 'nope', value: 1 }], ...full() }).points).toEqual([])
  })

  it('returns exactly the keys the component reads', () => {
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), events: EVENTS, ...full() })
    expect(Object.keys(ts)).toEqual([
      'width', 'height', 'plot', 'domain', 'historyPath', 'forecastPath', 'bandPath', 'bandUpperPath', 'bandLowerPath',
      'points', 'anchor', 'todayX', 'zeroY', 'railY', 'eventTicks', 'lowMark', 'yTicks', 'extremes',
    ])
    expect(ts.width).toBe(302)
    expect(ts.height).toBe(196)
    expect(ts.domain.from).toBe('2026-12-10')
    expect(ts.domain.to).toBe('2027-01-03')
  })

  it('places x in proportion to the calendar, gaps included', () => {
    const history = [
      { date: '2026-12-01', value: 10 },
      { date: '2026-12-02', value: 20 },
      { date: '2026-12-11', value: 30 },
    ]
    const ts = buildTimeSeries({ history, ...full() })
    const [a, b, c] = ts.points
    expect(a.x).toBe(4)
    expect(c.x).toBe(246)
    expect(b.x).toBeCloseTo(4 + 242 / 10, 9)
  })

  it('puts a single date at the centre', () => {
    const ts = buildTimeSeries({ history: [{ date: '2026-12-01', value: 10 }], ...full() })
    expect(ts.points).toHaveLength(1)
    expect(ts.points[0].x).toBe(125)
  })

  it('maps the lowest value to the bottom of the plot and the highest to the top', () => {
    const ts = buildTimeSeries({ history: HISTORY, ...full() })
    const { y0, y1 } = ts.plot
    const lowest = ts.points.find((p) => p.value === 212860)
    const highest = ts.points.find((p) => p.value === 240100)
    for (const p of ts.points) {
      expect(p.y).toBeGreaterThanOrEqual(highest.y)
      expect(p.y).toBeLessThanOrEqual(lowest.y)
    }
    // Only the 6% of padding stands between the extremes and the plot's edges.
    const pad = ((y1 - y0) * 0.06) / 1.12
    expect(lowest.y).toBeCloseTo(y1 - pad, 6)
    expect(highest.y).toBeCloseTo(y0 + pad, 6)
  })

  it('maps the domain itself onto the plot box exactly', () => {
    // 0 to 200,000 pulls the floor to 0, and the zero rule lands on the bottom edge.
    const ts = buildTimeSeries({ history: [{ date: '2026-12-01', value: 10000 }, { date: '2026-12-02', value: 200000 }], ...full() })
    expect(ts.domain.min).toBe(0)
    expect(ts.zeroY).toBe(snap(ts.plot.y1))
  })

  it('draws a flat series through the vertical middle', () => {
    const ts = buildTimeSeries({ history: exampleHistory([5000, 5000, 5000, 5000]), ...full() })
    for (const p of ts.points) expect(p.y).toBeCloseTo((12 + 178) / 2, 9)
  })

  it('ends the history path at the anchor when there is a forecast', () => {
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), events: EVENTS, ...full() })
    const cmds = commands(ts.historyPath)
    expect(cmds[0].cmd).toBe('M')
    expect(cmds).toHaveLength(HISTORY.length + 1)
    const last = cmds[cmds.length - 1]
    expect(last.cmd).toBe('L')
    expect(last.x).toBeCloseTo(ts.anchor.x, 1)
    expect(last.y).toBeCloseTo(ts.anchor.y, 1)
  })

  it('ends the history path at its last point when there is no forecast', () => {
    const ts = buildTimeSeries({ history: HISTORY, ...compact() })
    const cmds = commands(ts.historyPath)
    expect(cmds).toHaveLength(HISTORY.length)
    expect(ts.anchor.date).toBe('2026-12-17')
    expect(ts.anchor.value).toBe(212860)
    expect(cmds[cmds.length - 1].x).toBeCloseTo(ts.anchor.x, 1)
    expect(ts.todayX).toBeNull()
    expect(ts.forecastPath).toBe('')
  })

  it('anchors on the start value, not on the close', () => {
    const forecast = exampleForecast()
    const ts = buildTimeSeries({ history: HISTORY, forecast, events: EVENTS, ...full() })
    expect(ts.anchor.date).toBe(TODAY)
    expect(ts.anchor.value).toBe(START)
    expect(forecast[0].value).toBe(203860)
    const today = ts.points.find((p) => p.date === TODAY)
    expect(ts.anchor.x).toBe(today.x)
    expect(ts.anchor.y).toBe(today.y)
    expect(ts.todayX).toBe(snap(ts.anchor.x))
    const first = commands(ts.forecastPath)[0]
    expect(first.cmd).toBe('M')
    expect(first.x).toBeCloseTo(ts.anchor.x, 1)
    expect(first.y).toBeCloseTo(ts.anchor.y, 1)
  })

  it('falls back to pre and then to value for the anchor', () => {
    const base = { date: TODAY, value: 90, low: 90, high: 90 }
    const next = { date: addDays(TODAY, 1), value: 80, pre: 80, trough: 80 }
    expect(buildTimeSeries({ forecast: [{ ...base, pre: 95 }, next], ...full() }).anchor.value).toBe(95)
    expect(buildTimeSeries({ forecast: [base, next], ...full() }).anchor.value).toBe(90)
  })

  it('draws a vertical on an event day and none on a plain day', () => {
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), events: EVENTS, ...full() })
    const xOf = (date) => Number(ts.points.find((p) => p.date === date).x.toFixed(1))
    const verticalsAt = (date) => segments(ts.forecastPath).filter((s) => s.x1 === xOf(date) && s.x2 === xOf(date))
    // 20 Dec: DSTV goes out. 27 Dec: the salary comes in. 28 Dec: the goal goes out.
    expect(verticalsAt('2026-12-20')).toHaveLength(1)
    expect(verticalsAt('2026-12-27')).toHaveLength(1)
    expect(verticalsAt('2026-12-28')).toHaveLength(1)
    // An outflow goes down the page, an inflow up it.
    expect(verticalsAt('2026-12-20')[0].y2).toBeGreaterThan(verticalsAt('2026-12-20')[0].y1)
    expect(verticalsAt('2026-12-27')[0].y2).toBeLessThan(verticalsAt('2026-12-27')[0].y1)
    for (const plain of ['2026-12-19', '2026-12-21', '2026-12-26', '2027-01-02']) {
      expect(verticalsAt(plain), plain).toHaveLength(0)
    }
    // Today drops from the recorded balance to tonight's close.
    expect(verticalsAt(TODAY)).toHaveLength(1)
  })

  it('draws no vertical at today when nothing is expected to leave today', () => {
    const days = projectBalance({ startBalance: START, today: TODAY, horizonDays: 5, events: [], typicalDaily: 9000, sd: 0, dayZeroSpend: 0, openDays: 0 })
    const forecast = days.map((d, i) => (i === 0 ? { ...d, start: START } : d))
    const ts = buildTimeSeries({ forecast, ...full() })
    const cmds = commands(ts.forecastPath)
    // M anchor, then one L per later day.
    expect(cmds.map((c) => c.cmd).join('')).toBe('MLLLLL')
    expect(segments(ts.forecastPath).filter((s) => s.x1 === s.x2)).toHaveLength(0)
  })

  it('draws the vertical once on a day with money out and money in', () => {
    const forecast = [
      { date: TODAY, start: 120000, pre: 110000, trough: 110000, value: 110000, low: 110000, high: 110000, inflow: 0, outflow: 0 },
      { date: addDays(TODAY, 1), pre: 100000, trough: 60000, value: 160000, low: 150000, high: 170000, inflow: 100000, outflow: 40000 },
      { date: addDays(TODAY, 2), pre: 150000, trough: 150000, value: 150000, low: 138000, high: 162000, inflow: 0, outflow: 0 },
    ]
    const ts = buildTimeSeries({ forecast, ...full() })
    const x = Number(ts.points[1].x.toFixed(1))
    const yOf = (v) => Number((ts.plot.y1 - ((v - ts.domain.min) / (ts.domain.max - ts.domain.min)) * (ts.plot.y1 - ts.plot.y0)).toFixed(1))

    const at = commands(ts.forecastPath).filter((c) => c.x === x)
    // Arrive at pre, then one subpath from the lowest to the highest, then the pen moves to the close.
    expect(at.map((c) => c.cmd).join('')).toBe('LMLM')
    expect(at[0].y).toBe(yOf(100000))
    expect(at[1].y).toBe(yOf(60000))
    expect(at[2].y).toBe(yOf(160000))
    expect(at[3].y).toBe(yOf(160000))

    const verticals = segments(ts.forecastPath).filter((s) => s.x1 === x && s.x2 === x)
    expect(verticals).toHaveLength(1)
    expect(verticals[0]).toEqual({ x1: x, y1: yOf(60000), x2: x, y2: yOf(160000) })
    // Nothing drawn at this x lies outside that one stroke, and no stroke is laid twice.
    const keys = segments(ts.forecastPath).map((s) => `${s.x1},${s.y1}>${s.x2},${s.y2}`)
    expect(new Set(keys).size).toBe(keys.length)
    // The line goes on from the close.
    const after = commands(ts.forecastPath)
    const idx = after.findIndex((c) => c.cmd === 'M' && c.x === x && c.y === yOf(160000))
    expect(after[idx + 1].cmd).toBe('L')
    expect(after[idx + 1].y).toBe(yOf(150000))
  })

  it('draws the vertical once when money leaves and arrives today', () => {
    const forecast = [
      { date: TODAY, start: 100000, pre: 91000, trough: 61000, value: 481000, low: 477000, high: 485000, inflow: 420000, outflow: 30000 },
      { date: addDays(TODAY, 1), pre: 472000, trough: 472000, value: 472000, low: 466000, high: 478000, inflow: 0, outflow: 0 },
    ]
    const ts = buildTimeSeries({ forecast, low: { date: TODAY, value: 61000 }, ...full() })
    const x = Number(ts.anchor.x.toFixed(1))
    const verticals = segments(ts.forecastPath).filter((s) => s.x1 === x && s.x2 === x)
    expect(verticals).toHaveLength(1)
    expect(verticals[0].y1).toBeGreaterThan(verticals[0].y2)
    // From the trough up to the close: the recorded balance and tonight's pre lie inside it.
    expect(verticals[0].y1).toBeCloseTo(ts.lowMark.y, 1)
    expect(ts.lowMark.onToday).toBe(true)
  })

  it('closes the band, and leaves it out when low equals high everywhere', () => {
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), events: EVENTS, ...full() })
    expect(ts.bandPath.startsWith('M')).toBe(true)
    expect(ts.bandPath.trim().endsWith('Z')).toBe(true)
    expect(commands(ts.bandPath).filter((c) => c.cmd === 'M')).toHaveLength(1)
    expect(commands(ts.bandUpperPath)[0].cmd).toBe('M')
    expect(ts.bandUpperPath).not.toContain('Z')
    expect(ts.bandLowerPath).not.toContain('Z')
    // The filled shape is the two edges, one after the other.
    expect(commands(ts.bandPath).length - 1).toBe(commands(ts.bandUpperPath).length + commands(ts.bandLowerPath).length)

    const flat = buildTimeSeries({ history: HISTORY, forecast: exampleForecast({ sd: 0 }), events: EVENTS, ...full() })
    expect(flat.bandPath).toBe('')
    expect(flat.bandUpperPath).toBe('')
    expect(flat.bandLowerPath).toBe('')
    expect(flat.forecastPath).not.toBe('')
  })

  it('runs the band edges the spread above and below the line', () => {
    const forecast = exampleForecast()
    const ts = buildTimeSeries({ forecast, ...full() })
    const yOf = (v) => ts.plot.y1 - ((v - ts.domain.min) / (ts.domain.max - ts.domain.min)) * (ts.plot.y1 - ts.plot.y0)
    const last = forecast[forecast.length - 1]
    const upper = commands(ts.bandUpperPath)
    const lower = commands(ts.bandLowerPath)
    expect(upper[upper.length - 1].y).toBeCloseTo(yOf(last.high), 1)
    expect(upper[upper.length - 1].x).toBeCloseTo(246, 1)
    const lowerEnd = lower.find((c) => Math.abs(c.x - 246) < 0.05)
    expect(lowerEnd.y).toBeCloseTo(yOf(last.low), 1)
    // On the salary day the edge steps up with the line: pre + s, then value + s.
    const salary = forecast.find((d) => d.date === '2026-12-27')
    const s = salary.high - salary.value
    const x = Number(ts.points.find((p) => p.date === '2026-12-27').x.toFixed(1))
    const ys = upper.filter((c) => c.x === x).map((c) => c.y)
    expect(ys).toHaveLength(2)
    expect(ys[0]).toBeCloseTo(yOf(salary.pre + s), 1)
    expect(ys[1]).toBeCloseTo(yOf(salary.value + s), 1)
  })

  it('covers the band and the low point with the y domain', () => {
    const forecast = exampleForecast()
    const ts = buildTimeSeries({ history: HISTORY, forecast, events: EVENTS, low: { date: '2026-12-27', value: 55160 }, ...full() })
    expect(ts.domain.min).toBeLessThanOrEqual(Math.min(...forecast.map((d) => d.low)))
    expect(ts.domain.max).toBeGreaterThanOrEqual(Math.max(...forecast.map((d) => d.high)))
    for (const c of [...commands(ts.bandPath), ...commands(ts.forecastPath), ...commands(ts.historyPath)]) {
      if (c.cmd === 'Z') continue
      expect(c.y).toBeGreaterThanOrEqual(ts.plot.y0)
      expect(c.y).toBeLessThanOrEqual(ts.plot.y1)
    }
  })

  it('gives one point per date, with today once', () => {
    const forecast = exampleForecast()
    // A history that runs into today must not give today twice.
    const history = [...HISTORY, { date: TODAY, value: 1 }]
    const ts = buildTimeSeries({ history, forecast, events: EVENTS, ...full() })
    const dates = ts.points.map((p) => p.date)
    expect(new Set(dates).size).toBe(dates.length)
    expect(dates).toEqual(eachDay('2026-12-10', '2027-01-03'))
    for (let i = 1; i < ts.points.length; i++) expect(ts.points[i].x).toBeGreaterThan(ts.points[i - 1].x)

    const todays = ts.points.filter((p) => p.segment === 'today')
    expect(todays).toHaveLength(1)
    expect(todays[0].date).toBe(TODAY)
    expect(todays[0].value).toBe(START)
    expect(todays[0].close).toBe(203860)
    expect(todays[0].low).toBe(forecast[0].low)
    expect(todays[0].high).toBe(forecast[0].high)

    expect(ts.points.filter((p) => p.segment === 'history')).toHaveLength(HISTORY.length)
    expect(ts.points[0]).toMatchObject({ date: '2026-12-10', segment: 'history', value: 231000, close: null, low: null, high: null, pre: null, trough: null, inflow: 0, outflow: 0, events: [] })

    const salary = ts.points.find((p) => p.date === '2026-12-27')
    expect(salary).toMatchObject({ segment: 'forecast', value: 475160, close: 475160, pre: 55160, trough: 55160, inflow: 420000, outflow: 0 })
    expect(Object.keys(salary)).toEqual(['date', 'x', 'y', 'value', 'segment', 'low', 'high', 'pre', 'trough', 'close', 'inflow', 'outflow', 'events'])
  })

  it('hands each point the events of its own date', () => {
    const extra = { id: 'bill:gym', date: '2026-12-24', amount: 8000, direction: 'out', label: 'I-Fitness' }
    const events = [DSTV, LANDLORD, extra, HALDEN, GOAL]
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast({ events }), events, ...full() })
    const on = (date) => ts.points.find((p) => p.date === date).events
    expect(on('2026-12-24')).toEqual([LANDLORD, extra])
    expect(on('2026-12-27')).toEqual([HALDEN])
    expect(on('2026-12-19')).toEqual([])
    expect(on('2026-12-10')).toEqual([])
    expect(ts.points.reduce((n, p) => n + p.events.length, 0)).toBe(5)
  })

  it('merges same-day, same-direction events into one tick', () => {
    const gym = { date: '2026-12-24', amount: 8000, direction: 'out', label: 'I-Fitness' }
    const gift = { date: '2026-12-24', amount: 5000, direction: 'in', label: 'Refund' }
    const outside = { date: '2027-02-01', amount: 1, direction: 'out', label: 'Later' }
    const events = [DSTV, LANDLORD, gym, gift, HALDEN, outside]
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast({ events }), events, ...full() })
    expect(ts.eventTicks.map((t) => [t.date, t.direction, t.amount, t.count, t.labels])).toEqual([
      ['2026-12-20', 'out', 15700, 1, ['DSTV']],
      ['2026-12-24', 'in', 5000, 1, ['Refund']],
      ['2026-12-24', 'out', 60000, 2, ['Landlord', 'I-Fitness']],
      ['2026-12-27', 'in', 420000, 1, ['Halden Ltd']],
    ])
    const day = ts.points.find((p) => p.date === '2026-12-24')
    for (const t of ts.eventTicks.filter((t) => t.date === '2026-12-24')) expect(t.x).toBe(snap(day.x))
  })

  it('marks the low point, and says when it is today', () => {
    const forecast = exampleForecast()
    const low = lowPoint(forecast)
    const ts = buildTimeSeries({ history: HISTORY, forecast, events: EVENTS, low: { date: low.date, value: low.value, tone: 'default' }, ...full() })
    const day = ts.points.find((p) => p.date === '2026-12-27')
    expect(ts.lowMark.date).toBe('2026-12-27')
    expect(ts.lowMark.value).toBe(55160)
    expect(ts.lowMark.x).toBe(day.x)
    expect(ts.lowMark.y).toBeGreaterThan(day.y)
    expect(ts.lowMark.onToday).toBe(false)

    const today = buildTimeSeries({ history: HISTORY, forecast, low: { date: TODAY, value: 203860 }, ...full() })
    expect(today.lowMark.onToday).toBe(true)
    expect(buildTimeSeries({ history: HISTORY, forecast, ...full() }).lowMark).toBeNull()
    expect(buildTimeSeries({ history: HISTORY, forecast, low: { date: '2028-01-01', value: 5 }, ...full() }).lowMark).toBeNull()
  })

  it('has a zero rule only when 0 is inside the domain', () => {
    const above = buildTimeSeries({ history: HISTORY, ...full() })
    expect(above.domain.min).toBeGreaterThan(0)
    expect(above.zeroY).toBeNull()
    const short = buildTimeSeries({ history: HISTORY, forecast: exampleForecast({ startBalance: 40000 }), events: EVENTS, ...full() })
    expect(short.domain.min).toBeLessThan(0)
    expect(short.zeroY).not.toBeNull()
    expect(short.zeroY).toBeGreaterThan(short.plot.y0)
    expect(short.zeroY).toBeLessThan(short.plot.y1)
  })

  it('puts every rule, the rail, the today line and every tick on a half pixel', () => {
    for (const width of [302, 311, 220, 359]) {
      const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast({ startBalance: 40000 }), events: EVENTS, ...full(width) })
      expect(ts.yTicks.length).toBeGreaterThan(0)
      for (const t of ts.yTicks) expect(endsInHalf(t.y), `tick y ${t.y}`).toBe(true)
      expect(endsInHalf(ts.zeroY)).toBe(true)
      expect(endsInHalf(ts.railY)).toBe(true)
      expect(endsInHalf(ts.todayX)).toBe(true)
      expect(ts.eventTicks.length).toBeGreaterThan(0)
      for (const t of ts.eventTicks) expect(endsInHalf(t.x), `tick x ${t.x}`).toBe(true)
    }
    expect(buildTimeSeries({ history: HISTORY, ...full() }).railY).toBe(187.5)
  })

  it('labels its y ticks and drops any within 18px of the top', () => {
    // 0 to 100,000 pads to -6,000..106,000: the 100,000 rule would sit 9px under the top edge.
    const history = [{ date: '2026-12-01', value: 0 }, { date: '2026-12-02', value: 100000 }]
    const ts = buildTimeSeries({ history, ...full() })
    expect(niceTicks(ts.domain.min, ts.domain.max)).toEqual([0, 50000, 100000])
    expect(ts.yTicks.map((t) => t.value)).toEqual([0, 50000])
    expect(ts.yTicks.map((t) => t.text)).toEqual(['₦0', '₦50K'])
    for (const t of ts.yTicks) expect(t.y).toBeGreaterThanOrEqual(ts.plot.y0 + 18)

    const example = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), events: EVENTS, ...full() })
    expect(example.yTicks.length).toBeGreaterThanOrEqual(2)
    for (const t of example.yTicks) {
      expect(t.y).toBeGreaterThanOrEqual(example.plot.y0 + 18)
      expect(t.text).toBe(formatTick(t.value))
    }
  })

  it('gives at least 4px a day at 302px with 45 days ahead and 15 behind', () => {
    const history = exampleHistory(Array.from({ length: 15 }, (_, i) => 200000 + i * 1000))
    const forecast = exampleForecast({ events: [], horizonDays: 45 })
    const ts = buildTimeSeries({ history, forecast, ...full(302) })
    expect(ts.points).toHaveLength(61)
    const perDay = (ts.plot.x1 - ts.plot.x0) / 60
    expect(perDay).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < ts.points.length; i++) expect(ts.points[i].x - ts.points[i - 1].x).toBeCloseTo(perDay, 9)
  })

  it('uses the narrow layout under 240px', () => {
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), ...full(220) })
    expect(ts.plot).toEqual({ x0: 4, x1: 214, y0: 12, y1: 178 })
  })

  it('finds the history extremes with their positions', () => {
    const ts = buildTimeSeries({ history: HISTORY, ...compact() })
    expect(ts.plot).toEqual({ x0: 6, x1: 296, y0: 8, y1: 74 })
    const min = ts.points.find((p) => p.date === '2026-12-17')
    const max = ts.points.find((p) => p.date === '2026-12-12')
    expect(ts.extremes).toEqual({
      min: { date: '2026-12-17', value: 212860, x: min.x, y: min.y },
      max: { date: '2026-12-12', value: 240100, x: max.x, y: max.y },
    })
  })

  it('reads its dates in order whatever order they arrive in', () => {
    const shuffled = [HISTORY[3], HISTORY[0], HISTORY[7], HISTORY[1], HISTORY[5], HISTORY[2], HISTORY[6], HISTORY[4]]
    const a = buildTimeSeries({ history: shuffled, ...full() })
    const b = buildTimeSeries({ history: HISTORY, ...full() })
    expect(a.historyPath).toBe(b.historyPath)
  })

  it('writes path coordinates to one decimal', () => {
    const ts = buildTimeSeries({ history: HISTORY, forecast: exampleForecast(), events: EVENTS, ...full(311) })
    for (const d of [ts.historyPath, ts.forecastPath, ts.bandPath, ts.bandUpperPath, ts.bandLowerPath]) {
      expect(d).not.toMatch(/NaN|undefined|Infinity/)
      for (const n of d.match(/-?\d+\.\d+/g)) expect(n).toMatch(/^-?\d+\.\d$/)
      expect(d.replace(/[MLZ]|-?\d+\.\d|[ ,]/g, '')).toBe('')
    }
  })
})

describe('nearestPointIndex', () => {
  const points = [{ x: 10 }, { x: 20 }, { x: 30 }, { x: 50 }]

  it('finds an exact hit', () => {
    expect(nearestPointIndex(points, 10)).toBe(0)
    expect(nearestPointIndex(points, 30)).toBe(2)
    expect(nearestPointIndex(points, 50)).toBe(3)
  })

  it('takes the nearer neighbour, and the earlier one at the exact midpoint', () => {
    expect(nearestPointIndex(points, 14.9)).toBe(0)
    expect(nearestPointIndex(points, 15.1)).toBe(1)
    expect(nearestPointIndex(points, 15)).toBe(0)
    expect(nearestPointIndex(points, 41)).toBe(3)
    expect(nearestPointIndex(points, 39)).toBe(2)
  })

  it('clamps left and right of the range', () => {
    expect(nearestPointIndex(points, -100)).toBe(0)
    expect(nearestPointIndex(points, 9999)).toBe(3)
  })

  it('gives -1 for no points', () => {
    expect(nearestPointIndex([], 10)).toBe(-1)
    expect(nearestPointIndex(undefined, 10)).toBe(-1)
  })

  it('handles one point and every index of a long series', () => {
    expect(nearestPointIndex([{ x: 7 }], 100)).toBe(0)
    const many = Array.from({ length: 61 }, (_, i) => ({ x: 4 + i * 4.03 }))
    many.forEach((p, i) => expect(nearestPointIndex(many, p.x + 1.9)).toBe(i))
  })
})

describe('scrubKeyIndex', () => {
  it('maps each key', () => {
    expect(scrubKeyIndex(10, 'ArrowLeft', 30)).toBe(9)
    expect(scrubKeyIndex(10, 'ArrowDown', 30)).toBe(9)
    expect(scrubKeyIndex(10, 'ArrowRight', 30)).toBe(11)
    expect(scrubKeyIndex(10, 'ArrowUp', 30)).toBe(11)
    expect(scrubKeyIndex(10, 'PageDown', 30)).toBe(3)
    expect(scrubKeyIndex(10, 'PageUp', 30)).toBe(17)
    expect(scrubKeyIndex(10, 'Home', 30)).toBe(0)
    expect(scrubKeyIndex(10, 'End', 30)).toBe(29)
  })

  it('clamps at both ends', () => {
    expect(scrubKeyIndex(0, 'ArrowLeft', 30)).toBe(0)
    expect(scrubKeyIndex(29, 'ArrowRight', 30)).toBe(29)
    expect(scrubKeyIndex(3, 'PageDown', 30)).toBe(0)
    expect(scrubKeyIndex(25, 'PageUp', 30)).toBe(29)
  })

  it('gives null for any other key, and for an empty series', () => {
    expect(scrubKeyIndex(10, 'a', 30)).toBeNull()
    expect(scrubKeyIndex(10, 'Enter', 30)).toBeNull()
    expect(scrubKeyIndex(10, 'Tab', 30)).toBeNull()
    expect(scrubKeyIndex(10, 'Escape', 30)).toBeNull()
    expect(scrubKeyIndex(0, 'ArrowRight', 0)).toBeNull()
  })
})

describe('scrubReducer', () => {
  const ctx = { length: 25, homeIndex: 8 }
  const run = (events, state = SCRUB_IDLE) => events.reduce((s, e) => scrubReducer(s, e, ctx), state)
  const touchDown = { type: 'down', pointerType: 'touch', index: 5, x: 100 }

  it('shows at once on a mouse down', () => {
    expect(run([{ type: 'down', pointerType: 'mouse', index: 5, x: 100 }])).toEqual({ index: 5, mode: 'pointer', armed: null })
    expect(run([{ type: 'down', pointerType: 'pen', index: 6, x: 100 }])).toEqual({ index: 6, mode: 'pointer', armed: null })
  })

  it('shows on a mouse hover with no button down, and follows it', () => {
    const hover = run([{ type: 'move', pointerType: 'mouse', index: 3, x: 40 }])
    expect(hover).toEqual({ index: 3, mode: 'pointer', armed: null })
    expect(run([{ type: 'move', pointerType: 'mouse', index: 4, x: 44 }], hover)).toEqual({ index: 4, mode: 'pointer', armed: null })
    // The same day again is no change at all.
    expect(run([{ type: 'move', pointerType: 'mouse', index: 3, x: 41 }], hover)).toBe(hover)
  })

  it('keeps the hover on mouse up and clears it on leave', () => {
    const hover = run([{ type: 'down', pointerType: 'mouse', index: 5, x: 100 }])
    expect(run([{ type: 'up', pointerType: 'mouse' }], hover)).toBe(hover)
    expect(run([{ type: 'up', pointerType: 'mouse' }, { type: 'leave' }], hover)).toBe(SCRUB_IDLE)
  })

  it('shows nothing on a touch down', () => {
    const s = run([touchDown])
    expect(s.index).toBeNull()
    expect(s.mode).toBeNull()
    expect(s.armed).toEqual({ index: 5, x: 100 })
  })

  it('shows nothing while a touch has moved less than 4px', () => {
    const s = run([touchDown, { type: 'move', pointerType: 'touch', index: 6, x: 103.9 }])
    expect(s.index).toBeNull()
    expect(s.mode).toBeNull()
    // Still arming, from where the finger first landed, on the day now under it.
    expect(s.armed).toEqual({ index: 6, x: 100 })
    expect(run([{ type: 'move', pointerType: 'touch', index: 6, x: 97 }], s)).toBe(s)
  })

  it('shows once a touch has moved 4px either way', () => {
    expect(run([touchDown, { type: 'move', pointerType: 'touch', index: 6, x: 104 }])).toEqual({ index: 6, mode: 'pointer', armed: null })
    expect(run([touchDown, { type: 'move', pointerType: 'touch', index: 4, x: 96 }])).toEqual({ index: 4, mode: 'pointer', armed: null })
    // Creeping there in small steps counts from the first contact.
    expect(run([touchDown, { type: 'move', pointerType: 'touch', index: 5, x: 102 }, { type: 'move', pointerType: 'touch', index: 6, x: 104.5 }]).mode).toBe('pointer')
  })

  it('follows the finger once active', () => {
    const s = run([touchDown, { type: 'hold' }, { type: 'move', pointerType: 'touch', index: 9, x: 101 }])
    expect(s).toEqual({ index: 9, mode: 'pointer', armed: null })
  })

  it('shows on hold', () => {
    expect(run([touchDown, { type: 'hold' }])).toEqual({ index: 5, mode: 'pointer', armed: null })
    expect(run([touchDown, { type: 'move', pointerType: 'touch', index: 6, x: 102 }, { type: 'hold' }])).toEqual({ index: 6, mode: 'pointer', armed: null })
    // A hold with nothing armed (the timer outlived the touch) does nothing.
    expect(run([{ type: 'hold' }])).toBe(SCRUB_IDLE)
  })

  it('goes back to idle, the same object, when a scroll cancels before either', () => {
    expect(run([touchDown, { type: 'cancel' }])).toBe(SCRUB_IDLE)
    expect(run([touchDown, { type: 'move', pointerType: 'touch', index: 5, x: 101 }, { type: 'cancel' }])).toBe(SCRUB_IDLE)
    expect(run([{ type: 'cancel' }])).toBe(SCRUB_IDLE)
    expect(run([{ type: 'leave' }])).toBe(SCRUB_IDLE)
  })

  it('clears on touch up, and on pen up', () => {
    expect(run([touchDown, { type: 'hold' }, { type: 'up', pointerType: 'touch' }])).toBe(SCRUB_IDLE)
    expect(run([{ type: 'down', pointerType: 'pen', index: 6, x: 100 }, { type: 'up', pointerType: 'pen' }])).toBe(SCRUB_IDLE)
    expect(run([touchDown, { type: 'hold' }, { type: 'cancel' }])).toBe(SCRUB_IDLE)
  })

  it('does not hover for a touch that is not down', () => {
    expect(run([{ type: 'move', pointerType: 'touch', index: 3, x: 40 }])).toBe(SCRUB_IDLE)
  })

  it('ignores focus that is not focus-visible', () => {
    expect(run([{ type: 'focus', focusVisible: false }])).toBe(SCRUB_IDLE)
  })

  it('shows the home index on focus-visible', () => {
    expect(run([{ type: 'focus', focusVisible: true }])).toEqual({ index: 8, mode: 'key', armed: null })
  })

  it('leaves a pointer scrub alone when focus arrives', () => {
    const s = run([{ type: 'down', pointerType: 'mouse', index: 5, x: 100 }])
    expect(run([{ type: 'focus', focusVisible: true }], s)).toBe(s)
    const armed = run([touchDown])
    expect(run([{ type: 'focus', focusVisible: true }], armed)).toBe(armed)
  })

  it('moves with the arrow keys and clamps', () => {
    const focused = run([{ type: 'focus', focusVisible: true }])
    expect(run([{ type: 'key', key: 'ArrowRight' }], focused)).toEqual({ index: 9, mode: 'key', armed: null })
    expect(run([{ type: 'key', key: 'ArrowLeft' }, { type: 'key', key: 'ArrowLeft' }], focused).index).toBe(6)
    expect(run([{ type: 'key', key: 'PageUp' }], focused).index).toBe(15)
    expect(run([{ type: 'key', key: 'Home' }], focused).index).toBe(0)
    const end = run([{ type: 'key', key: 'End' }], focused)
    expect(end.index).toBe(24)
    expect(run([{ type: 'key', key: 'ArrowRight' }], end)).toBe(end)
    const home = run([{ type: 'key', key: 'Home' }], focused)
    expect(run([{ type: 'key', key: 'ArrowDown' }], home)).toBe(home)
  })

  it('starts from the home index when a key arrives with nothing shown', () => {
    expect(run([{ type: 'key', key: 'ArrowRight' }])).toEqual({ index: 9, mode: 'key', armed: null })
  })

  it('leaves the state unchanged for a key it does not know', () => {
    const focused = run([{ type: 'focus', focusVisible: true }])
    expect(run([{ type: 'key', key: 'a' }], focused)).toBe(focused)
    expect(run([{ type: 'key', key: 'Tab' }], focused)).toBe(focused)
    expect(run([{ type: 'key', key: 'Tab' }])).toBe(SCRUB_IDLE)
  })

  it('clears a keyboard scrub on Escape and on blur', () => {
    const focused = run([{ type: 'focus', focusVisible: true }, { type: 'key', key: 'ArrowRight' }])
    expect(run([{ type: 'key', key: 'Escape' }], focused)).toBe(SCRUB_IDLE)
    expect(run([{ type: 'blur' }], focused)).toBe(SCRUB_IDLE)
    // Escape with nothing to clear is not handled, so a sheet above can still take it.
    expect(run([{ type: 'key', key: 'Escape' }])).toBe(SCRUB_IDLE)
    const hover = run([{ type: 'move', pointerType: 'mouse', index: 3, x: 40 }])
    expect(run([{ type: 'key', key: 'Escape' }], hover)).toBe(hover)
    expect(run([{ type: 'blur' }], hover)).toBe(hover)
  })

  it('does not clear a keyboard scrub on a pointer leave or cancel', () => {
    const focused = run([{ type: 'focus', focusVisible: true }, { type: 'key', key: 'ArrowRight' }])
    expect(run([{ type: 'leave' }], focused)).toBe(focused)
    expect(run([{ type: 'cancel' }], focused)).toBe(focused)
    expect(run([{ type: 'move', pointerType: 'mouse', index: 2, x: 30 }], focused)).toBe(focused)
  })

  it('ends idle after a whole tap: down, up, then focus that is not visible', () => {
    const s = run([touchDown, { type: 'up', pointerType: 'touch' }, { type: 'focus', focusVisible: false }])
    expect(s).toBe(SCRUB_IDLE)
  })

  it('returns the same object for an event it does not know, or a point that does not exist', () => {
    const hover = run([{ type: 'move', pointerType: 'mouse', index: 3, x: 40 }])
    expect(scrubReducer(hover, { type: 'wheel' }, ctx)).toBe(hover)
    expect(scrubReducer(hover, null, ctx)).toBe(hover)
    expect(scrubReducer(SCRUB_IDLE, { type: 'down', pointerType: 'mouse', index: -1, x: 0 }, ctx)).toBe(SCRUB_IDLE)
    expect(scrubReducer(SCRUB_IDLE, { type: 'focus', focusVisible: true }, { length: 0, homeIndex: 0 })).toBe(SCRUB_IDLE)
  })
})

describe('layoutAxisLabels', () => {
  it('centres a label on its point and clamps it inside the width', () => {
    const out = layoutAxisLabels(
      [
        { id: 'first', x: 4, text: '10 Dec', priority: 1 },
        { id: 'mid', x: 150, text: 'Today', priority: 5 },
        { id: 'last', x: 298, text: '3 Jan', priority: 2 },
      ],
      { width: 302 },
    )
    expect(out.map((l) => l.id)).toEqual(['first', 'mid', 'last'])
    expect(out[0].left).toBe(0)
    expect(out[0].width).toBeCloseTo(6 * 7.8, 9)
    expect(out[1].left).toBeCloseTo(150 - (5 * 7.8) / 2, 9)
    expect(out[2].left).toBeCloseTo(302 - 5 * 7.8, 9)
    for (const l of out) {
      expect(l.left).toBeGreaterThanOrEqual(0)
      expect(l.left + l.width).toBeLessThanOrEqual(302)
      expect(l.visible).toBe(true)
    }
    expect(out[1].text).toBe('Today')
  })

  it('hides the lower priority of two labels that would touch', () => {
    const out = layoutAxisLabels(
      [
        { id: 'low', x: 100, text: '27 Dec', priority: 3 },
        { id: 'today', x: 120, text: 'Today', priority: 5 },
      ],
      { width: 302 },
    )
    expect(out.map((l) => [l.id, l.visible])).toEqual([['low', false], ['today', true]])
  })

  it('counts a label closer than the gap as touching', () => {
    const at = (x) => layoutAxisLabels([{ id: 'a', x: 50, text: 'aaaaa', priority: 2 }, { id: 'b', x, text: 'bbbbb', priority: 1 }], { width: 302, charWidth: 8, gap: 6 })
    // Each is 40 wide: a spans 30 to 70. b at 115 spans 95 to 135 (25 clear); at 94 it spans 74 to 114 (4 clear).
    expect(at(115)[1].visible).toBe(true)
    expect(at(96)[1].visible).toBe(true)
    expect(at(94)[1].visible).toBe(false)
  })

  it('keeps the earlier of two equal priorities, and shows everything with room', () => {
    const out = layoutAxisLabels(
      [
        { id: 'a', x: 100, text: 'aaaaa', priority: 1 },
        { id: 'b', x: 110, text: 'bbbbb', priority: 1 },
        { id: 'c', x: 250, text: 'ccccc', priority: 1 },
      ],
      { width: 302 },
    )
    expect(out.map((l) => l.visible)).toEqual([true, false, true])
    expect(layoutAxisLabels([], { width: 302 })).toEqual([])
    expect(layoutAxisLabels(undefined, { width: 302 })).toEqual([])
  })
})

describe('describeTimeSeries', () => {
  it('says the whole chart in words', () => {
    const history = [
      { date: '2026-12-15', value: 240100 },
      { date: '2026-12-16', value: 228900 },
      { date: '2026-12-17', value: 212860 },
    ]
    const forecast = exampleForecast()
    const text = describeTimeSeries({
      label: 'Liquid balance, history and forecast',
      history,
      forecast,
      low: { date: '2026-12-27', value: 55160 },
      events: EVENTS,
    })
    expect(text).toBe(
      'Liquid balance, history and forecast. From 15 Dec to 17 Dec it went from ₦240,100 to ₦212,860. ' +
        'Forecast to Sun 3 Jan: about ₦392,160 at the end. Lowest about ₦55,160 on Sun 27 Dec. ' +
        '₦420,000 expected on Sun 27 Dec. 3 dated payments are marked.',
    )
  })

  it('names the largest money-in event and counts one payment in the singular', () => {
    const text = describeTimeSeries({
      label: 'Balance',
      history: [],
      forecast: exampleForecast({ horizonDays: 3 }),
      low: null,
      events: [
        { date: '2026-12-19', amount: 6000, direction: 'in', label: 'Refund' },
        { date: '2026-12-20', amount: 90000, direction: 'in', label: 'Client' },
        DSTV,
      ],
    })
    expect(text).toBe('Balance. Forecast to Mon 21 Dec: about ₦161,160 at the end. ₦90,000 expected on Sun 20 Dec. 1 dated payment is marked.')
  })

  it('says only what there is', () => {
    expect(describeTimeSeries({ label: 'Total net worth, last 90 days', history: [], forecast: [], low: null, events: [] })).toBe('Total net worth, last 90 days.')
    expect(describeTimeSeries({ label: 'Total net worth, last 90 days', history: [{ date: '2026-12-15', value: 5 }] })).toBe('Total net worth, last 90 days.')
    expect(
      describeTimeSeries({ label: 'Total net worth, last 90 days', history: [{ date: '2026-09-20', value: 1500000 }, { date: '2026-12-17', value: 1873310.75 }] }),
    ).toBe('Total net worth, last 90 days. From 20 Sep to 17 Dec it went from ₦1,500,000 to ₦1,873,311.')
    expect(() => describeTimeSeries()).not.toThrow()
  })
})
