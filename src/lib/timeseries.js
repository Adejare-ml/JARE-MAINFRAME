/**
 * Geometry and scrub logic for the TimeSeries chart, with no React and no DOM.
 *
 * Everything is in real pixels: the component measures its own width and
 * draws into a 1:1 viewBox, so a circle is round, a 1px stroke is 1px, and
 * the x of a pointer is the x of the model. Nothing here is scaled later.
 *
 * The x axis is the calendar (a gap in the data is a gap on the page), and
 * 1px lines are put on half pixels (`snap`) so they do not blur across two
 * rows of the screen.
 *
 * The scrub is a reducer so the rules that are hard to get right by hand
 * (a finger that scrolls the page must not flash a crosshair; focus that
 * follows a tap must not fight the pointer) are plain data in, data out.
 */
import { isYmd, dayNumber, formatDay, shortDay } from './dayMath.js'
import { formatNairaCompact, formatNairaWhole } from './formatters.js'

export const TS_FULL = { height: 196, padTop: 12, padRight: 56, padBottom: 0, padLeft: 4, rail: 18 }
export const TS_COMPACT = { height: 80, padTop: 8, padRight: 6, padBottom: 6, padLeft: 6, rail: 0 }
/** Under this width the full chart has no room for its margin column of figures. */
export const TS_MARGIN_MIN_WIDTH = 240
/** A touch has to travel this far sideways, or rest for SCRUB_HOLD_MS, before it scrubs. */
export const SCRUB_SLOP_PX = 4
export const SCRUB_HOLD_MS = 120

const NARROW_PAD_RIGHT = 6
/** A margin figure's line box sits on top of its rule, so a rule needs this much plot above it. */
const TICK_HEADROOM_PX = 18
const RAIL_OFFSET_PX = 9

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/**
 * The pads to draw with. A full chart narrower than 240px gives up its margin
 * column (`margin: false`) and the 56px that held it.
 * @param {'full'|'compact'} variant
 * @param {number} width
 */
export function layoutFor(variant, width) {
  if (variant === 'compact') return { ...TS_COMPACT, margin: false }
  if (finite(width) && width < TS_MARGIN_MIN_WIDTH) return { ...TS_FULL, padRight: NARROW_PAD_RIGHT, margin: false }
  return { ...TS_FULL, margin: true }
}

/** The centre of the pixel `v` falls in: where a 1px line has to sit to stay 1px. */
export function snap(v) {
  return Math.floor(v) + 0.5
}

/**
 * The value range to draw: the data's own range with a little air, a flat
 * series centred, and a floor of zero when the data comes close to it (a
 * balance drawn from 8,000 to 200,000 should stand on zero, not float).
 * @returns {{min: number, max: number}}
 */
