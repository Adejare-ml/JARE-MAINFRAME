import { describe, it, expect, afterEach, vi } from 'vitest'
import { haptics, PATTERNS } from '../src/lib/haptics.js'

const NAMES = ['tick', 'confirm', 'warn']

describe('haptics', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tick, confirm and warn send their own patterns', () => {
    const vibrate = vi.fn()
    vi.stubGlobal('navigator', { vibrate })

    haptics.tick()
    expect(vibrate).toHaveBeenLastCalledWith(8)
    haptics.confirm()
    expect(vibrate).toHaveBeenLastCalledWith(15)
    haptics.warn()
    expect(vibrate).toHaveBeenLastCalledWith([20, 40, 20])
    expect(vibrate).toHaveBeenCalledTimes(3)

    // Each sends what PATTERNS says, and the three are told apart.
    vibrate.mockClear()
    for (const name of NAMES) haptics[name]()
    expect(vibrate.mock.calls).toEqual(NAMES.map((name) => [PATTERNS[name]]))
    expect(new Set(NAMES.map((name) => JSON.stringify(PATTERNS[name]))).size).toBe(3)
  })

  it('exports exactly three patterns', () => {
    expect(Object.keys(PATTERNS)).toEqual(NAMES)
    expect(PATTERNS).toEqual({ tick: 8, confirm: 15, warn: [20, 40, 20] })
    expect(Object.isFrozen(PATTERNS)).toBe(true)

    // And exactly three methods, on an object, so no call site can fall
    // through to a global of the same name (window.confirm).
    expect(Object.keys(haptics)).toEqual(NAMES)
    for (const name of NAMES) expect(typeof haptics[name]).toBe('function')
    expect(Object.isFrozen(haptics)).toBe(true)
  })

  it('confirm keeps the 15ms buzz every confirmation had', () => {
    const vibrate = vi.fn()
    vi.stubGlobal('navigator', { vibrate })
    haptics.confirm()
    expect(vibrate).toHaveBeenCalledTimes(1)
    expect(vibrate).toHaveBeenCalledWith(15)

    // There is no free pattern argument any more: whatever is passed, the
    // pattern is the named one.
    haptics.confirm([10, 20, 10])
    expect(vibrate).toHaveBeenLastCalledWith(15)
  })

  it('does not throw when navigator.vibrate does not exist -- desktop and iOS Safari', () => {
    vi.stubGlobal('navigator', {})
    for (const name of NAMES) expect(() => haptics[name]()).not.toThrow()
  })

  it('does not throw when navigator itself is unavailable', () => {
    vi.stubGlobal('navigator', undefined)
    for (const name of NAMES) expect(() => haptics[name]()).not.toThrow()
  })

  it('swallows a throw from navigator.vibrate -- decoration, not a dependency', () => {
    vi.stubGlobal('navigator', {
      vibrate: () => {
        throw new Error('vibrate requires a recent user gesture')
      },
    })
    for (const name of NAMES) expect(() => haptics[name]()).not.toThrow()
  })
})
