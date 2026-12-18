import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import Readout from '../src/components/ui/Readout.jsx'
import BottomNav from '../src/components/layout/BottomNav.jsx'

/**
 * Markup of the shared primitives, rendered to a string (no DOM in this
 * suite). Pins the classes and attributes other code and the stylesheet
 * depend on.
 */
const render = (element) => renderToStaticMarkup(element)
const renderAt = (path, element) => render(createElement(MemoryRouter, { initialEntries: [path] }, element))

/** Every opening tag in the markup, as written. */
const tags = (html) => html.match(/<[a-z][^>]*>/g) ?? []
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]

describe('Readout', () => {
  const figureClass = (props) => {
    const html = render(createElement(Readout, props))
    const span = tags(html).find((t) => t.startsWith('<span') && t.includes('tabular-nums'))
    return attr(span, 'class')
  }

  it('keeps its size steps', () => {
    // kind="number" gives exact control of the character count.
    const display = (value) => figureClass({ value, kind: 'number', size: 'display' })
    // 11 characters: the full display step.
    expect((123456789).toLocaleString('en-NG')).toHaveLength(11)
    expect(display(123456789)).toContain('text-display')
    // 12 and 14 characters: the 26px step.
    expect((-123456789).toLocaleString('en-NG')).toHaveLength(12)
    expect(display(-123456789)).toContain('text-[26px] leading-8 font-semibold tracking-[-0.02em]')
    expect(display(-123456789)).not.toContain('text-display')
    expect((-1234567890).toLocaleString('en-NG')).toHaveLength(14)
    expect(display(-1234567890)).toContain('text-[26px] leading-8 font-semibold tracking-[-0.02em]')
    // 15 characters: the 22px step.
    expect((123456789012).toLocaleString('en-NG')).toHaveLength(15)
    expect(display(123456789012)).toContain('text-figure')
    expect(display(123456789012)).not.toContain('text-[26px]')

    // The panel size: 22px up to 10 characters, 18px beyond.
    const figure = (value) => figureClass({ value, kind: 'number', size: 'figure' })
    expect((12345678).toLocaleString('en-NG')).toHaveLength(10)
    expect(figure(12345678)).toContain('text-figure')
    expect(figure(123456789)).toContain('text-[18px] leading-6 font-semibold tracking-[-0.01em]')
  })
})

describe('BottomNav', () => {
  const links = (html) => tags(html).filter((t) => t.startsWith('<a '))

  it('the bottom bar keeps its first four links in order, with aria-current on the active one', () => {
    const html = renderAt('/budget', createElement(BottomNav))
    expect(html).toContain('<nav aria-label="Main"')
    const anchors = links(html)
    expect(anchors.slice(0, 4).map((a) => attr(a, 'href'))).toEqual(['/', '/budget', '/transactions', '/goals'])
    const current = anchors.filter((a) => a.includes('aria-current'))
    expect(current).toHaveLength(1)
    expect(attr(current[0], 'href')).toBe('/budget')
    expect(attr(current[0], 'aria-current')).toBe('page')
    expect(current[0]).toContain('text-accent')
    // Daily HQ matches only its own path, not every path under "/".
    expect(anchors[0]).not.toContain('aria-current')
    for (const a of anchors.slice(0, 4)) expect(a).toContain('min-h-14')

    const home = links(renderAt('/', createElement(BottomNav)))
    expect(home.filter((a) => a.includes('aria-current')).map((a) => attr(a, 'href'))).toEqual(['/'])
  })
})
