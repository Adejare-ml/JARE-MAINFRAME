import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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

  it('marks its handle strip as a drag zone', () => {
    for (const props of [{}, { desktopCenter: true }]) {
      const strip = tagWith(render(props), 'cursor-grab')
      expect(strip).toMatch(/\sdata-sheet-drag\b/)
      // The stylesheet decides where a zone takes the touch (by data-anchor).
      expect(strip).not.toContain('touch-none')
    }
    expect(render({ alwaysCenter: true })).not.toContain('data-sheet-drag')
  })

  it('sets data-anchor for each shape', () => {
    const shapes = [
      [{}, 'bottom'],
      [{ desktopCenter: true }, 'bottom-center'],
      [{ alwaysCenter: true }, 'center'],
      [{ alwaysCenter: true, desktopCenter: true }, 'center'],
    ]
    for (const [props, anchor] of shapes) {
      const html = render(props)
      expect(tagWith(html, 'sheet-wrap')).toContain(`data-anchor="${anchor}"`)
      expect(tagWith(html, 'role="dialog"')).toContain(`data-anchor="${anchor}"`)
    }
  })

  it('wraps its children in sheet-surface inside sheet-wrap', () => {
    const html = render({ alwaysCenter: true })
    const wrap = tagWith(html, 'sheet-wrap')
    const dialog = tagWith(html, 'role="dialog"')
    const surface = tagWith(html, 'sheet-surface')
    expect(wrap).not.toBe('')
    expect(surface).not.toBe('')
    // wrap > panel > surface > children, with nothing in between.
    expect(html).toContain(`${wrap}${dialog}${surface}<p>Body</p></div></div></div>`)

    // The surface carries what the panel used to: the card, the clip, the column.
    for (const cls of ['bg-card', 'border', 'border-border', 'overflow-hidden', 'flex', 'flex-col', 'rounded-sheet']) {
      expect(surface.split(/[\s"]/)).toContain(cls)
    }
    expect(tagWith(render(), 'sheet-surface')).toContain('rounded-t-sheet')
    expect(tagWith(render({ desktopCenter: true }), 'sheet-surface')).toContain('rounded-t-sheet sm:rounded-sheet')

    // The panel is only the thing that moves. Its height limit lives in the
    // stylesheet, and it takes no style prop: a drag writes its styles direct.
    expect(dialog).toContain('relative')
    expect(dialog).not.toContain('bg-card')
    expect(dialog).not.toContain('overflow-hidden')
    expect(html).not.toContain('max-h-[90vh]')
    expect(dialog).not.toContain('style=')

    // Under a bottom sheet the handle strip comes first, then the children.
    const bottom = render()
    expect(bottom.indexOf('cursor-grab')).toBeGreaterThan(bottom.indexOf('sheet-surface'))
    expect(bottom.indexOf('<p>Body</p>')).toBeGreaterThan(bottom.indexOf('cursor-grab'))
  })
})

/**
 * The caller rows the spec names as drag zones (section 6.3), read from
 * source: a title row marked `data-sheet-drag` moves its sheet like the
 * handle strip does. Kit's three demo sheets share one header component, so
 * its source carries the attribute once.
 */
describe('caller drag zones', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')
  const count = (source) => source.match(/\sdata-sheet-drag\b/g)?.length ?? 0

  it('marks the title rows of the sheets that have one', () => {
    const expected = {
      'src/components/settings/parts.jsx': 1,
      'src/components/ui/CategoryPickerSheet.jsx': 1,
      'src/pages/Debts.jsx': 1,
      'src/pages/Projects.jsx': 1,
      'src/pages/Repairs.jsx': 1,
      'src/components/diet/AddFoodSheet.jsx': 1,
      'src/components/goals/GoalForm.jsx': 2,
      'src/components/ui/QuickLog.jsx': 1,
      'src/components/layout/MoreSheet.jsx': 1,
      'src/dev/Kit.jsx': 1,
    }
    for (const [file, n] of Object.entries(expected)) expect(count(read(file)), file).toBe(n)
  })

  it('leaves MealCapture with the handle strip only', () => {
    expect(count(read('src/components/meals/MealCapture.jsx'))).toBe(0)
  })
})

/**
 * A mouse or pen pressed on a drag zone, slid off the panel and released
 * sends the panel no `pointerup`, and then hovers back with the same pointer
 * id. Both gesture components must drop the pointer on the first move that
 * arrives with no button down (`pointerReleased`, tested in
 * gesture.test.js), before the move is fed to the reducer. There is no DOM
 * here to hover in, so this pins the guard in the source.
 */
describe('a press that ended out of sight', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')

  /** The body of `const <name> = (e) => { ... }`, up to the next handler. */
  const handler = (source, name) => {
    const start = source.indexOf(`const ${name} = (e) => {`)
    expect(start, name).toBeGreaterThan(-1)
    const end = source.indexOf('\n  const handle', start + 1)
    return source.slice(start, end === -1 ? undefined : end)
  }

  it('Sheet drops the pointer before dragMove sees a move with no button down', () => {
    const move = handler(read('src/components/ui/Sheet.jsx'), 'handlePointerMove')
    const guard = move.indexOf('pointerReleased(e.buttons)')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(move.indexOf('dragMove('))
    expect(move.slice(guard, move.indexOf('dragMove('))).toContain('dragRef.current = null')
  })

  it('SwipeRow drops the pointer before swipeMove sees a move with no button down', () => {
    const move = handler(read('src/components/ui/SwipeRow.jsx'), 'handlePointerMove')
    const guard = move.indexOf('pointerReleased(e.buttons)')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(move.indexOf('swipeMove('))
    expect(move.slice(guard, move.indexOf('swipeMove('))).toContain('trackRef.current = null')
  })
})
