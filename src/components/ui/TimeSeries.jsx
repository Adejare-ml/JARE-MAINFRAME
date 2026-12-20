import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  SCRUB_HOLD_MS,
  SCRUB_IDLE,
  buildTimeSeries,
  describeTimeSeries,
  layoutAxisLabels,
  layoutFor,
  nearestPointIndex,
  scrubReducer,
  snap,
} from '../../lib/timeseries'
import { formatDay, shortDay } from '../../lib/dayMath'
import { formatNairaWhole } from '../../lib/formatters'

/** The strip of dates under the plot. */
const AXIS_STRIP_PX = 20
/** A margin figure's line box (the body-sm step is 13/18). */
const MARGIN_LINE_PX = 18
const EMPTY = Object.freeze([])
const SEGMENT_WORDS = { history: 'Closing balance', today: 'Now', forecast: 'Forecast' }
const RING_STROKE = { default: 'var(--color-foreground)', warn: 'var(--color-warn)', danger: 'var(--color-danger)' }

/** What a screen reader says for the day under the scrub. */
function valueText(point) {
  if (!point) return undefined
  const n = point.events.length
  const payments = n > 0 ? `, ${n} dated payment${n === 1 ? '' : 's'}` : ''
  return `${SEGMENT_WORDS[point.segment]}, ${formatDay(point.date)}, ${formatNairaWhole(point.value)}${payments}`
}

/** Where the scrub rests: today when there is a forecast, else the last close. */
function homeIndexOf(points) {
  const today = points.findIndex((p) => p.segment === 'today')
  return today >= 0 ? today : points.length - 1
}

/** The crosshair is written straight to the DOM: under the finger in the same event, no render in between. */
function writeCrosshair(group, dot, point) {
  if (!group) return
  if (!point) {
    group.setAttribute('visibility', 'hidden')
    return
  }
  group.setAttribute('transform', `translate(${snap(point.x)} 0)`)
  if (dot) dot.setAttribute('cy', String(point.y))
  group.setAttribute('visibility', 'visible')
}

function writeValue(control, index, point) {
  if (!control || !point) return
  control.setAttribute('aria-valuenow', String(index))
  control.setAttribute('aria-valuetext', valueText(point))
}

/**
 * A balance over time, hand-rolled in SVG: recorded history in solid ink, a
 * forecast in dashed pencil with its usual range, cliffs where dated payments
 * land, a rail of ticks for those payments, a ring on the low point and a
 * ruled margin of figures. `variant="compact"` is the plain trend line.
 *
 * Drawn 1:1 in real pixels at its own measured width (never
 * `preserveAspectRatio`), so circles are round and 1px is 1px. Every piece of
 * text is HTML laid over the drawing, so the type steps, the 12px floor and
 * zen mode all apply. Colours are tokens. Nothing animates.
 *
 * With `onScrub` it is a slider: hover, drag (4px sideways or a short press;
 * a vertical scroll that starts on it never shows anything), or focus and the
 * arrow keys. It holds no scrub state of its own and is memoised, so a parent
 * that re-renders on every scrub step does not redraw it as long as the
 * props it passes keep their identity.
 *
 * @param {object} props
 * @param {string} props.label - the chart's accessible name (required)
 * @param {Array<{date: string, value: number}>} [props.history] - closing balances, ascending
 * @param {Array<{date, value, pre, trough, low, high, start, inflow, outflow}>} [props.forecast] - forecast[0] is today; start is the balance now
 * @param {Array<{date, amount, direction: 'in'|'out', label}>} [props.events]
 * @param {{date: string, value: number, tone?: 'default'|'warn'|'danger'}} [props.low] - ringed; say the tone in words nearby
 * @param {Array<{date: string, text: string, priority: number}>} [props.axisLabels] - extra labels under true points
 * @param {'full'|'compact'} [props.variant]
 * @param {(point: object|null) => void} [props.onScrub] - absent means not interactive
 * @param {number} [props.width] - skips measuring (tests, the Kit)
 */
