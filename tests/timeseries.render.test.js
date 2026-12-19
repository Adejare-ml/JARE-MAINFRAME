import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import TimeSeries from '../src/components/ui/TimeSeries.jsx'
import NetWorthSparkline from '../src/components/ui/NetWorthSparkline.jsx'
import { buildTimeSeries, describeTimeSeries, layoutFor } from '../src/lib/timeseries.js'
import { projectBalance, lowPoint } from '../src/lib/forecast.js'
import { addDays } from '../src/lib/dayMath.js'
import { contrastRatio } from '../src/lib/contrast.js'

/**
 * The chart as markup: what the server (and the first client render) writes
 * for a given width. Pointer behaviour is in tests/timeseries.test.js, as a
 * reducer; this file is about what is drawn and how it is named.
 */

const TODAY = '2026-12-18'
const EVENTS = [
  { id: 'bill:dstv', date: '2026-12-20', amount: 15700, direction: 'out', label: 'DSTV' },
  { id: 'bill:landlord', date: '2026-12-24', amount: 52000, direction: 'out', label: 'Landlord' },
  { id: 'income:halden', date: '2026-12-27', amount: 420000, direction: 'in', label: 'Halden Ltd' },
  { id: 'goal:g1', date: '2026-12-28', amount: 20000, direction: 'out', label: 'Emergency fund' },
]
const START = 212860
const DAYS = projectBalance({ startBalance: START, today: TODAY, horizonDays: 16, events: EVENTS, typicalDaily: 9000, sd: 4000 })
const FORECAST = DAYS.map((d, i) => (i === 0 ? { ...d, start: START } : d))
const HISTORY = [231000, 226500, 240100, 228900, 221400, 219000, 225300, 212860].map((value, i) => ({ date: addDays(TODAY, i - 8), value }))
const LOW = { date: lowPoint(DAYS).date, value: lowPoint(DAYS).value, tone: 'default' }
const LABEL = 'Liquid balance, history and forecast'
const noop = () => {}

const FULL = { label: LABEL, history: HISTORY, forecast: FORECAST, events: EVENTS, low: LOW, width: 302 }
const render = (props) => renderToStaticMarkup(createElement(TimeSeries, props))
const count = (html, re) => (html.match(re) || []).length
const attr = (html, name) => new RegExp(` ${name}="([^"]*)"`).exec(html)?.[1]
const model = (width, variant = 'full', over = {}) =>
  buildTimeSeries({ history: HISTORY, forecast: FORECAST, events: EVENTS, low: LOW, ...over, width, ...layoutFor(variant, width) })

