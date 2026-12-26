import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import Readout from '../src/components/ui/Readout.jsx'
import BottomNav from '../src/components/layout/BottomNav.jsx'
import AmountField from '../src/components/ui/AmountField.jsx'
import ListRow from '../src/components/ui/ListRow.jsx'
import Segmented from '../src/components/ui/Segmented.jsx'
import SwipeRow from '../src/components/ui/SwipeRow.jsx'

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

  const moreButton = (path) => {
    const html = renderAt(path, createElement(BottomNav))
    const nav = html.slice(html.indexOf('<nav aria-label="Main"'), html.indexOf('</nav>'))
    const buttons = tags(nav).filter((t) => t.startsWith('<button'))
    return { html, nav, buttons, button: buttons[0] }
  }

  it('the fifth slot is a More button with aria-haspopup and aria-expanded', () => {
    const { html, nav, buttons, button } = moreButton('/budget')
    expect(links(nav)).toHaveLength(4)
    expect(buttons).toHaveLength(1)
    // After the four links, not among them.
    expect(nav.indexOf('<button')).toBeGreaterThan(nav.lastIndexOf('<a '))
    expect(attr(button, 'type')).toBe('button')
    expect(attr(button, 'aria-haspopup')).toBe('dialog')
    expect(attr(button, 'aria-expanded')).toBe('false')
    expect(attr(button, 'aria-label')).toBe('More')
    expect(nav).toContain('>More</span>')
    // --nav-bar-height in index.css is this height.
    expect(button).toContain('min-h-14')
    // All five targets answer a press the same way.
    for (const t of [...links(nav), button]) {
      expect(attr(t, 'class')).toMatch(/(^|\s)press(\s|$)/)
      expect(attr(t, 'class')).not.toContain('transition-colors')
    }
    // The sheet is closed, and when open it renders outside the nav: the
    // bar's own stacking context would hold its scrim under the + button.
    expect(html).not.toContain('role="dialog"')
    expect(html.endsWith('</nav>')).toBe(true)
  })

  it('More is marked active on /diet and not on /budget', () => {
    const active = moreButton('/diet')
    expect(attr(active.button, 'aria-label')).toBe('More, current section')
    expect(attr(active.button, 'class')).toContain('text-accent')
    // A rule as well as the colour, as on the links.
    expect(attr(active.button, 'class')).toContain('before:bg-accent')
    expect(links(active.nav).filter((a) => a.includes('aria-current'))).toHaveLength(0)
    for (const path of ['/debts', '/projects', '/repairs', '/settings']) {
      expect(attr(moreButton(path).button, 'class'), path).toContain('text-accent')
    }

    const idle = moreButton('/budget')
    expect(attr(idle.button, 'aria-label')).toBe('More')
    expect(attr(idle.button, 'class')).toContain('text-muted')
    expect(attr(idle.button, 'class')).not.toContain('text-accent')
    expect(attr(idle.button, 'class')).not.toContain('before:bg-accent')
  })
})

describe('AmountField', () => {
  const field = (props) => {
    const html = render(createElement(AmountField, { id: 'amount', onChange: () => {}, ...props }))
    const all = tags(html)
    return { html, wrapper: all[0], input: all.find((t) => t.startsWith('<input')) }
  }

  it('AmountField renders a grouped text input with inputmode decimal and no number type', () => {
    const { html, wrapper, input } = field({ value: '1250000.5' })
    // The canonical value comes in ungrouped; the field shows it grouped.
    expect(attr(input, 'value')).toBe('1,250,000.5')
    expect(attr(input, 'type')).toBe('text')
    expect(html).not.toContain('type="number"')
    expect(attr(input, 'inputMode') ?? attr(input, 'inputmode')).toBe('decimal')
    expect(attr(input, 'id')).toBe('amount')
    expect(attr(input, 'placeholder')).toBe('0')
    expect(attr(input, 'enterKeyHint') ?? attr(input, 'enterkeyhint')).toBe('next')
    expect(attr(input, 'autoComplete') ?? attr(input, 'autocomplete')).toBe('off')
    // index.css drops the outline on this class; the wrapper's underline
    // shows focus instead.
    expect(attr(input, 'class')).toContain('amount-input')
    expect(attr(wrapper, 'class')).toContain('amount-field')
    expect(attr(wrapper, 'class')).toContain('focus-within:border-accent')
    expect(attr(wrapper, 'class')).toContain('tabular-nums')
    // As wide as what is typed, so the figure and its naira sign stay centred.
    expect(attr(input, 'style')).toBe('width:11ch')
    // The sign is decoration: the label names the field.
    expect(html).toContain('<span aria-hidden="true" class="text-muted mr-1">₦</span>')
    // A figure being typed must not blur in zen mode.
    expect(html).not.toMatch(/class="[^"]*\bmoney\b/)

    const empty = field({ value: '' })
    expect(attr(empty.input, 'value')).toBe('')
    expect(attr(empty.input, 'style')).toBe('width:1ch')
  })

  it('AmountField steps its size down for long amounts', () => {
    const sizeOf = (value) => attr(field({ value }).wrapper, 'class')
    const step26 = 'text-[26px] leading-8 font-semibold tracking-[-0.02em]'
    // The naira sign counts as one character, as it does in a Readout.
    expect(sizeOf('')).toContain('text-display')
    // "12,345,678" is 10 characters, 11 with the sign: the full display step.
    expect(sizeOf('12345678')).toContain('text-display')
    // "123,456,789" is 11, 12 with the sign: the 26px step.
    expect(sizeOf('123456789')).toContain(step26)
    expect(sizeOf('123456789')).not.toContain('text-display')
    // "1,234,567,890" is 13, 14 with the sign: still 26px.
    expect(sizeOf('1234567890')).toContain(step26)
    // "12,345,678,901" is 14, 15 with the sign: the 22px step.
    expect(sizeOf('12345678901')).toContain('text-figure')
    expect(sizeOf('12345678901')).not.toContain('text-[26px]')
    expect(sizeOf('999999999999.99')).toContain('text-figure')
  })
})

