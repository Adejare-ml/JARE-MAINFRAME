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
})
