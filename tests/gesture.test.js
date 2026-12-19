import { describe, it, expect } from 'vitest'
import {
  DECELERATION,
  VELOCITY_WINDOW_MS,
  VELOCITY_STALE_MS,
  RUBBER_BAND_C,
  AXIS_LOCK_PX,
  DRAWER_INITIAL_SLOPE,
  clamp,
  pushSample,
  velocityFrom,
  project,
  rubberBand,
  lockAxis,
  pointerReleased,
  settleDuration,
  translationOf,
} from '../src/lib/gesture.js'

describe('constants', () => {
  it('are the values the gestures were tuned with', () => {
    expect(DECELERATION).toBe(0.998)
    expect(VELOCITY_WINDOW_MS).toBe(100)
    expect(VELOCITY_STALE_MS).toBe(80)
    expect(RUBBER_BAND_C).toBe(0.55)
    expect(AXIS_LOCK_PX).toBe(10)
    // y1 / x1 of cubic-bezier(0.32, 0.72, 0, 1), the --ease-out token.
    expect(DRAWER_INITIAL_SLOPE).toBe(2.25)
    expect(DRAWER_INITIAL_SLOPE).toBeCloseTo(0.72 / 0.32, 10)
  })
})

describe('clamp', () => {
  it('bounds a value', () => {
    expect(clamp(5, 0, 10)).toBe(5)
    expect(clamp(-3, 0, 10)).toBe(0)
    expect(clamp(42, 0, 10)).toBe(10)
    expect(clamp(0, 0, 10)).toBe(0)
    expect(clamp(10, 0, 10)).toBe(10)
  })
})

describe('pushSample', () => {
  it('appends without mutating, drops samples outside the window, caps the length', () => {
    const first = [{ p: 0, t: 0 }]
    const second = pushSample(first, { p: 10, t: 50 })
    expect(second).not.toBe(first)
    expect(first).toEqual([{ p: 0, t: 0 }])
    expect(second).toEqual([{ p: 0, t: 0 }, { p: 10, t: 50 }])

    // 150 - 100 = 50: the sample at t=0 is older than the window, t=50 is on its edge.
    const third = pushSample(second, { p: 30, t: 150 })
    expect(third).toEqual([{ p: 10, t: 50 }, { p: 30, t: 150 }])
    expect(second).toHaveLength(2)

    // A custom window.
    expect(pushSample(second, { p: 30, t: 60 }, 5)).toEqual([{ p: 30, t: 60 }])

    // Thirty samples a millisecond apart all sit inside the window; only the newest 20 stay.
    let many = []
    for (let i = 0; i < 30; i++) many = pushSample(many, { p: i, t: i })
    expect(many).toHaveLength(20)
    expect(many[0]).toEqual({ p: 10, t: 10 })
    expect(many.at(-1)).toEqual({ p: 29, t: 29 })
  })

  it('returns the same array for a non-finite sample', () => {
    const samples = [{ p: 0, t: 0 }]
    expect(pushSample(samples, { p: NaN, t: 10 })).toBe(samples)
    expect(pushSample(samples, { p: 5, t: Infinity })).toBe(samples)
    expect(pushSample(samples, { p: undefined, t: 10 })).toBe(samples)
    expect(pushSample(samples, { p: 5, t: undefined })).toBe(samples)
    expect(samples).toEqual([{ p: 0, t: 0 }])
  })
})

describe('velocityFrom', () => {
  it('is zero for fewer than two samples', () => {
    expect(velocityFrom([])).toBe(0)
    expect(velocityFrom([{ p: 40, t: 10 }])).toBe(0)
    expect(velocityFrom([{ p: 40, t: 10 }], 12)).toBe(0)
  })

  it('is distance over time across the window', () => {
    const samples = [{ p: 0, t: 0 }, { p: 10, t: 20 }, { p: 50, t: 100 }]
    expect(velocityFrom(samples)).toBe(0.5)
    expect(velocityFrom(samples, 110)).toBe(0.5)
  })

  it('is negative moving up', () => {
    expect(velocityFrom([{ p: 300, t: 0 }, { p: 260, t: 80 }], 80)).toBe(-0.5)
  })

  it('is zero when the last sample is stale', () => {
    const samples = [{ p: 0, t: 0 }, { p: 50, t: 100 }]
    // Exactly at the limit still counts; a millisecond past it the finger had stopped.
    expect(velocityFrom(samples, 100 + VELOCITY_STALE_MS)).toBe(0.5)
    expect(velocityFrom(samples, 100 + VELOCITY_STALE_MS + 1)).toBe(0)
  })

  it('is zero for a zero time span', () => {
    expect(velocityFrom([{ p: 0, t: 40 }, { p: 30, t: 40 }])).toBe(0)
    expect(velocityFrom([{ p: 0, t: 40 }, { p: 30, t: 30 }])).toBe(0)
  })
})

describe('project', () => {
  it("matches Apple's formula", () => {
    expect(project(0, 1)).toBeCloseTo(499, 6)
    expect(project(100, -0.2)).toBeCloseTo(0.2, 6)
    // An explicit deceleration: 0.99 / 0.01 = 99.
    expect(project(10, 2, 0.99)).toBeCloseTo(208, 6)
  })

  it('returns the position at zero velocity', () => {
    expect(project(137, 0)).toBe(137)
  })
})