export function valueDomain(values) {
  let lo = Infinity
  let hi = -Infinity
  for (const v of Array.isArray(values) ? values : []) {
    if (!finite(v)) continue
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  if (lo > hi) return { min: 0, max: 1 }
  if (lo === hi) {
    const pad = Math.max(1, Math.abs(lo) * 0.05)
    return { min: lo - pad, max: hi + pad }
  }
  const pad = (hi - lo) * 0.06
  // Read on the data, not on the padded range, so padding alone never takes
  // an all-positive series below zero.
  const min = lo > 0 && lo / hi < 0.25 ? 0 : lo - pad
  return { min, max: hi + pad }
}

const NICE_STEPS = [1, 2, 5]

function multiplesWithin(min, max, step) {
  const first = Math.ceil(min / step - 1e-9)
  const last = Math.floor(max / step + 1e-9)
  const out = []
  for (let k = first; k <= last && out.length < 64; k++) out.push(k === 0 ? 0 : Number((k * step).toPrecision(12)))
  return out
}

/**
 * Round figures inside [min, max], ascending: multiples of 1, 2 or 5 times a
 * power of ten, two to four of them, as near to `target` as the range allows.
 * Zero is always one of them when the range crosses it.
 */
export function niceTicks(min, max, target = 3) {
  if (!finite(min) || !finite(max) || max < min) return []
  if (max === min) return [min]
  const range = max - min
  let best = null
  let over = null
  // Start a decade below the range: at least ten ticks, so the walk up
  // passes every usable step.
  for (let exp = Math.floor(Math.log10(range)) - 1, guard = 0; guard < 6; exp++, guard++) {
    for (const m of NICE_STEPS) {
      const step = Number((m * 10 ** exp).toPrecision(12))
      const ticks = multiplesWithin(min, max, step)
      if (ticks.length > 4) over = ticks
      else if (ticks.length >= 2) {
        if (!best || Math.abs(ticks.length - target) < Math.abs(best.length - target)) best = ticks
      } else if (best || over) {
        return best || trim(over)
      }
    }
  }
  return best || (over ? trim(over) : [])
}

/**
 * Between a step of 2 and a step of 5 a range can hold five of one and one of
 * the other. Then the finer five lose an end, never zero.
 */
function trim(ticks) {
  const out = ticks.slice()
  while (out.length > 4) {
    if (out[out.length - 1] === 0) out.shift()
    else out.pop()
  }
  return out
}

/** A margin figure: '₦150K', '₦1.5M', '−₦50K'. */
export function formatTick(value) {
  return formatNairaCompact(value)
}

function readSeries(list) {
  const byDate = new Map()
  for (const row of Array.isArray(list) ? list : []) {
    if (!row || typeof row !== 'object' || !isYmd(row.date) || !finite(row.value)) continue
    byDate.set(row.date, row)
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

/**
 * The lowest and highest recorded values, each with the date it fell on
 * (the earliest, when a value repeats). null with nothing to read.
 * @returns {{min: {date, value}, max: {date, value}}|null}
 */
export function historyExtremes(history) {
  const rows = readSeries(history)
  if (rows.length === 0) return null
  let min = rows[0]
  let max = rows[0]
  for (const row of rows) {
    if (row.value < min.value) min = row
    if (row.value > max.value) max = row
  }
  return { min: { date: min.date, value: min.value }, max: { date: max.date, value: max.value } }
}

const coord = (n) => n.toFixed(1)
const at = (x, y) => `${coord(x)},${coord(y)}`

/** Path commands, joined by spaces. A line to where the pen already is draws nothing and is left out. */
function pathWriter() {
  const parts = []
  let pen = null
  return {
    move(x, y) {
      pen = at(x, y)
      parts.push(`M${pen}`)
    },
    line(x, y) {
      const next = at(x, y)
      if (next === pen) return
      pen = next
      parts.push(`L${pen}`)
    },
    close() {
      parts.push('Z')
    },
    get length() {
      return parts.length
    },
    toString() {
      return parts.join(' ')
    },
  }
}

function emptySeries(width, height, plot) {
  return {
    width,
    height,
    plot,
    domain: { from: null, to: null, min: 0, max: 1 },
    historyPath: '',
    forecastPath: '',
    bandPath: '',
    bandUpperPath: '',
    bandLowerPath: '',
    points: [],
    anchor: null,
    todayX: null,
    zeroY: null,
    railY: snap(plot.y1 + RAIL_OFFSET_PX),
    eventTicks: [],
    lowMark: null,
    yTicks: [],
    extremes: null,
  }
}

/**
 * Everything the chart draws, in pixels.
 *
 * `forecast[0]` is today. Its `start` is the balance on record now, which is
 * where the solid line of history ends and the dashed forecast begins (the
 * anchor); its `value` is where today is expected to close.
 *
 * @param {{history?: Array<{date, value}>,
 *   forecast?: Array<{date, value, pre?, trough?, low?, high?, start?, inflow?, outflow?}>,
 *   events?: Array<{date, amount, direction: 'in'|'out', label}>, low?: {date, value}|null,
 *   width: number, height: number, padTop: number, padRight: number, padBottom: number, padLeft: number,
 *   rail: number, margin?: boolean}} input
 * @returns {{width, height, plot: {x0, x1, y0, y1}, domain: {from, to, min, max}, historyPath: string,
 *   forecastPath: string, bandPath: string, bandUpperPath: string, bandLowerPath: string,
 *   points: Array<{date, x, y, value, segment: 'history'|'today'|'forecast', low, high, pre, trough, close, inflow, outflow, events}>,
 *   anchor: {date, x, y, value}|null, todayX: number|null, zeroY: number|null, railY: number,
 *   eventTicks: Array<{date, x, direction, amount, count, labels}>,
 *   lowMark: {x, y, date, value, onToday}|null, yTicks: Array<{value, y, text}>,
 *   extremes: {min: {date, value, x, y}, max: {date, value, x, y}}|null}}
 */
export function buildTimeSeries({
  history = [],
  forecast = [],
  events = [],
  low = null,
  width,
  height,
  padTop = 0,
  padRight = 0,
  padBottom = 0,
  padLeft = 0,
  rail = 0,
} = {}) {
  const w = finite(width) ? width : 0
  const h = finite(height) ? height : 0
  const num = (v) => (finite(v) ? v : 0)
  const plot = { x0: num(padLeft), x1: w - num(padRight), y0: num(padTop), y1: h - num(padBottom) - num(rail) }
  try {
    return build({ history, forecast, events, low, width: w, height: h, plot })
  } catch {
    return emptySeries(w, h, plot)
  }
}

function build({ history, forecast, events, low, width, height, plot }) {
  const days = readSeries(forecast).map((d) => {
    const pre = finite(d.pre) ? d.pre : d.value
    const trough = finite(d.trough) ? d.trough : d.value
    // The band is the spread either side of the line; `high - value` is that spread.
    const spread = finite(d.high) && finite(d.low) && d.high > d.low ? Math.max(0, d.high - d.value) : 0
    return { row: d, date: d.date, value: d.value, pre, trough, spread }
  })
  const hasForecast = days.length > 0
  // Today belongs to the forecast: a recorded close for it would be a second point on one date.
  const past = readSeries(history).filter((p) => !hasForecast || p.date < days[0].date)
  if (past.length === 0 && !hasForecast) return emptySeries(width, height, plot)

  const from = past.length ? past[0].date : days[0].date
  const to = hasForecast ? days[days.length - 1].date : past[past.length - 1].date
  const fromDay = dayNumber(from)
  const span = dayNumber(to) - fromDay
  const xOf = (date) => (span > 0 ? plot.x0 + ((dayNumber(date) - fromDay) / span) * (plot.x1 - plot.x0) : (plot.x0 + plot.x1) / 2)

  const first = hasForecast ? days[0].row : null
  const anchorValue = hasForecast ? (finite(first.start) ? first.start : finite(first.pre) ? first.pre : first.value) : null
  const lowValid = low && typeof low === 'object' && isYmd(low.date) && finite(low.value)

  const values = past.map((p) => p.value)
  for (const d of days) {
    values.push(d.pre, d.trough, d.value, d.pre + d.spread, d.pre - d.spread, d.value + d.spread, d.value - d.spread)
    if (finite(d.row.low)) values.push(d.row.low)
    if (finite(d.row.high)) values.push(d.row.high)
  }
  if (hasForecast) values.push(anchorValue)
  if (lowValid) values.push(low.value)
  const { min, max } = valueDomain(values)
  const yOf = (v) => plot.y1 - ((v - min) / (max - min)) * (plot.y1 - plot.y0)

  const eventList = (Array.isArray(events) ? events : []).filter((e) => e && typeof e === 'object' && isYmd(e.date))
  const eventsByDate = new Map()
  for (const e of eventList) {
    if (!eventsByDate.has(e.date)) eventsByDate.set(e.date, [])
    eventsByDate.get(e.date).push(e)
  }
  const eventsOn = (date) => eventsByDate.get(date) || []

  const points = past.map((p) => ({
    date: p.date,
    x: xOf(p.date),
    y: yOf(p.value),
    value: p.value,
    segment: 'history',
    low: null,
    high: null,
    pre: null,
    trough: null,
    close: null,
    inflow: 0,
    outflow: 0,
    events: eventsOn(p.date),
  }))
  days.forEach((d, i) => {
    // Today shows what is on record; every later day shows its expected close.
    const value = i === 0 ? anchorValue : d.value
    points.push({
      date: d.date,
      x: xOf(d.date),
      y: yOf(value),
      value,
      segment: i === 0 ? 'today' : 'forecast',
      low: finite(d.row.low) ? d.row.low : null,
      high: finite(d.row.high) ? d.row.high : null,
      pre: d.pre,
      trough: d.trough,
      close: d.value,
      inflow: num0(d.row.inflow),
      outflow: num0(d.row.outflow),
      events: eventsOn(d.date),
    })
  })

  const lastPast = past.length ? points[past.length - 1] : null
  const anchor = hasForecast
    ? { date: days[0].date, x: xOf(days[0].date), y: yOf(anchorValue), value: anchorValue }
    : { date: lastPast.date, x: lastPast.x, y: lastPast.y, value: lastPast.value }

  const historyLine = pathWriter()
  if (past.length) {
    historyLine.move(points[0].x, points[0].y)
    for (let i = 1; i < past.length; i++) historyLine.line(points[i].x, points[i].y)
    if (hasForecast) historyLine.line(anchor.x, anchor.y)
  }

  const forecastLine = pathWriter()
  if (hasForecast) {
    forecastLine.move(anchor.x, anchor.y)
    days.forEach((d, i) => {
      const x = xOf(d.date)
      if (i > 0) forecastLine.line(x, yOf(d.pre))
      // The values the line passes through at this x, top of the day to its close.
      const run = []
      for (const v of i === 0 ? [anchorValue, d.pre, d.trough, d.value] : [d.pre, d.trough, d.value]) {
        if (run.length === 0 || run[run.length - 1] !== v) run.push(v)
      }
      if (run.length < 2) return
      const down = run.every((v, k) => k === 0 || v < run[k - 1])
      const up = run.every((v, k) => k === 0 || v > run[k - 1])
      if (down || up) {
        for (let k = 1; k < run.length; k++) forecastLine.line(x, yOf(run[k]))
        return
      }
      // Out and back in on one day. Following the money would lay a dashed
      // stroke over itself out of phase, so the vertical is drawn once, end
      // to end, and the pen is lifted to the close.
      forecastLine.move(x, yOf(Math.min(...run)))
      forecastLine.line(x, yOf(Math.max(...run)))
      forecastLine.move(x, yOf(d.value))
    })
  }

  let bandPath = ''
  let bandUpperPath = ''
  let bandLowerPath = ''
  if (days.filter((d) => d.spread > 0).length >= 2) {
    const upper = []
    const lower = []
    for (const d of days) {
      const x = xOf(d.date)
      upper.push([x, yOf(d.pre + d.spread)])
      lower.push([x, yOf(d.pre - d.spread)])
      if (d.value !== d.pre) {
        upper.push([x, yOf(d.value + d.spread)])
        lower.push([x, yOf(d.value - d.spread)])
      }
    }
    lower.reverse()
    const fill = pathWriter()
    const top = pathWriter()
    const bottom = pathWriter()
    upper.forEach(([x, y], i) => {
      if (i === 0) {
        fill.move(x, y)
        top.move(x, y)
      } else {
        fill.line(x, y)
        top.line(x, y)
      }
    })
    lower.forEach(([x, y], i) => {
      fill.line(x, y)
      if (i === 0) bottom.move(x, y)
      else bottom.line(x, y)
    })
    fill.close()
    bandPath = fill.toString()
    bandUpperPath = top.toString()
    bandLowerPath = bottom.toString()
  }

  const groups = new Map()
  for (const e of eventList) {
    if ((e.direction !== 'in' && e.direction !== 'out') || !finite(e.amount) || e.date < from || e.date > to) continue
    const key = `${e.date}|${e.direction}`
    if (!groups.has(key)) groups.set(key, { date: e.date, x: snap(xOf(e.date)), direction: e.direction, amount: 0, count: 0, labels: [] })
    const g = groups.get(key)
    g.amount += e.amount
    g.count += 1
    g.labels.push(e.label)
  }
  const eventTicks = [...groups.values()].sort((a, b) =>
    a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.direction === b.direction ? 0 : a.direction === 'in' ? -1 : 1,
  )

  const lowMark =
    lowValid && low.date >= from && low.date <= to
      ? { x: xOf(low.date), y: yOf(low.value), date: low.date, value: low.value, onToday: hasForecast && low.date === days[0].date }
      : null

  const yTicks = niceTicks(min, max)
    .map((value) => ({ value, y: snap(yOf(value)), text: formatTick(value) }))
    .filter((t) => t.y >= plot.y0 + TICK_HEADROOM_PX)

  const ends = historyExtremes(past)
  const place = (e) => ({ date: e.date, value: e.value, x: xOf(e.date), y: yOf(e.value) })

  return {
    width,
    height,
    plot,
    domain: { from, to, min, max },
    historyPath: historyLine.toString(),
    forecastPath: forecastLine.toString(),
    bandPath,
    bandUpperPath,
    bandLowerPath,
    points,
    anchor,
    todayX: hasForecast ? snap(anchor.x) : null,
    zeroY: min <= 0 && max >= 0 ? snap(yOf(0)) : null,
    railY: snap(plot.y1 + RAIL_OFFSET_PX),
    eventTicks,
    lowMark,
    yTicks,
    extremes: ends ? { min: place(ends.min), max: place(ends.max) } : null,
  }
}

function num0(v) {
  return finite(v) ? v : 0
}

/**
 * The index of the point whose x is nearest to `x` (the earlier one when two
 * are equally near). Clamped to the ends; -1 with no points. Points must be
 * ascending by x, as buildTimeSeries returns them.
 */
export function nearestPointIndex(points, x) {
  const n = Array.isArray(points) ? points.length : 0
  if (n === 0) return -1
  let lo = 0
  let hi = n - 1
  // The first point at or to the right of x.
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (points[mid].x < x) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && x - points[lo - 1].x <= points[lo].x - x) return lo - 1
  return lo
}

const KEY_STEPS = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -7, PageUp: 7 }

/**
 * Where a key takes the scrub from `index`: a day with the arrows, a week
 * with Page Up and Page Down, the ends with Home and End. Clamped; null for
 * any key the chart does not use.
 */
export function scrubKeyIndex(index, key, length) {
  if (!(length > 0)) return null
  const last = length - 1
  if (key === 'Home') return 0
  if (key === 'End') return last
  if (!Object.hasOwn(KEY_STEPS, key)) return null
  const fromIndex = finite(index) ? index : 0
  return Math.min(last, Math.max(0, fromIndex + KEY_STEPS[key]))
}

export const SCRUB_IDLE = { index: null, mode: null, armed: null }

const validIndex = (i, length) => Number.isInteger(i) && i >= 0 && (!(length >= 0) || i < length)

/**
 * The scrub's whole behaviour as a pure step.
 *
 * state: `{index, mode: null|'pointer'|'key', armed: null|{index, x}}`.
 * `index` is the point shown (null: nothing shown). A touch that has only
 * just landed is `armed`: it shows nothing until it has moved SCRUB_SLOP_PX
 * sideways or rested for SCRUB_HOLD_MS (the component sends `hold`), so a
 * finger that is scrolling the page (the browser sends `cancel`) or tapping
 * never flashes a crosshair.
 *
 * Returns the very same object when nothing changes, so the caller can tell
 * by identity.
 *
 * @param {{index: number|null, mode: null|'pointer'|'key', armed: null|{index: number, x: number}}} state
 * @param {{type: 'down'|'move'|'hold'|'up'|'cancel'|'leave'|'focus'|'blur'|'key', pointerType?: string,
 *   index?: number, x?: number, focusVisible?: boolean, key?: string}} event
 * @param {{length: number, homeIndex: number}} ctx
 */
export function scrubReducer(state, event, { length = 0, homeIndex = 0 } = {}) {
  if (!state || !event) return state
  const idle = () => (state.index === null && state.mode === null && state.armed === null ? state : SCRUB_IDLE)
  const show = (index) =>
    state.index === index && state.mode === 'pointer' && state.armed === null ? state : { index, mode: 'pointer', armed: null }
  const disarm = () => (state.armed === null ? state : { ...state, armed: null })
  const keyboard = state.mode === 'key'

  switch (event.type) {
    case 'down': {
      if (!validIndex(event.index, length)) return state
      if (event.pointerType !== 'touch') return show(event.index)
      return { index: keyboard ? state.index : null, mode: keyboard ? 'key' : null, armed: { index: event.index, x: event.x } }
    }
    case 'move': {
      if (!validIndex(event.index, length)) return state
      if (state.armed) {
        if (Math.abs(event.x - state.armed.x) >= SCRUB_SLOP_PX) return show(event.index)
        if (state.armed.index === event.index) return state
        return { ...state, armed: { index: event.index, x: state.armed.x } }
      }
      if (state.mode === 'pointer') return show(event.index)
      if (state.mode === null && event.pointerType === 'mouse') return show(event.index)
      return state
    }
    case 'hold':
      return state.armed ? show(state.armed.index) : state
    case 'up':
      if (event.pointerType === 'mouse') return state
      return keyboard ? disarm() : idle()
    case 'cancel':
    case 'leave':
      return keyboard ? disarm() : idle()
    case 'focus': {
      if (!event.focusVisible || state.mode !== null || state.armed !== null) return state
      if (!validIndex(homeIndex, length) || length === 0) return state
      return { index: homeIndex, mode: 'key', armed: null }
    }
    case 'blur':
      return keyboard ? idle() : state
    case 'key': {
      if (event.key === 'Escape') return keyboard ? SCRUB_IDLE : state
      const next = scrubKeyIndex(state.index ?? homeIndex, event.key, length)
      if (next === null) return state
      if (keyboard && state.index === next && state.armed === null) return state
      return { index: next, mode: 'key', armed: null }
    }
    default:
      return state
  }
}

/**
 * Where each label under the axis goes, and whether it fits.
 *
 * A label is centred on its point and pushed back inside the strip when it
 * would hang off an end. They are placed in order of priority (the earlier
 * of two equals first); one that would come closer than `gap` to a label
 * already placed is hidden. The answer keeps the order it was asked in.
 *
 * @param {Array<{id: string, x: number, text: string, priority: number}>} labels
 * @param {{width: number, charWidth?: number, gap?: number}} box - charWidth: the mono data step is 7.8px a character
 * @returns {Array<{id, x, text, priority, left: number, width: number, visible: boolean}>}
 */
export function layoutAxisLabels(labels, { width, charWidth = 7.8, gap = 6 } = {}) {
  const list = (Array.isArray(labels) ? labels : []).map((label, order) => {
    const size = String(label.text ?? '').length * charWidth
    const left = Math.max(0, Math.min(label.x - size / 2, width - size))
    return { ...label, left, width: size, visible: false, order }
  })
  const placed = []
  const byPriority = list.slice().sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.order - b.order)
  for (const label of byPriority) {
    const clear = placed.every((p) => label.left - (p.left + p.width) >= gap || p.left - (label.left + label.width) >= gap)
    if (!clear) continue
    label.visible = true
    placed.push(label)
  }
  return list.map(({ order: _order, ...label }) => label)
}

