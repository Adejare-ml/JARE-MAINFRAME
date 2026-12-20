import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Readout from '../src/components/ui/Readout.jsx'

/**
 * A floored estimate has no kobo to show: "₦16,128.00" would claim a
 * precision the forecast does not have. `whole` drops it at figure size.
 */
const render = (props) => renderToStaticMarkup(createElement(Readout, props))
const figure = (html) => /<span class="([^"]*)">([^<]*)<\/span>/.exec(html)
const title = (html) => /title="([^"]*)"/.exec(html)[1]
const ariaLabel = (html) => /aria-label="([^"]*)"/.exec(html)[1]

describe('Readout whole', () => {
  it('shows whole naira under 100,000, in the figure and in the title', () => {
    const html = render({ value: 16128, whole: true })
    expect(figure(html)[2]).toBe('₦16,128')
    expect(html).not.toContain('.00')
    expect(title(html)).toBe('₦16,128')
    expect(ariaLabel(html)).toBe('₦16,128')
  })

  it('rounds, and says so in the label a screen reader gets', () => {
    const html = render({ value: 16128.6, whole: true, label: 'Per day until money next arrives' })
    expect(figure(html)[2]).toBe('₦16,129')
    expect(title(html)).toBe('₦16,129')
    expect(ariaLabel(html)).toBe('Per day until money next arrives: ₦16,129')
  })

  it('still shows kobo without it', () => {
    const html = render({ value: 16128 })
    expect(figure(html)[2]).toBe('₦16,128.00')
    expect(title(html)).toBe('₦16,128.00')
  })

  it('keeps the money class, so zen mode still blurs the figure', () => {
    for (const whole of [true, false]) {
      expect(figure(render({ value: 16128, whole }))[1].split(' ')).toContain('money')
    }
  })

  it('does not change a figure of 100,000 or more', () => {
    expect(figure(render({ value: 250000, whole: true }))[2]).toBe('₦250,000')
    expect(figure(render({ value: 250000 }))[2]).toBe('₦250,000')
    expect(figure(render({ value: 250000, whole: true }))[1]).toBe(figure(render({ value: 250000 }))[1])
  })

  it('keeps the sign and the size rule', () => {
    expect(figure(render({ value: -4200, whole: true }))[2]).toBe('−₦4,200')
    // 11 characters is past the 22px step with or without kobo; 10 is not.
    expect(figure(render({ value: 12345678, whole: true }))[1]).toContain('text-[18px]')
    expect(figure(render({ value: 1234567, whole: true }))[1]).toContain('text-figure')
    expect(figure(render({ value: 16128, whole: true }))[1]).toContain('text-figure')
  })

  it('leaves the display size and the other kinds as they were', () => {
    expect(figure(render({ value: 84250.5, size: 'display', whole: true }))[2]).toBe(figure(render({ value: 84250.5, size: 'display' }))[2])
    expect(render({ value: 63.4, kind: 'percent', whole: true })).toBe(render({ value: 63.4, kind: 'percent' }))
    expect(render({ value: 1100, kind: 'number', unit: 'kcal', whole: true })).toBe(render({ value: 1100, kind: 'number', unit: 'kcal' }))
  })
})