describe('TimeSeries markup', () => {
  it('draws 1:1 into its own width, with no preserveAspectRatio', () => {
    const html = render(FULL)
    expect(count(html, /<svg /g)).toBe(1)
    const svg = /<svg [^>]*>/.exec(html)[0]
    expect(svg).toContain(' width="302"')
    expect(svg).toContain(' height="196"')
    expect(svg).toContain(' viewBox="0 0 302 196"')
    expect(svg).toContain(' aria-hidden="true"')
    expect(svg).toContain(' focusable="false"')
    expect(html).not.toMatch(/preserveAspectRatio/i)
  })

  it('has exactly one dashed forecast path', () => {
    const html = render(FULL)
    expect(count(html, /<path [^>]*stroke-dasharray="5 4"/g)).toBe(1)
    const dashed = /<path [^>]*stroke-dasharray="5 4"[^>]*>/.exec(html)[0]
    expect(dashed).toContain(`d="${model(302).forecastPath}"`)
    expect(dashed).toContain('stroke="var(--color-muted)"')
    expect(dashed).toContain('stroke-linecap="butt"')
    // Recorded money is ink: solid foreground, never dashed.
    const ink = new RegExp(`<path [^>]*d="${model(302).historyPath}"[^>]*>`).exec(html)[0]
    expect(ink).toContain('stroke="var(--color-foreground)"')
    expect(ink).not.toContain('stroke-dasharray')
  })

  it('is a slider with a tab stop when it can be scrubbed', () => {
    const html = render({ ...FULL, onScrub: noop })
    const points = model(302).points
    expect(count(html, / role="slider"/g)).toBe(1)
    const control = /<div [^>]*role="slider"[^>]*>/.exec(html)[0]
    expect(attr(control, 'tabindex')).toBe('0')
    expect(attr(control, 'aria-label')).toBe(LABEL)
    expect(attr(control, 'aria-valuemin')).toBe('0')
    expect(attr(control, 'aria-valuemax')).toBe(String(points.length - 1))
    // The home point is today: the balance on record now.
    expect(attr(control, 'aria-valuenow')).toBe(String(points.findIndex((p) => p.segment === 'today')))
    expect(attr(control, 'aria-valuetext')).toBe('Now, Fri 18 Dec, ₦212,860')
    expect(attr(control, 'aria-valuetext').startsWith('Now, ')).toBe(true)
    expect(control).toContain('data-timeseries-plot')
    expect(attr(control, 'class').split(' ')).toEqual(expect.arrayContaining(['touch-pan-y', 'select-none']))
  })

  it('counts the dated payments of the home day in the value text', () => {
    const events = [...EVENTS, { date: TODAY, amount: 3000, direction: 'out', label: 'Gym' }]
    expect(attr(render({ ...FULL, events, onScrub: noop }), 'aria-valuetext')).toBe('Now, Fri 18 Dec, ₦212,860, 1 dated payment')
    const two = [...events, { date: TODAY, amount: 500, direction: 'in', label: 'Refund' }]
    expect(attr(render({ ...FULL, events: two, onScrub: noop }), 'aria-valuetext')).toBe('Now, Fri 18 Dec, ₦212,860, 2 dated payments')
  })

  it('homes on the last close when there is no forecast', () => {
    const html = render({ label: 'Liquid balance', history: HISTORY, width: 302, onScrub: noop })
    expect(attr(html, 'aria-valuenow')).toBe('7')
    expect(attr(html, 'aria-valuetext')).toBe('Closing balance, Thu 17 Dec, ₦212,860')
  })

  it('has no role and no tab stop without onScrub, and never in compact', () => {
    for (const html of [render(FULL), render({ ...FULL, variant: 'compact' }), render({ ...FULL, variant: 'compact', onScrub: noop })]) {
      expect(html).not.toContain('role=')
      expect(html).not.toContain('tabindex')
      expect(html).not.toContain('aria-valuenow')
      expect(html).not.toContain('data-timeseries-plot')
    }
  })

  it('draws the crosshair only when it can be scrubbed, and hides it until then', () => {
    const html = render({ ...FULL, onScrub: noop })
    const group = /<g [^>]*data-ts-crosshair[^>]*>/.exec(html)[0]
    expect(group).toContain('visibility="hidden"')
    expect(render(FULL)).not.toContain('data-ts-crosshair')
  })

  it('says the chart in words in its caption', () => {
    const html = render(FULL)
    const caption = /<figcaption class="sr-only">([^<]*)<\/figcaption>/.exec(html)[1]
    expect(caption).toBe(describeTimeSeries({ label: LABEL, history: HISTORY, forecast: FORECAST, low: LOW, events: EVENTS }))
    expect(html.startsWith('<figure class="relative">')).toBe(true)
    const compact = render({ label: 'Total net worth, last 90 days', history: HISTORY, variant: 'compact', width: 302 })
    expect(/<figcaption class="sr-only">([^<]*)<\/figcaption>/.exec(compact)[1]).toBe(
      describeTimeSeries({ label: 'Total net worth, last 90 days', history: HISTORY }),
    )
  })

  it('takes every colour from a token', () => {
    const pages = [
      render({ ...FULL, onScrub: noop }),
      render({ ...FULL, low: { ...LOW, tone: 'warn' } }),
      render({ ...FULL, low: { ...LOW, tone: 'danger' } }),
      render({ ...FULL, width: 220 }),
      render({ ...FULL, variant: 'compact' }),
    ]
    const seen = new Set()
    for (const html of pages) {
      const paints = [...html.matchAll(/ (stroke|fill)="([^"]*)"/g)]
      expect(paints.length).toBeGreaterThan(5)
      for (const [, , value] of paints) {
        expect(value).toMatch(/^(none|var\(--color-[a-z0-9-]+\))$/)
        seen.add(value)
      }
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(html).not.toMatch(/rgb|hsl|opacity|filter|gradient|shadow/i)
    }
    expect(seen).toContain('var(--color-warn)')
    expect(seen).toContain('var(--color-danger)')
    // Positive money is the one permitted colour, and only on the rail.
    expect(count(pages[0], /var\(--color-accent\)/g)).toBe(1)
  })

  it('rings the low point in the tone it is given', () => {
    const ring = (html) => /<circle [^>]*data-ts-low[^>]*>/.exec(html)[0]
    expect(ring(render(FULL))).toContain('stroke="var(--color-foreground)"')
    expect(ring(render({ ...FULL, low: { ...LOW, tone: 'warn' } }))).toContain('stroke="var(--color-warn)"')
    expect(ring(render({ ...FULL, low: { ...LOW, tone: 'danger' } }))).toContain('stroke="var(--color-danger)"')
    expect(ring(render(FULL))).toContain('fill="var(--color-card)"')
    expect(render({ ...FULL, low: undefined })).not.toContain('data-ts-low')
  })

  it('leaves the anchor dot out when the ring is on today', () => {
    expect(render(FULL)).toContain('data-ts-anchor')
    expect(render({ ...FULL, low: { date: TODAY, value: 203860, tone: 'default' } })).not.toContain('data-ts-anchor')
  })

  it('numbers the y ticks in the margin at 302px and not at all at 220px', () => {
    const html = render(FULL)
    const ticks = model(302).yTicks
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    const figures = [...html.matchAll(/<span class="([^"]*)" style="([^"]*)">([^<]*)<\/span>/g)].filter((m) => m[1].split(' ').includes('money'))
    expect(figures.map((m) => m[3])).toEqual(ticks.map((t) => t.text))
    for (const [, cls, style] of figures) {
      expect(cls.split(' ')).toEqual(expect.arrayContaining(['money', 'font-sans', 'font-medium', 'text-body-sm', 'text-muted', 'tabular-nums']))
      expect(style).toContain('right:4px')
    }
    // Each figure's 18px line box ends on its rule.
    figures.forEach((m, i) => expect(m[2]).toContain(`top:${ticks[i].y - 0.5 - 18}px`))

    const narrow = render({ ...FULL, width: 220 })
    expect(narrow).not.toContain('money')
    expect(/<svg [^>]*>/.exec(narrow)[0]).toContain(' viewBox="0 0 220 196"')
    // The rules are still there; only their figures go.
    expect(count(narrow, /stroke-dasharray="1 3"/g)).toBe(model(220).yTicks.filter((t) => t.value !== 0 || model(220).zeroY === null).length)
  })

  it('rules the plot at each tick, with a solid rule at zero', () => {
    const days = projectBalance({ startBalance: 40000, today: TODAY, horizonDays: 16, events: EVENTS, typicalDaily: 9000, sd: 4000 })
    const forecast = days.map((d, i) => (i === 0 ? { ...d, start: 40000 } : d))
    const low = { date: lowPoint(days).date, value: lowPoint(days).value, tone: 'danger' }
    const html = render({ ...FULL, forecast, low })
    const ts = model(302, 'full', { forecast, low })
    expect(ts.zeroY).not.toBeNull()
    const zero = new RegExp(`<line [^>]*y1="${ts.zeroY}"[^>]*>`).exec(html)[0]
    expect(zero).toContain('stroke="var(--color-border-strong)"')
    expect(zero).not.toContain('stroke-dasharray')
    expect(zero).toContain('shape-rendering="crispEdges"')
    const dotted = [...html.matchAll(/<line [^>]*stroke-dasharray="1 3"[^>]*>/g)].map((m) => m[0])
    expect(dotted).toHaveLength(ts.yTicks.filter((t) => t.value !== 0).length)
    for (const line of dotted) {
      expect(line).toContain('stroke="var(--color-border)"')
      expect(line).toContain(`x1="${ts.plot.x0}"`)
      expect(line).toContain('x2="298"')
      expect(line).toContain('shape-rendering="crispEdges"')
    }
  })

  it('marks dated events on the rail: money out below in ink, money in above in accent', () => {
    const html = render(FULL)
    const ts = model(302)
    const rects = [...html.matchAll(/<rect [^>]*>/g)].map((m) => m[0])
    expect(rects).toHaveLength(ts.eventTicks.length)
    rects.forEach((rect, i) => {
      const tick = ts.eventTicks[i]
      expect(rect).toContain('width="2"')
      expect(rect).toContain('height="7"')
      expect(rect).toContain(`fill="var(--color-${tick.direction === 'in' ? 'accent' : 'foreground'})"`)
      expect(Number(attr(rect, 'y'))).toBe(tick.direction === 'in' ? ts.railY - 0.5 - 7 : ts.railY + 0.5)
    })
  })

  it('labels the axis in HTML, at 12px or more', () => {
    const html = render(FULL)
    const strip = /<div class="([^"]*)" style="height:20px">(.*?)<\/div>/.exec(html)
    expect(strip[1].split(' ')).toEqual(expect.arrayContaining(['type-data', 'text-muted-dim']))
    const labels = [...strip[2].matchAll(/<span [^>]*>([^<]*)<\/span>/g)].map((m) => m[1])
    expect(labels).toEqual(['10 Dec', 'Today', '27 Dec', '3 Jan'])
    expect(html).not.toContain('<text')
  })

  it('adds the axis labels it is handed, and thins them by priority', () => {
    const html = render({ ...FULL, low: undefined, axisLabels: [{ date: '2026-12-27', text: 'Salary', priority: 4 }] })
    expect(html).toContain('>Salary</span>')
    // A label hard against Today loses to it.
    const crowded = render({ ...FULL, axisLabels: [{ date: '2026-12-19', text: 'Tomorrow', priority: 4 }] })
    expect(crowded).not.toContain('Tomorrow')
    expect(crowded).toContain('>Today</span>')
  })

  it('draws compact as a line, a dot, two hollow rings and two dates', () => {
    const html = render({ label: 'Total net worth, last 90 days', history: HISTORY, variant: 'compact', width: 302 })
    const svg = /<svg [^>]*>/.exec(html)[0]
    expect(svg).toContain(' viewBox="0 0 302 80"')
    expect(count(html, /<path /g)).toBe(1)
    expect(count(html, /<line /g)).toBe(0)
    expect(count(html, /<rect /g)).toBe(0)
    expect(html).not.toContain('stroke-dasharray')
    expect(html).not.toContain('money')
    const rings = [...html.matchAll(/<circle [^>]*data-ts-extreme[^>]*>/g)].map((m) => m[0])
    expect(rings).toHaveLength(2)
    for (const ring of rings) {
      expect(ring).toContain('r="3"')
      expect(ring).toContain('fill="var(--color-card)"')
      expect(ring).toContain('stroke="var(--color-muted)"')
    }
    expect(count(html, /data-ts-anchor/g)).toBe(1)
    const labels = [...html.matchAll(/<span [^>]*>([^<]*)<\/span>/g)].map((m) => m[1])
    expect(labels).toEqual(['10 Dec', '17 Dec'])
  })

  it('renders a fixed-height box and no svg until it knows its width', () => {
    const html = render({ ...FULL, width: undefined, onScrub: noop })
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('role=')
    expect(html).toContain('style="height:216px"')
    // The caption does not wait for a measurement.
    expect(html).toContain('<figcaption class="sr-only">')
    expect(render({ label: 'Total net worth, last 90 days', history: HISTORY, variant: 'compact' })).toContain('style="height:100px"')
  })

  it('renders an empty chart without throwing', () => {
    const html = render({ label: 'Liquid balance', width: 302 })
    expect(html).toContain('<svg')
    expect(html).not.toContain('NaN')
    expect(render({ label: 'Liquid balance', width: 302, onScrub: noop })).not.toContain('role=')
  })
})