function TimeSeries({ label, history = EMPTY, forecast = EMPTY, events = EMPTY, low = null, axisLabels = EMPTY, variant = 'full', onScrub, width }) {
  const full = variant !== 'compact'
  const wrapRef = useRef(null)
  const crossRef = useRef(null)
  const dotRef = useRef(null)
  const scrub = useRef(SCRUB_IDLE)
  const holdTimer = useRef(null)
  const leftEdge = useRef(0)
  const onScrubRef = useRef(onScrub)
  const [measured, setMeasured] = useState(width ?? 0)
  const w = width ?? measured

  useLayoutEffect(() => {
    if (width != null) return undefined
    const el = wrapRef.current
    if (!el) return undefined
    const read = () => setMeasured(Math.floor(el.getBoundingClientRect().width))
    read()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [width])

  // The compact line is history only.
  const shownForecast = full ? forecast : EMPTY
  const shownEvents = full ? events : EMPTY
  const shownLow = full ? low : null

  const layout = layoutFor(full ? 'full' : 'compact', w)
  const ts = useMemo(
    () => (w > 0 ? buildTimeSeries({ history, forecast: shownForecast, events: shownEvents, low: shownLow, width: w, ...layoutFor(full ? 'full' : 'compact', w) }) : null),
    [history, shownForecast, shownEvents, shownLow, w, full],
  )
  const caption = useMemo(
    () => describeTimeSeries({ label, history, forecast: shownForecast, low: shownLow, events: shownEvents }),
    [label, history, shownForecast, shownLow, shownEvents],
  )
  const labels = useMemo(() => {
    if (!ts || ts.points.length === 0) return EMPTY
    const byDate = new Map(ts.points.map((p) => [p.date, p]))
    const wanted = []
    const add = (id, date, text, priority) => {
      const point = byDate.get(date)
      if (point && text) wanted.push({ id, x: point.x, text: String(text), priority })
    }
    const first = ts.points[0]
    const last = ts.points[ts.points.length - 1]
    add('first', first.date, shortDay(first.date), 1)
    if (ts.todayX !== null) add('today', ts.anchor.date, 'Today', 5)
    add('last', last.date, shortDay(last.date), 2)
    if (ts.lowMark) add('low', ts.lowMark.date, shortDay(ts.lowMark.date), 3)
    if (full) (Array.isArray(axisLabels) ? axisLabels : []).forEach((a, i) => a && add(`extra-${i}`, a.date, a.text, a.priority ?? 0))
    return layoutAxisLabels(wanted, { width: ts.width })
      .filter((l) => l.visible)
      .sort((a, b) => a.left - b.left)
  }, [ts, axisLabels, full])

  const points = ts ? ts.points : EMPTY
  const interactive = full && typeof onScrub === 'function' && points.length > 0
  const homeIndex = homeIndexOf(points)

  useEffect(() => {
    onScrubRef.current = onScrub
  })

  // New data under a live scrub: the day it pointed at may have moved or gone, so it lets go.
  useEffect(() => {
    const was = scrub.current
    scrub.current = SCRUB_IDLE
    clearTimeout(holdTimer.current)
    writeCrosshair(crossRef.current, dotRef.current, null)
    if (ts && ts.points.length) {
      const home = homeIndexOf(ts.points)
      if (wrapRef.current?.hasAttribute('aria-valuenow')) writeValue(wrapRef.current, home, ts.points[home])
    }
    if (was.index !== null) onScrubRef.current?.(null)
    return () => clearTimeout(holdTimer.current)
  }, [ts])

  function dispatch(event) {
    const prev = scrub.current
    const next = scrubReducer(prev, event, { length: points.length, homeIndex })
    if (next === prev) return false
    scrub.current = next
    if (next.index !== prev.index) {
      const point = next.index === null ? null : points[next.index]
      writeCrosshair(crossRef.current, dotRef.current, point)
      writeValue(wrapRef.current, next.index ?? homeIndex, point ?? points[homeIndex])
      onScrub(point)
    }
    return true
  }

  const indexAt = (event) => nearestPointIndex(points, event.clientX - leftEdge.current)
  const readEdge = (event) => {
    leftEdge.current = event.currentTarget.getBoundingClientRect().left
  }
  const stopHold = () => clearTimeout(holdTimer.current)

  const control = interactive
    ? {
        role: 'slider',
        tabIndex: 0,
        'aria-label': label,
        'aria-valuemin': 0,
        'aria-valuemax': points.length - 1,
        // The home point, from props only: React then never writes over what a scrub wrote.
        'aria-valuenow': homeIndex,
        'aria-valuetext': valueText(points[homeIndex]),
        'data-timeseries-plot': '',
        onPointerEnter: readEdge,
        onPointerDown: (event) => {
          readEdge(event)
          event.currentTarget.setPointerCapture?.(event.pointerId)
          stopHold()
          if (event.pointerType === 'touch') holdTimer.current = setTimeout(() => dispatch({ type: 'hold' }), SCRUB_HOLD_MS)
          dispatch({ type: 'down', pointerType: event.pointerType, index: indexAt(event), x: event.clientX - leftEdge.current })
        },
        onPointerMove: (event) => {
          dispatch({ type: 'move', pointerType: event.pointerType, index: indexAt(event), x: event.clientX - leftEdge.current })
        },
        onPointerUp: (event) => {
          stopHold()
          dispatch({ type: 'up', pointerType: event.pointerType })
        },
        onPointerCancel: () => {
          stopHold()
          dispatch({ type: 'cancel' })
        },
        onLostPointerCapture: stopHold,
        onPointerLeave: () => dispatch({ type: 'leave' }),
        onFocus: (event) => {
          let focusVisible = false
          try {
            focusVisible = event.currentTarget.matches(':focus-visible')
          } catch {
            focusVisible = false
          }
          dispatch({ type: 'focus', focusVisible })
        },
        onBlur: () => dispatch({ type: 'blur' }),
        onKeyDown: (event) => {
          if (dispatch({ type: 'key', key: event.key })) event.preventDefault()
        },
      }
    : {}

  const railBottom = ts ? ts.plot.y1 + layout.rail : 0
  const drawAnchor = ts && ts.anchor && !(ts.lowMark && ts.lowMark.onToday)

  return (
    <figure className="relative">
      <figcaption className="sr-only">{caption}</figcaption>
      <div ref={wrapRef} className={interactive ? 'touch-pan-y select-none' : undefined} {...control}>
        {!ts ? (
          <div style={{ height: layout.height + AXIS_STRIP_PX }} />
        ) : (
          <div aria-hidden="true">
            <div className="relative" style={{ height: ts.height }}>
              <svg width={ts.width} height={ts.height} viewBox={`0 0 ${ts.width} ${ts.height}`} aria-hidden="true" focusable="false" className="block">
                {full && ts.bandPath && (
                  <>
                    <path d={ts.bandPath} fill="var(--color-surface-2)" stroke="none" />
                    <path d={ts.bandUpperPath} fill="none" stroke="var(--color-border)" strokeWidth="1" />
                    <path d={ts.bandLowerPath} fill="none" stroke="var(--color-border)" strokeWidth="1" />
                  </>
                )}
                {full &&
                  ts.yTicks
                    .filter((t) => !(t.value === 0 && ts.zeroY !== null))
                    .map((t) => (
                      <line key={t.value} x1={ts.plot.x0} x2={ts.width - 4} y1={t.y} y2={t.y} stroke="var(--color-border)" strokeWidth="1" strokeDasharray="1 3" shapeRendering="crispEdges" />
                    ))}
                {full && ts.zeroY !== null && (
                  <line x1={ts.plot.x0} x2={ts.width - 4} y1={ts.zeroY} y2={ts.zeroY} stroke="var(--color-border-strong)" strokeWidth="1" shapeRendering="crispEdges" />
                )}
                {full && ts.todayX !== null && (
                  <line x1={ts.todayX} x2={ts.todayX} y1={ts.plot.y0} y2={railBottom} stroke="var(--color-border)" strokeWidth="1" shapeRendering="crispEdges" />
                )}
                {ts.historyPath && (
                  <path d={ts.historyPath} fill="none" stroke="var(--color-foreground)" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
                )}
                {full && ts.forecastPath && (
                  <path d={ts.forecastPath} fill="none" stroke="var(--color-muted)" strokeWidth="1.5" strokeDasharray="5 4" strokeLinecap="butt" />
                )}
                {full && layout.rail > 0 && ts.points.length > 0 && (
                  <>
                    <line x1={ts.plot.x0} x2={ts.plot.x1} y1={ts.railY} y2={ts.railY} stroke="var(--color-border)" strokeWidth="1" shapeRendering="crispEdges" />
                    {ts.eventTicks.map((t) => (
                      <rect
                        key={`${t.date}${t.direction}`}
                        x={t.x - 1}
                        y={t.direction === 'in' ? ts.railY - 0.5 - 7 : ts.railY + 0.5}
                        width="2"
                        height="7"
                        fill={t.direction === 'in' ? 'var(--color-accent)' : 'var(--color-foreground)'}
                        shapeRendering="crispEdges"
                      />
                    ))}
                  </>
                )}
                {!full && ts.extremes && (
                  <>
                    <circle data-ts-extreme="min" cx={ts.extremes.min.x} cy={ts.extremes.min.y} r="3" fill="var(--color-card)" stroke="var(--color-muted)" strokeWidth="1.5" />
                    <circle data-ts-extreme="max" cx={ts.extremes.max.x} cy={ts.extremes.max.y} r="3" fill="var(--color-card)" stroke="var(--color-muted)" strokeWidth="1.5" />
                  </>
                )}
                {drawAnchor && (
                  <circle data-ts-anchor="" cx={ts.anchor.x} cy={ts.anchor.y} r="3.5" fill="var(--color-foreground)" stroke="var(--color-card)" strokeWidth="2" />
                )}
                {full && ts.lowMark && (
                  <circle data-ts-low="" cx={ts.lowMark.x} cy={ts.lowMark.y} r="4.5" fill="var(--color-card)" stroke={RING_STROKE[shownLow?.tone] || RING_STROKE.default} strokeWidth="1.75" />
                )}
                {interactive && (
                  <g ref={crossRef} data-ts-crosshair="" visibility="hidden">
                    <line x1="0" x2="0" y1={ts.plot.y0} y2={railBottom} stroke="var(--color-foreground)" strokeWidth="1" shapeRendering="crispEdges" />
                    <circle ref={dotRef} cx="0" cy={ts.plot.y0} r="4" fill="var(--color-foreground)" stroke="var(--color-card)" strokeWidth="2" />
                  </g>
                )}
              </svg>
              {full &&
                layout.margin &&
                ts.yTicks.map((t) => (
                  <span
                    key={t.value}
                    className="absolute money font-sans font-medium text-body-sm text-muted tabular-nums whitespace-nowrap"
                    style={{ right: 4, top: t.y - 0.5 - MARGIN_LINE_PX }}
                  >
                    {t.text}
                  </span>
                ))}
            </div>
            <div className="relative type-data text-muted-dim" style={{ height: AXIS_STRIP_PX }}>
              {labels.map((l) => (
                <span key={l.id} className="absolute top-0.5 text-center whitespace-nowrap" style={{ left: l.left, width: l.width }}>
                  {l.text}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}

export default memo(TimeSeries)
