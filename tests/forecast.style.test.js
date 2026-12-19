import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { checkFiles } from '../scripts/check-style.mjs'
import KitCharts, { buildKitChartStates } from '../src/dev/KitCharts.jsx'
import { describeForecastPanel } from '../src/lib/forecastCopy.js'

/**
 * The forecast's own files under the design system's mechanical rules: no
 * emoji, no raw colour (scripts/check-style.mjs). `src/components/ui`, where
 * TimeSeries lives, is already held to them by tests/style.test.js.
 */
const FORECAST_PATHS = [
  'src/lib/forecast.js',
  'src/lib/forecastCopy.js',
  'src/lib/timeseries.js',
  'src/lib/dayMath.js',
  'src/lib/schedule.js',
  'src/dev/KitCharts.jsx',
  'src/dev/forecastFixture.js',
  'src/lib/forecastData.js',
  'src/components/budget',
]

describe('forecast files are clean', () => {
  it('have no emoji and no raw colour', () => {
    const problems = checkFiles(FORECAST_PATHS).map((p) => `${p.file}:${p.line} ${p.kind} ${p.detail}`)
    expect(problems).toEqual([])
  })

  it('leave Budget with exactly one display figure', () => {
    const source = readFileSync(new URL('../src/pages/Budget.jsx', import.meta.url), 'utf8')
    expect((source.match(/size="display"/g) || []).length).toBe(1)
    expect(source).toContain("import ForecastPanel from '../components/budget/ForecastPanel'")
    expect(source).toContain('{isCurrent && <ForecastPanel wallets={wallets} />}')
  })
})

/**
 * The Kit's chart section is where the chart is looked at by eye, so each of
 * its states has to be the case it claims to be. A state that quietly stops
 * showing a shortfall, or a cliff on today, would leave nothing to look at.
 */
describe('the Kit chart states', () => {
  const kit = buildKitChartStates()
  const resting = (forecast) => describeForecastPanel({ forecast, accuracy: kit.accuracy, scrub: null })

  it('are built at the fixed date, the same every time', () => {
    expect(kit.today).toBe('2026-12-18')
    expect(JSON.stringify(buildKitChartStates().full.days)).toBe(JSON.stringify(kit.full.days))
  })

  it('1: a full forecast with a detected salary, recorded history and a checked past', () => {
    expect(kit.full.status).toBe('ok')
    expect(kit.full.arrival).toMatchObject({ label: 'Halden Ltd', amount: 420000, source: 'detected' })
    expect(kit.full.history.length).toBeGreaterThanOrEqual(7)
    expect(kit.full.low.value).toBeGreaterThan(0)
    expect(kit.accuracy.kind).toBe('full')
    expect(resting(kit.full).headline.label).toBe('Per day until money next arrives')
    expect(resting(kit.full).second.tone).toBe('default')
  })

  it('2: a shortfall, with the low below zero and said in danger', () => {
    expect(kit.short.status).toBe('ok')
    expect(kit.short.low.value).toBeLessThan(0)
    expect(kit.short.firstNegative).not.toBeNull()
    expect(resting(kit.short).second.tone).toBe('danger')
    // Only the forecast goes under: what was recorded stays above zero.
    for (const point of kit.short.history) expect(point.value).toBeGreaterThan(0)
    expect(kit.short.startBalance).toBeGreaterThan(0)
  })

  it('3: a pinned income and a bill both today, so the low is on the anchor', () => {
    const { pinned } = kit
    expect(pinned.status).toBe('ok')
    expect(pinned.quality.flags).toContain('income_pinned')
    const todays = pinned.events.filter((e) => e.date === kit.today)
    expect(todays.map((e) => [e.direction, e.source])).toEqual([['in', 'pinned'], ['out', 'detected']])
    expect(pinned.days[0].inflow).toBeGreaterThan(0)
    expect(pinned.days[0].outflow).toBeGreaterThan(0)
    expect(pinned.low.date).toBe(kit.today)
    expect(pinned.low.beforeInflow).toBe(true)
    expect(pinned.notCounted.pinArrived).toBeNull()
  })

  it('4: the longest span, 45 days ahead and 15 back, with no income found', () => {
    expect(kit.long.status).toBe('ok')
    expect(kit.long.horizon).toMatchObject({ days: 45, mode: 'fixed' })
    expect(kit.long.days).toHaveLength(46)
    expect(kit.long.history).toHaveLength(15)
    expect(kit.long.incomeSource).toBe('none')
    expect(kit.long.events.filter((e) => e.direction === 'in')).toEqual([])
    expect(kit.long.arrival).toBeNull()
  })

  it('6: ninety days of net worth for the compact line', () => {
    expect(kit.netWorth).toHaveLength(90)
    for (const s of kit.netWorth) expect(s.total_balance).toBeGreaterThan(0)
  })

  it('render as one panel of seven states', () => {
    const html = renderToStaticMarkup(createElement(KitCharts))
    expect(html).toContain('id="kit-charts"')
    expect(html).toContain('7 states')
    expect((html.match(/data-kit-state="/g) || []).length).toBe(7)
    expect(html).toContain('Per day until money next arrives')
    expect(html).toContain('Lowest point')
    // State 5 is given its width, so it draws on the server: 220px, no margin column.
    expect(html).toContain('viewBox="0 0 220 196"')
  })
})
