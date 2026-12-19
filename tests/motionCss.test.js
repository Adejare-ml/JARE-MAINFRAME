import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * The motion rules, read from the stylesheet's source text.
 *
 * Rule assertions are scoped to the Motion section of src/index.css, from its
 * banner to the end of the file, so styles added outside it cannot turn these
 * red.
 */
const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')
const css = read('src/index.css')

const MOTION_BANNER = 'Motion (docs/design-system.md'
const bannerAt = css.indexOf(MOTION_BANNER)
/** The Motion section, comments removed so prose never reads as a rule. */
const motion = css.slice(bannerAt).replace(/\/\*[\s\S]*?\*\//g, '')

/**
 * Split CSS text into its top-level blocks: `{ prelude, body }`, where the
 * prelude is a selector list or an at-rule and the body is the text between
 * its braces (nested blocks included).
 */
function blocks(text) {
  const out = []
  let i = 0
  let start = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === ';') {
      start = i + 1
    } else if (ch === '{') {
      let depth = 1
      let j = i + 1
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth++
        else if (text[j] === '}') depth--
        j++
      }
      out.push({ prelude: text.slice(start, i).trim().replace(/\s+/g, ' '), body: text.slice(i + 1, j - 1) })
      i = j
      start = j
      continue
    }
    i++
  }
  return out
}

/** A block's own declarations, as `{ property: value }`, nested blocks dropped. */
function declarations(body) {
  let own = body
  for (const nested of blocks(body)) own = own.replace(`{${nested.body}}`, ';')
  const out = {}
  for (const part of own.split(';')) {
    const at = part.indexOf(':')
    if (at === -1 || part.trim().startsWith('@')) continue
    out[part.slice(0, at).trim()] = part.slice(at + 1).trim().replace(/\s+/g, ' ')
  }
  return out
}

const selectorsOf = (prelude) => prelude.split(',').map((s) => s.trim())
/** Style rules (not at-rules) in `text` whose selector list names `selector` exactly. */
const rulesFor = (text, selector) =>
  blocks(text).filter((b) => !b.prelude.startsWith('@') && selectorsOf(b.prelude).includes(selector))

const reducedMotion = blocks(motion).filter((b) => b.prelude === '@media (prefers-reduced-motion: reduce)')