describe('rubberBand', () => {
  it('is zero at or below zero, grows monotonically, never reaches the dimension', () => {
    expect(rubberBand(0, 96)).toBe(0)
    expect(rubberBand(-20, 96)).toBe(0)
    expect(rubberBand(50, 96)).toBeCloseTo(21.4, 1)

    let last = 0
    for (const d of [1, 10, 50, 96, 500, 5000, 1e6]) {
      const r = rubberBand(d, 96)
      expect(r).toBeGreaterThan(last)
      expect(r).toBeLessThan(96)
      expect(r).toBeLessThan(d)
      last = r
    }
    // A stiffer constant moves less.
    expect(rubberBand(50, 96, 0.2)).toBeLessThan(rubberBand(50, 96))
  })
})

describe('lockAxis', () => {
  it('is null inside 10px', () => {
    expect(lockAxis(0, 0)).toBe(null)
    expect(lockAxis(9, 0)).toBe(null)
    expect(lockAxis(0, -9.9)).toBe(null)
    expect(lockAxis(7, 7)).toBe(null) // hypot 9.9
    expect(lockAxis(3, 3, 4)).not.toBe(null) // a custom threshold
  })

  it('locks x for a horizontal move, y for a vertical one, y on a tie', () => {
    expect(lockAxis(10, 0)).toBe('x')
    expect(lockAxis(-14, 5)).toBe('x')
    expect(lockAxis(0, 10)).toBe('y')
    expect(lockAxis(4, -12)).toBe('y')
    expect(lockAxis(8, 8)).toBe('y')
    expect(lockAxis(-8, 8)).toBe('y')
  })
})

describe('pointerReleased', () => {
  it('is true only for a move that arrives with no button down', () => {
    // A mouse or pen moving with nothing pressed: the press ended somewhere
    // the element could not see it.
    expect(pointerReleased(0)).toBe(true)
    // A finger or pen in contact, or the left button held.
    expect(pointerReleased(1)).toBe(false)
    // Any other button or combination is still a press.
    expect(pointerReleased(2)).toBe(false)
    expect(pointerReleased(5)).toBe(false)
    // An event that does not say (a synthetic one) is not taken as a release.
    expect(pointerReleased(undefined)).toBe(false)
    expect(pointerReleased(null)).toBe(false)
    expect(pointerReleased(NaN)).toBe(false)
  })
})

describe('settleDuration', () => {
  it('hands off velocity', () => {
    // 2.25 * 300 / 3: the transition starts at the speed the finger left at.
    expect(settleDuration({ distance: 300, speedToward: 3 })).toBe(225)
    expect(settleDuration({ distance: -300, speedToward: 3 })).toBe(225)
    // A linear curve (slope 1) needs less time for the same hand-off.
    expect(settleDuration({ distance: 300, speedToward: 2, slope: 1 })).toBe(150)
  })

  it('clamps to min and max', () => {
    expect(settleDuration({ distance: 20, speedToward: 5 })).toBe(120)
    expect(settleDuration({ distance: 600, speedToward: 0.5 })).toBe(260)
    expect(settleDuration({ distance: 20, speedToward: 5, min: 100, max: 200 })).toBe(100)
    expect(settleDuration({ distance: 600, speedToward: 0.5, min: 100, max: 200 })).toBe(200)
  })

  it('uses max when moving away or still', () => {
    expect(settleDuration({ distance: 100, speedToward: 0 })).toBe(260)
    expect(settleDuration({ distance: 100, speedToward: -2 })).toBe(260)
    expect(settleDuration({ distance: 100, speedToward: 0.01 })).toBe(260)
    expect(settleDuration({ distance: 100, speedToward: -2, min: 120, max: 180 })).toBe(180)
  })

  it('is zero for no distance', () => {
    expect(settleDuration({ distance: 0, speedToward: 3 })).toBe(0)
    expect(settleDuration({ distance: 0.4, speedToward: 0 })).toBe(0)
    expect(settleDuration({ distance: -0.4, speedToward: 1 })).toBe(0)
    expect(settleDuration({ distance: 0.5, speedToward: 0 })).toBe(260)
  })
})

describe('translationOf', () => {
  it('reads matrix, matrix3d and none', () => {
    expect(translationOf('none')).toEqual({ x: 0, y: 0 })
    expect(translationOf('')).toEqual({ x: 0, y: 0 })
    expect(translationOf(undefined)).toEqual({ x: 0, y: 0 })
    expect(translationOf(null)).toEqual({ x: 0, y: 0 })
    expect(translationOf('rotate(4deg)')).toEqual({ x: 0, y: 0 })
    expect(translationOf('matrix(1, 0, 0, 1)')).toEqual({ x: 0, y: 0 })
    expect(translationOf('matrix(1, 0, 0, 1, oops, 3)')).toEqual({ x: 0, y: 0 })
    expect(translationOf('matrix(1, 0, 0, 1, -24, 132.5)')).toEqual({ x: -24, y: 132.5 })
    expect(translationOf('matrix(1,0,0,1,0,40)')).toEqual({ x: 0, y: 40 })
    expect(translationOf('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 12, -80, 0, 1)')).toEqual({ x: 12, y: -80 })
    expect(translationOf('matrix(1, 0, 0, 1, 1e-7, 2e1)')).toEqual({ x: 1e-7, y: 20 })
  })
})