/**
 * The chart in words, for the figure's caption: what a screen reader gets in
 * place of the picture.
 * @param {{label: string, history?: Array<{date, value}>, forecast?: Array<{date, value}>, low?: {date, value}|null,
 *   events?: Array<{date, amount, direction}>}} input
 */
export function describeTimeSeries({ label, history = [], forecast = [], low = null, events = [] } = {}) {
  const out = [`${label}.`]
  const past = readSeries(history)
  if (past.length >= 2) {
    const a = past[0]
    const b = past[past.length - 1]
    out.push(`From ${shortDay(a.date)} to ${shortDay(b.date)} it went from ${formatNairaWhole(a.value)} to ${formatNairaWhole(b.value)}.`)
  }
  const days = readSeries(forecast)
  if (days.length) {
    const end = days[days.length - 1]
    out.push(`Forecast to ${formatDay(end.date)}: about ${formatNairaWhole(end.value)} at the end.`)
  }
  if (low && typeof low === 'object' && isYmd(low.date) && finite(low.value)) {
    out.push(`Lowest about ${formatNairaWhole(low.value)} on ${formatDay(low.date)}.`)
  }
  const dated = (Array.isArray(events) ? events : []).filter((e) => e && typeof e === 'object' && isYmd(e.date) && finite(e.amount))
  let arrival = null
  for (const e of dated) {
    if (e.direction === 'in' && (!arrival || e.amount > arrival.amount)) arrival = e
  }
  if (arrival) out.push(`${formatNairaWhole(arrival.amount)} expected on ${formatDay(arrival.date)}.`)
  const payments = dated.filter((e) => e.direction === 'out').length
  if (payments === 1) out.push('1 dated payment is marked.')
  else if (payments > 1) out.push(`${payments} dated payments are marked.`)
  return out.join(' ')
}