/** Does the tag carry `name` as a whole class? */
const hasClass = (tag, name) => (attr(tag, 'class') ?? '').split(/\s+/).includes(name)

describe('press feedback', () => {
  it('an interactive ListRow carries press-surface and a static one does not', () => {
    const button = tags(render(createElement(ListRow, { title: 'Row', onClick: () => {} })))[0]
    expect(button.startsWith('<button')).toBe(true)
    expect(hasClass(button, 'press-surface')).toBe(true)

    const link = tags(renderAt('/', createElement(ListRow, { title: 'Row', to: '/budget' })))[0]
    expect(link.startsWith('<a ')).toBe(true)
    expect(hasClass(link, 'press-surface')).toBe(true)

    // The surface comes from .press-surface alone: no colour transition and
    // no hover fill of its own, which would stick after a tap on a phone.
    for (const tag of [button, link]) {
      expect(attr(tag, 'class')).not.toContain('transition-colors')
      expect(attr(tag, 'class')).not.toContain('hover:bg-surface-2')
      expect(attr(tag, 'class')).not.toContain('active:bg-surface-2')
      expect(hasClass(tag, 'min-h-12')).toBe(true)
    }

    const plain = tags(render(createElement(ListRow, { title: 'Row' })))[0]
    expect(plain.startsWith('<div')).toBe(true)
    expect(attr(plain, 'class')).not.toContain('press')
  })

  it('Segmented buttons carry press', () => {
    const options = [
      { value: 'a', label: 'One' },
      { value: 'b', label: 'Two' },
      { value: 'c', label: 'Three' },
    ]
    for (const tabs of [false, true]) {
      const html = render(createElement(Segmented, { options, value: 'b', onChange: () => {}, label: 'Pick', tabs }))
      const buttons = tags(html).filter((t) => t.startsWith('<button'))
      expect(buttons).toHaveLength(3)
      for (const b of buttons) {
        expect(hasClass(b, 'press')).toBe(true)
        // The colour flips at once; only the indicator slides.
        expect(attr(b, 'class')).not.toContain('transition-colors')
      }
      expect(html).toContain('segmented-indicator')
    }
  })

  it('both toast buttons carry press', () => {
    // A toast only renders once one is queued, so this reads the source.
    const source = readFileSync(new URL('../src/components/ui/ToastContainer.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const buttons = source.match(/<button[\s\S]*?>\n/g) ?? []
    expect(buttons).toHaveLength(2)
    for (const b of buttons) expect(b).toMatch(/className="press /)
  })
})

describe('SwipeRow', () => {
  const action = createElement('button', { type: 'button', className: 'w-full' }, 'Void')
  const child = createElement('p', { className: 'row-body' }, 'Row')

  it('SwipeRow renders its action behind a pan-y slide element', () => {
    const html = render(createElement(SwipeRow, { action, className: 'extra' }, child))
    const all = tags(html)
    // The clip, then the action, then the slide: later in the document is
    // nearer the eye, so the slide covers the action until it moves.
    expect(all.map((t) => t.match(/^<(\w+)/)[1])).toEqual(['div', 'div', 'button', 'div', 'p'])
    const [outer, actionWrap, , slide] = all
    expect(hasClass(outer, 'relative')).toBe(true)
    expect(hasClass(outer, 'overflow-hidden')).toBe(true)
    expect(hasClass(outer, 'extra')).toBe(true)
    expect(attr(actionWrap, 'class')).toBe('absolute inset-y-0 right-0 flex')
    expect(attr(actionWrap, 'style')).toBe('width:80px')
    // .swipe-row-slide is `touch-action: pan-y` in index.css: the page
    // scrolls vertically, and a sideways move is the row's.
    expect(hasClass(slide, 'swipe-row-slide')).toBe(true)
    expect(hasClass(slide, 'relative')).toBe(true)
    // No style prop: the gesture writes the transform straight onto it.
    expect(attr(slide, 'style')).toBeUndefined()
    expect(html).toContain('<p class="row-body">Row</p></div></div>')

    const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.swipe-row-slide\s*\{\s*touch-action:\s*pan-y;\s*\}/)
  })

  it('sizes the action wrapper from actionWidth and leaves it out with no action', () => {
    const wide = tags(render(createElement(SwipeRow, { action, actionWidth: 96 }, child)))
    expect(attr(wide[1], 'style')).toBe('width:96px')

    const bare = tags(render(createElement(SwipeRow, {}, child)))
    expect(bare.map((t) => t.match(/^<(\w+)/)[1])).toEqual(['div', 'div', 'p'])
    expect(hasClass(bare[1], 'swipe-row-slide')).toBe(true)
  })
})
