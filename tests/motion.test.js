import { describe, it, expect, afterEach, vi } from 'vitest'
import { prefersReducedMotion, isWideViewport, writeStyles } from '../src/lib/motion.js'

const REDUCED = '(prefers-reduced-motion: reduce)'
const WIDE = '(min-width: 40rem)'

/** A window whose matchMedia matches exactly the listed queries. */
const windowMatching = (...queries) => ({ matchMedia: vi.fn((q) => ({ matches: queries.includes(q) })) })

describe('motion helpers', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('prefersReducedMotion and isWideViewport read matchMedia and survive its absence or a throw', () => {
    const reduced = windowMatching(REDUCED)
    expect(prefersReducedMotion(reduced)).toBe(true)
    expect(reduced.matchMedia).toHaveBeenCalledWith(REDUCED)
    expect(isWideViewport(reduced)).toBe(false)
    expect(reduced.matchMedia).toHaveBeenLastCalledWith(WIDE)

    const wide = windowMatching(WIDE)
    expect(isWideViewport(wide)).toBe(true)
    expect(prefersReducedMotion(wide)).toBe(false)

    // No matchMedia, no window at all (this suite runs in Node), a throwing matchMedia.
    const throwing = {
      matchMedia: () => {
        throw new Error('no media queries here')
      },
    }
    for (const read of [prefersReducedMotion, isWideViewport]) {
      expect(read({})).toBe(false)
      expect(read()).toBe(false)
      expect(read(null)).toBe(false)
      expect(read(throwing)).toBe(false)
      expect(read({ matchMedia: () => undefined })).toBe(false)
    }

    // With no argument they read the global window.
    vi.stubGlobal('window', windowMatching(REDUCED, WIDE))
    expect(prefersReducedMotion()).toBe(true)
    expect(isWideViewport()).toBe(true)
  })

  it('writeStyles assigns onto style and ignores a missing element', () => {
    const el = { style: { transform: 'translate3d(0, 40px, 0)', opacity: '0.5' } }
    writeStyles(el, { transform: '', transition: 'none' })
    expect(el.style).toEqual({ transform: '', opacity: '0.5', transition: 'none' })

    expect(() => writeStyles(null, { transform: '' })).not.toThrow()
    expect(() => writeStyles(undefined, { transform: '' })).not.toThrow()
    expect(() => writeStyles(el, null)).not.toThrow()
    expect(() => writeStyles(el, undefined)).not.toThrow()
    expect(el.style).toEqual({ transform: '', opacity: '0.5', transition: 'none' })
  })
})