describe('motion CSS', () => {
  it('has a Motion section and one reduced-motion block inside it', () => {
    expect(bannerAt).toBeGreaterThan(-1)
    expect(reducedMotion).toHaveLength(1)
  })

  it("reduced motion turns the sheet's movement off", () => {
    const rules = rulesFor(reducedMotion[0].body, '.sheet-panel')
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.some((r) => declarations(r.body).transform === 'none')).toBe(true)
  })

  it('a centred dialog fades and does not slide', () => {
    const rules = rulesFor(motion, '.sheet-panel[data-center="true"]')
    expect(rules.length).toBeGreaterThan(0)
    const decl = Object.assign({}, ...rules.map((r) => declarations(r.body)))
    expect(decl.transform).toBe('none')
    expect(decl.transition).toMatch(/^opacity\b/)
    expect(decl.transition).not.toMatch(/transform/)
  })

  it('declares the enter curve and keeps the drawer curve', () => {
    expect(css).toContain('--ease-enter: cubic-bezier(0.23, 1, 0.32, 1);')
    expect(css).toContain('--ease-out: cubic-bezier(0.32, 0.72, 0, 1);')
  })

  it('never eases in', () => {
    expect(motion).not.toMatch(/ease-in(?!-out)/)
    expect(css).not.toMatch(/--ease-in\b/)
  })

  it('no duration token is over 300ms and the sheet exits faster than it enters', () => {
    const tokens = Object.fromEntries([...css.matchAll(/(--dur-[a-z-]+):\s*(\d+)ms;/g)].map((m) => [m[1], Number(m[2])]))
    expect(Object.keys(tokens)).toEqual(expect.arrayContaining(['--dur-press', '--dur-state', '--dur-sheet', '--dur-sheet-exit']))
    for (const ms of Object.values(tokens)) expect(ms).toBeLessThanOrEqual(300)
    expect(tokens['--dur-sheet-exit']).toBeLessThan(tokens['--dur-sheet'])
  })

  it('transitions touch only transform, opacity and stroke-dashoffset', () => {
    const allowed = new Set(['transform', 'opacity', 'stroke-dashoffset', 'none'])
    const shorthands = [...motion.matchAll(/transition:\s*([^;{}]+);/g)].map((m) => m[1])
    expect(shorthands.length).toBeGreaterThan(0)
    for (const value of shorthands) {
      for (const part of value.split(',')) expect(allowed).toContain(part.trim().split(/\s+/)[0])
    }
    for (const m of motion.matchAll(/transition-property:\s*([^;{}]+);/g)) {
      for (const part of m[1].split(',')) expect(allowed).toContain(part.trim())
    }
  })

  it('nothing scales from zero', () => {
    expect(motion).not.toMatch(/scale(?:3d|[XY])?\(\s*0(?:\.0*)?\s*[,)]/)
  })

  it('--nav-height includes the safe-area inset', () => {
    expect(css).toContain('--nav-bar-height: 3.5rem;')
    expect(css).toContain('--nav-height: calc(var(--nav-bar-height) + env(safe-area-inset-bottom, 0px));')
  })

  it('the row hover is gated to fine pointers', () => {
    const hovers = (text) => blocks(text).filter((b) => !b.prelude.startsWith('@') && b.prelude.includes('.press-surface:hover'))
    // Never at the top level, where a touch screen would leave the row lit.
    expect(hovers(motion)).toEqual([])
    const GATE = '@media (hover: hover) and (pointer: fine)'
    const atRules = blocks(motion).filter((b) => b.prelude.startsWith('@'))
    const gated = atRules.filter((b) => b.prelude === GATE)
    expect(gated.flatMap((b) => hovers(b.body)).length).toBeGreaterThan(0)
    // No other at-rule may carry it either: not even the reduced-motion block.
    const elsewhere = atRules.filter((b) => b.prelude !== GATE && b.body.includes('.press-surface:hover'))
    expect(elsewhere.map((b) => b.prelude)).toEqual([])
  })

  it('reduced-motion sheets fade in 120ms or less, centred dialogs included', () => {
    const body = reducedMotion[0].body
    const declFor = (selector) => {
      const rules = rulesFor(body, selector)
      expect(rules.length, selector).toBeGreaterThan(0)
      return Object.assign({}, ...rules.map((r) => declarations(r.body)))
    }
    const fadeMs = (decl) => Number(/^opacity (\d+)ms\b/.exec(decl.transition ?? '')?.[1] ?? NaN)

    for (const selector of ['.sheet-panel', '.sheet-panel[data-center="true"]']) {
      const decl = declFor(selector)
      expect(decl.transform, selector).toBe('none')
      expect(fadeMs(decl), selector).toBeGreaterThan(0)
      expect(fadeMs(decl), selector).toBeLessThanOrEqual(120)
    }
    for (const selector of ['.sheet-panel[data-state="closing"]', '.sheet-panel[data-center="true"][data-state="closing"]']) {
      const decl = declFor(selector)
      expect(decl.opacity, selector).toBe('0')
      expect(parseInt(decl['transition-duration'], 10), selector).toBeGreaterThan(0)
      expect(parseInt(decl['transition-duration'], 10), selector).toBeLessThanOrEqual(120)
    }
    const scrim = declFor('.sheet-scrim')
    expect(fadeMs(scrim)).toBeGreaterThan(0)
    expect(fadeMs(scrim)).toBeLessThanOrEqual(120)
    const scrimClosing = declFor('.sheet-scrim[data-state="closing"]')
    expect(parseInt(scrimClosing['transition-duration'], 10)).toBeGreaterThan(0)
    expect(parseInt(scrimClosing['transition-duration'], 10)).toBeLessThanOrEqual(120)
  })

  it('sheet scroll containment is on the surface only', () => {
    const rules = rulesFor(motion, '.sheet-surface')
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.some((r) => declarations(r.body)['overscroll-behavior'] === 'contain')).toBe(true)
    // A descendant rule would cut scroll chaining between a sheet's own scrollers.
    expect(motion).not.toMatch(/\.sheet-surface\s+\*/)
  })

  it('the filler under a bottom sheet overlaps the surface past its border', () => {
    const rules = rulesFor(motion, '.sheet-panel[data-anchor^="bottom"]::after')
    expect(rules).toHaveLength(1)
    const filler = declarations(rules[0].body)
    expect(filler.background).toBe('var(--color-card)')
    // The surface's bottom border is 1px. Starting exactly on it leaves a
    // hairline while the sheet is rubber-banded to a fractional offset: the
    // two anti-aliased edges coincide and the border shows through. One
    // pixel more, over the surface's own card colour, hides it.
    expect(filler.top).toBe('calc(100% - 2px)')
  })

  it("a parent's spacing utility cannot move the sheet off the viewport edge", () => {
    // Sheet renders in place, so a caller's `space-y-3` parent gives its
    // fixed scrim and wrap a 12px bottom margin, and `inset-0` plus a margin
    // ends 12px short of the bottom. An unlayered rule beats the utility.
    for (const selector of ['.sheet-scrim', '.sheet-wrap']) {
      const rules = rulesFor(motion, selector)
      expect(rules.some((r) => declarations(r.body).margin === '0'), selector).toBe(true)
    }
    // Outside any @layer, or the utilities layer would still win.
    const layered = blocks(css).filter((b) => b.prelude.startsWith('@layer'))
    for (const layer of layered) expect(layer.body).not.toMatch(/\.sheet-wrap/)
  })

  it('offsets derive from --nav-height', () => {
    const files = [
      'src/components/ui/QuickLog.jsx',
      'src/components/ui/ToastContainer.jsx',
      'src/components/layout/Layout.jsx',
      'src/pages/Transactions.jsx',
    ]
    for (const file of files) {
      const source = read(file)
      expect(source, file).toContain('var(--nav-height)')
      // The fixed distances these replaced, which ignored the safe-area inset.
      for (const old of ['bottom-20', 'bottom-36', 'pb-40']) expect(source, `${file} ${old}`).not.toContain(old)
    }
  })
})
