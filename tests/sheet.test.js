import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Sheet from '../src/components/ui/Sheet.jsx'

/**
 * Sheet's markup, rendered to a string (there is no DOM in this suite). The
 * gesture itself is tested through the pure modules it calls; this file pins
 * what a screen reader and the stylesheet rely on.
 */
const render = (props = {}, children = createElement('p', null, 'Body')) =>
  renderToStaticMarkup(createElement(Sheet, { isOpen: true, onClose: () => {}, title: 'Quick log', ...props }, children))

/** Every opening tag in the markup, as written. */
const tags = (html) => html.match(/<[a-z][^>]*>/g) ?? []
/** The first opening tag that contains `needle`. */
const tagWith = (html, needle) => tags(html).find((t) => t.includes(needle)) ?? ''

describe('Sheet markup', () => {
  it('renders nothing while closed', () => {
    expect(render({ isOpen: false })).toBe('')
  })

  it('is a labelled modal dialog when open', () => {
    const html = render()
    const dialog = tagWith(html, 'role="dialog"')
    expect(dialog).toContain('aria-modal="true"')
    expect(dialog).toContain('aria-label="Quick log"')
    expect(dialog).toContain('tabindex="-1"')
    expect(dialog).toContain('data-state="open"')
    expect(dialog).toContain('sheet-panel')
    const scrim = tagWith(html, 'sheet-scrim')
    expect(scrim).toContain('aria-hidden="true"')
    expect(scrim).toContain('data-state="open"')
    expect(html).toContain('<p>Body</p>')
  })

  it('a centred dialog has data-center and no handle', () => {
    const html = render({ alwaysCenter: true })
    expect(tagWith(html, 'role="dialog"')).toContain('data-center="true"')
    expect(html).not.toContain('cursor-grab')
    expect(html).not.toContain('w-10 h-1 rounded-full')
  })

  it('a bottom sheet draws a handle', () => {
    for (const props of [{}, { desktopCenter: true }]) {
      const html = render(props)
      expect(tagWith(html, 'role="dialog"')).not.toContain('data-center')
      const strip = tagWith(html, 'cursor-grab')
      expect(strip).toContain('aria-hidden="true"')
      expect(html).toContain('<span class="w-10 h-1 rounded-full bg-border"></span>')
    }
    // The handle is hidden where a desktopCenter sheet becomes a card.
    expect(tagWith(render({ desktopCenter: true }), 'cursor-grab')).toContain('sm:hidden')
    expect(tagWith(render(), 'cursor-grab')).not.toContain('sm:hidden')
  })
})
