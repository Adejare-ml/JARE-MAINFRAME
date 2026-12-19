import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import Kit from '../src/dev/Kit.jsx'

/**
 * The DEV-only design kit at /__kit, rendered to a string (no DOM in this
 * suite). It pins what scripts/shots.mjs and the thumb-pass demos rely on:
 * the one button `--open kit` clicks, and the panels that show the amount
 * field and the swipe row. Closed sheets render nothing, so their copy is
 * read from source.
 */
const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/__kit'] }, createElement(Kit)))
const source = readFileSync(new URL('../src/dev/Kit.jsx', import.meta.url), 'utf8')

/** The visible text of every button in the markup. */
const buttonNames = () =>
  [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map((m) => m[1].replace(/<[^>]*>/g, '').trim())

/** The markup of the panel whose header label is `label`, up to the next panel. */
const panel = (label) => {
  const start = html.indexOf(`>${label}<`)
  if (start < 0) return ''
  const next = html.indexOf('<section', start)
  return html.slice(start, next < 0 ? undefined : next)
}

describe('Kit', () => {
  it('keeps exactly one button named Open sheet, beside the two other shapes', () => {
    const names = buttonNames()
    // `shots --open kit` clicks the button with exactly this name.
    expect(names.filter((n) => n === 'Open sheet')).toHaveLength(1)
    expect(names.filter((n) => n.includes('Open sheet'))).toHaveLength(1)
    expect(names).toContain('Card on desktop')
    expect(names).toContain('Centred dialog')
    const at = (n) => names.indexOf(n)
    expect(at('Card on desktop')).toBeGreaterThan(at('Open sheet'))
    expect(at('Centred dialog')).toBeGreaterThan(at('Card on desktop'))
  })

  it('opens the two other shapes as desktopCenter and alwaysCenter sheets', () => {
    expect(source.match(/<Sheet\b/g)).toHaveLength(3)
    expect(source.match(/<Sheet\b[^>]*\bdesktopCenter\b/g)).toHaveLength(1)
    expect(source.match(/<Sheet\b[^>]*\balwaysCenter\b/g)).toHaveLength(1)
  })

  it('tells how the example sheet is dismissed, by its header', () => {
    expect(source).toContain('Drag the header down or flick it, tap the scrim, or press Escape.')
    expect(source).not.toContain('Drag the handle down')
  })

  it('shows the amount field with its canonical value beside it', () => {
    const amount = panel('Amount field')
    expect(amount).toContain('amount-field')
    expect(amount).toMatch(/<input\b[^>]*\sinputMode="decimal"/i)
    expect(amount).toMatch(/<p class="[^"]*\btype-data\b[^"]*">[^<]*Canonical value/)
  })

  it('shows three swipe rows, each with a danger action over a solid row', () => {
    const swipe = panel('Swipe row')
    expect(swipe.match(/swipe-row-slide/g)).toHaveLength(3)
    // 80px actions, the SwipeRow default.
    expect(swipe.match(/style="width:80px"/g)).toHaveLength(3)
    expect(swipe.match(/<button\b[^>]*class="[^"]*\bw-full\b[^"]*\bbg-danger\b[^"]*"/g)).toHaveLength(3)
    // The row over the action needs a surface, or the action shows through.
    expect(swipe.match(/swipe-row-slide relative"><div class="bg-card"/g)).toHaveLength(3)
    expect(swipe).toMatch(/<p class="[^"]*\btype-data\b[^"]*">Touch only: use a phone or DevTools touch emulation\.<\/p>/)
  })

  it('does not reorder the panels that were there', () => {
    const order = ['Readouts', 'Money and stats', 'List rows', 'Buttons', 'Fields', 'Segmented, progress, status', 'Tones', 'Empty and loading', 'Toast and sheet', 'Type scale', 'Glyphs']
    const at = order.map((label) => html.indexOf(`>${label}<`))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })
})