function tokens(css, opener) {
  const start = css.indexOf(opener)
  expect(start, opener).toBeGreaterThan(-1)
  const block = css.slice(start, css.indexOf('}', start))
  const out = {}
  for (const [, name, value] of block.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) out[name] = value
  return out
}

describe('chart colours clear 3:1', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  const themes = { dark: tokens(css, '@theme {'), light: tokens(css, ':root[data-theme="light"] {') }
  const pairs = [
    ['border', 'card'],
    ['border', 'surface-2'],
    ['border-strong', 'card'],
    ['muted', 'card'],
    ['foreground', 'card'],
    ['accent', 'card'],
    ['muted', 'surface-2'],
    ['warn', 'card'],
    ['danger', 'card'],
  ]

  for (const [theme, t] of Object.entries(themes)) {
    it(`in ${theme}`, () => {
      expect(Object.keys(t).length).toBeGreaterThanOrEqual(13)
      for (const [fg, bg] of pairs) {
        expect(t[fg], fg).toMatch(/^#/)
        expect(t[bg], bg).toMatch(/^#/)
        expect(contrastRatio(t[fg], t[bg]), `${fg} on ${bg} in ${theme}`).toBeGreaterThanOrEqual(3)
      }
    })
  }
})

/**
 * NetWorthSparkline keeps its file, export and `snapshots` prop and becomes a
 * wrapper over the compact chart (spec 6.3): the low and the high each with
 * their own date, whole naira, and no stretched drawing.
 */
describe('NetWorthSparkline over TimeSeries', () => {
  const SNAPSHOTS = [
    { snapshot_date: '2026-12-10', total_balance: 1800000.5 },
    { snapshot_date: '2026-12-11', total_balance: 1650000 },
    { snapshot_date: '2026-12-12', total_balance: '2100000.25' },
    { snapshot_date: '2026-12-13', total_balance: 1900000 },
  ]
  const spark = (snapshots) => renderToStaticMarkup(createElement(NetWorthSparkline, { snapshots }))

  it('keeps the same sentence for fewer than two snapshots', () => {
    const sentence = 'Not enough history yet to show a trend. Check back after a few days.'
    expect(spark([])).toContain(sentence)
    expect(spark(SNAPSHOTS.slice(0, 1))).toContain(sentence)
    expect(spark(undefined)).toContain(sentence)
  })

  it('is the compact chart, named, with no slider and no stretched viewBox', () => {
    const html = spark(SNAPSHOTS)
    expect(html).toContain('<figcaption class="sr-only">Total net worth, last 90 days.')
    expect(html).not.toContain('preserveAspectRatio')
    expect(html).not.toContain('role=')
    expect(html).not.toContain('tabindex')
    expect(html).toContain('style="height:100px"')
  })

  it('shows the low and the high, each with its own date, in whole naira', () => {
    const text = spark(SNAPSHOTS).replace(/<[^>]+>/g, '')
    expect(text).toContain('Low ₦1,650,000 on 11 Dec')
    expect(text).toContain('High ₦2,100,000 on 12 Dec')
    expect(text).not.toContain('.25')
    expect(text).not.toContain('.50')
    expect(count(spark(SNAPSHOTS), /class="money /g)).toBe(2)
  })
})
