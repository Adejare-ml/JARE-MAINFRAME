import { describe, it, expect, vi } from 'vitest'
import { rubberBand } from '../src/lib/gesture.js'
import {
  resolveSwipe,
  DEFAULT_MIN_DISTANCE,
  DEFAULT_MAX_OFF_AXIS_RATIO,
  DEFAULT_MAX_DURATION_MS,
  REVEAL_FRACTION,
  ROW_FLICK_VELOCITY,
  ROW_FLICK_MIN_TRAVEL,
  ROW_SETTLE_MIN_MS,
  ROW_SETTLE_MAX_MS,
  swipeOffset,
  swipeBegin,
  swipeMove,
  swipeReleaseTarget,
  swipeEnd,
} from '../src/lib/swipeGesture.js'

const point = (x, y, t) => ({ x, y, t })

describe('resolveSwipe', () => {
  it('resolves a clear leftward swipe', () => {
    expect(resolveSwipe(point(200, 100, 0), point(100, 102, 150))).toBe('left')
  })

  it('resolves a clear rightward swipe', () => {
    expect(resolveSwipe(point(100, 100, 0), point(200, 98, 150))).toBe('right')
  })

  it('rejects a mostly-vertical movement -- a scroll, not a swipe', () => {
    // Same horizontal distance as the clear cases above, but with vertical
    // drift past the tolerance, so this must not fight the page's own scroll.
    expect(resolveSwipe(point(100, 100, 0), point(200, 250, 150))).toBe(null)
  })

  it('rejects a movement shorter than the tap-to-expand gesture already owns', () => {
    expect(resolveSwipe(point(100, 100, 0), point(130, 100, 100))).toBe(null)
  })

  it('rejects a slow drag that exceeds the duration budget', () => {
    expect(resolveSwipe(point(200, 100, 0), point(100, 100, 900))).toBe(null)
  })

  it('resolves exactly at the minimum distance threshold', () => {
    expect(resolveSwipe(point(200, 100, 0), point(200 - DEFAULT_MIN_DISTANCE, 100, 150))).toBe('left')
  })

  it('rejects one pixel short of the minimum distance threshold', () => {
    expect(resolveSwipe(point(200, 100, 0), point(200 - DEFAULT_MIN_DISTANCE + 1, 100, 150))).toBe(null)
  })

  it('resolves exactly at the duration budget', () => {
    expect(resolveSwipe(point(200, 100, 0), point(100, 100, DEFAULT_MAX_DURATION_MS))).toBe('left')
  })

  it('rejects one millisecond past the duration budget', () => {
    expect(resolveSwipe(point(200, 100, 0), point(100, 100, DEFAULT_MAX_DURATION_MS + 1))).toBe(null)
  })

  it('resolves exactly at the off-axis ratio boundary', () => {
    const dx = 100
    const dy = dx * DEFAULT_MAX_OFF_AXIS_RATIO
    expect(resolveSwipe(point(200, 100, 0), point(200 - dx, 100 + dy, 150))).toBe('left')
  })

  it('rejects a hair past the off-axis ratio boundary', () => {
    const dx = 100
    const dy = dx * DEFAULT_MAX_OFF_AXIS_RATIO + 1
    expect(resolveSwipe(point(200, 100, 0), point(200 - dx, 100 + dy, 150))).toBe(null)
  })

  it('never throws on missing or malformed points', () => {
    expect(resolveSwipe(null, point(0, 0, 0))).toBe(null)
    expect(resolveSwipe(point(0, 0, 0), null)).toBe(null)
    expect(resolveSwipe(undefined, undefined)).toBe(null)
    expect(resolveSwipe({ x: 'a', y: 0, t: 0 }, point(100, 0, 100))).toBe(null)
  })
})

// ---- The finger-following row swipe (SwipeRow) ----

const W = 80
/** A touch that went down at (200, 100) at t=0. */
const touch = () => swipeBegin({ x: 200, y: 100, t: 0, pointerId: 3, pointerType: 'touch' })

/**
 * A claimed swipe on a row that was at `startOffset`, now `travel` px from
 * the lock and moving at `velocity` px/ms when released at t=1000. Built
 * through the real reducers: 12px of slop to the left, the lock, then two
 * samples 50ms apart inside the velocity window.
 */
function swiping(travel, velocity = 0, startOffset = 0) {
  let state = swipeBegin({ x: 200, y: 100, t: 0, pointerId: 1, pointerType: 'touch' })
  state = swipeMove(state, { x: 188, y: 100, t: 0 }, { actionWidth: W, readOffset: () => startOffset })
  state = swipeMove(state, { x: 188 + travel - velocity * 50, y: 100, t: 950 }, { actionWidth: W })
  state = swipeMove(state, { x: 188 + travel, y: 100, t: 1000 }, { actionWidth: W })
  return state
}
const ROW_RELEASE_T = 1000

describe('row swipe constants', () => {
  it('are the tuned thresholds', () => {
    expect(REVEAL_FRACTION).toBe(0.5)
    expect(ROW_FLICK_VELOCITY).toBe(0.3)
    expect(ROW_FLICK_MIN_TRAVEL).toBe(24)
    expect(ROW_SETTLE_MIN_MS).toBe(120)
    expect(ROW_SETTLE_MAX_MS).toBe(180)
  })
})

describe('swipeBegin', () => {
  it('ignores a mouse and accepts touch and pen', () => {
    expect(swipeBegin({ x: 1, y: 2, t: 0, pointerId: 1, pointerType: 'mouse' })).toBe(null)
    for (const pointerType of ['touch', 'pen']) {
      expect(swipeBegin({ x: 200, y: 100, t: 5, pointerId: 3, pointerType })).toEqual({
        phase: 'pending',
        pointerId: 3,
        x0: 200,
        y0: 100,
        baseX: 200,
        startOffset: 0,
        raw: 0,
        offset: 0,
        samples: [],
      })
    }
  })
})

describe('swipeOffset', () => {
  it('is 1:1 inside the action width and resisted beyond both ends', () => {
    expect(swipeOffset(0, W)).toBe(0)
    expect(swipeOffset(-1, W)).toBe(-1)
    expect(swipeOffset(-37.5, W)).toBe(-37.5)
    expect(swipeOffset(-W, W)).toBe(-W)

    // Dragged right on a closed row: follows, but less than the finger.
    expect(swipeOffset(30, W)).toBeCloseTo(rubberBand(30, W), 10)
    expect(swipeOffset(30, W)).toBeGreaterThan(0)
    expect(swipeOffset(30, W)).toBeLessThan(30)

    // Dragged past the action: follows on, resisted, and never a second width.
    expect(swipeOffset(-W - 40, W)).toBeCloseTo(-(W + rubberBand(40, W)), 10)
    expect(swipeOffset(-W - 40, W)).toBeLessThan(-W)
    expect(swipeOffset(-W - 40, W)).toBeGreaterThan(-W - 40)
    expect(swipeOffset(-10000, W)).toBeGreaterThan(-2 * W)
    expect(swipeOffset(10000, W)).toBeLessThan(W)

    // Continuous at both ends.
    expect(swipeOffset(0.001, W)).toBeCloseTo(0, 2)
    expect(swipeOffset(-W - 0.001, W)).toBeCloseTo(-W, 2)
  })
})

describe('swipeMove', () => {
  it('stays pending inside the slop', () => {
    const state = touch()
    expect(swipeMove(state, { x: 194, y: 103, t: 10 }, { actionWidth: W })).toBe(state)
  })

  it('ignores a vertical gesture for good', () => {
    const readOffset = vi.fn(() => 0)
    const state = touch()
    const scrolling = swipeMove(state, { x: 202, y: 115, t: 20 }, { actionWidth: W, readOffset })
    expect(scrolling.phase).toBe('scrolling')
    expect(readOffset).not.toHaveBeenCalled()
    expect(state.phase).toBe('pending')

    // Whatever the finger does afterwards, the row does not move.
    const later = swipeMove(scrolling, { x: 80, y: 116, t: 40 }, { actionWidth: W, readOffset })
    expect(later).toBe(scrolling)
    expect(later.offset).toBe(0)
    expect(swipeEnd(later, { t: 60, actionWidth: W })).toEqual({ target: null })
  })

  it('re-bases at the lock so the row does not jump', () => {
    const claimed = swipeMove(touch(), { x: 188, y: 101, t: 16 }, { actionWidth: W })
    expect(claimed).toMatchObject({ phase: 'swiping', pointerId: 3, x0: 200, y0: 100, baseX: 188, startOffset: 0, raw: 0, offset: 0 })
    expect(claimed.samples).toEqual([{ p: 188, t: 16 }])

    // The 12px of slop is not replayed: from here the row tracks 1:1.
    const moved = swipeMove(claimed, { x: 168, y: 104, t: 32 }, { actionWidth: W })
    expect(moved).toMatchObject({ phase: 'swiping', raw: -20, offset: -20 })
    expect(moved.samples).toEqual([{ p: 188, t: 16 }, { p: 168, t: 32 }])
    expect(claimed.samples).toHaveLength(1)

    // Past the action width, and to the right of closed, it is resisted.
    const past = swipeMove(moved, { x: 68, y: 104, t: 48 }, { actionWidth: W })
    expect(past.raw).toBe(-120)
    expect(past.offset).toBeCloseTo(swipeOffset(-120, W), 10)
    const right = swipeMove(moved, { x: 218, y: 104, t: 48 }, { actionWidth: W })
    expect(right.raw).toBe(30)
    expect(right.offset).toBeCloseTo(rubberBand(30, W), 10)
  })

  it("starts from the row's current offset, read at the claim", () => {
    const readOffset = vi.fn(() => -80)
    let state = touch()
    state = swipeMove(state, { x: 205, y: 100, t: 8 }, { actionWidth: W, readOffset })
    expect(readOffset).not.toHaveBeenCalled()

    // An open row, grabbed and pushed right.
    state = swipeMove(state, { x: 212, y: 100, t: 16 }, { actionWidth: W, readOffset })
    expect(readOffset).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ phase: 'swiping', baseX: 212, startOffset: -80, raw: -80, offset: -80 })

    state = swipeMove(state, { x: 242, y: 100, t: 32 }, { actionWidth: W, readOffset })
    expect(readOffset).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ raw: -50, offset: -50 })

    // A reading outside the row's range (mid-overshoot) is held inside it.
    const over = swipeMove(touch(), { x: 188, y: 100, t: 16 }, { actionWidth: W, readOffset: () => -97 })
    expect(over).toMatchObject({ startOffset: -80, raw: -80, offset: -80 })
    const under = swipeMove(touch(), { x: 188, y: 100, t: 16 }, { actionWidth: W, readOffset: () => 6 })
    expect(under).toMatchObject({ startOffset: 0, raw: 0, offset: 0 })
  })
})

describe('swipeReleaseTarget', () => {
  it('opens past half', () => {
    expect(swipeReleaseTarget({ offset: -41, velocity: 0, travel: -41, actionWidth: W })).toBe('open')
    expect(swipeReleaseTarget({ offset: -W * REVEAL_FRACTION, velocity: 0, travel: -40, actionWidth: W })).toBe('open')
  })

  it('closes short of half', () => {
    expect(swipeReleaseTarget({ offset: -39, velocity: 0, travel: -39, actionWidth: W })).toBe('closed')
    expect(swipeReleaseTarget({ offset: 0, velocity: 0, travel: 0, actionWidth: W })).toBe('closed')
    // A leftward drift under the flick speed does not open it early.
    expect(swipeReleaseTarget({ offset: -30, velocity: -0.29, travel: -30, actionWidth: W })).toBe('closed')
  })

  it('opens on a left flick with 24px of travel', () => {
    expect(
      swipeReleaseTarget({ offset: -24, velocity: -ROW_FLICK_VELOCITY, travel: -ROW_FLICK_MIN_TRAVEL, actionWidth: W }),
    ).toBe('open')
    expect(swipeReleaseTarget({ offset: -30, velocity: -0.8, travel: -30, actionWidth: W })).toBe('open')
  })

  it('does not open on a fast 10px twitch', () => {
    expect(swipeReleaseTarget({ offset: -10, velocity: -1, travel: -10, actionWidth: W })).toBe('closed')
    expect(swipeReleaseTarget({ offset: -23, velocity: -1, travel: -23, actionWidth: W })).toBe('closed')
  })

  it('closes an open row on a right flick', () => {
    // Still past half when released, but thrown shut.
    expect(swipeReleaseTarget({ offset: -50, velocity: 0.5, travel: 30, actionWidth: W })).toBe('closed')
    // The same place without the flick, or with too little travel, stays open.
    expect(swipeReleaseTarget({ offset: -50, velocity: 0.1, travel: 30, actionWidth: W })).toBe('open')
    expect(swipeReleaseTarget({ offset: -60, velocity: 0.5, travel: 20, actionWidth: W })).toBe('open')
  })
})

describe('swipeEnd', () => {
  it('returns a null target for a tap', () => {
    expect(swipeEnd(touch(), { t: 80, actionWidth: W })).toEqual({ target: null })
    // Still inside the slop when it lifted.
    const pending = swipeMove(touch(), { x: 196, y: 102, t: 30 }, { actionWidth: W })
    expect(swipeEnd(pending, { t: 80, actionWidth: W })).toEqual({ target: null })
    // A mouse never began.
    expect(swipeEnd(null, { t: 80, actionWidth: W })).toEqual({ target: null })
  })

  it('measures travel from the lock, not from pointer-down', () => {
    // 12px of slop, then 18px more at flick speed: 30px from pointer-down,
    // but only 18px of committed travel, so it is not a flick and not past half.
    let state = touch()
    state = swipeMove(state, { x: 188, y: 100, t: 0 }, { actionWidth: W })
    state = swipeMove(state, { x: 170, y: 100, t: 30 }, { actionWidth: W })
    const result = swipeEnd(state, { t: 30, actionWidth: W })
    expect(result.velocity).toBeCloseTo(-0.6, 10)
    expect(result.target).toBe('closed')
    expect(result.offset).toBe(0)

    // The same flick with 24px of travel from the lock does open.
    let further = touch()
    further = swipeMove(further, { x: 188, y: 100, t: 0 }, { actionWidth: W })
    further = swipeMove(further, { x: 164, y: 100, t: 40 }, { actionWidth: W })
    expect(swipeEnd(further, { t: 40, actionWidth: W }).target).toBe('open')

    // On a row that was open, travel is the finger's, not the row's offset.
    const shut = swipeEnd(swiping(30, 0.5, -W), { t: ROW_RELEASE_T, actionWidth: W })
    expect(shut.target).toBe('closed')
  })

  it('returns the target offset and a duration within 120 to 180ms', () => {
    // A flick open from -50: 30px to go at 0.45 px/ms hands off as 2.25 * 30 / 0.45.
    const flick = swipeEnd(swiping(-50, -0.45), { t: ROW_RELEASE_T, actionWidth: W })
    expect(flick.target).toBe('open')
    expect(flick.offset).toBe(-W)
    expect(flick.velocity).toBeCloseTo(-0.45, 10)
    expect(flick.duration).toBe(150)

    // A very fast one is held at the minimum.
    const fast = swipeEnd(swiping(-50, -2), { t: ROW_RELEASE_T, actionWidth: W })
    expect(fast.target).toBe('open')
    expect(fast.duration).toBe(ROW_SETTLE_MIN_MS)

    // Held still short of half: back to closed over the full --dur-state.
    const still = swipeEnd(swiping(-20), { t: ROW_RELEASE_T, actionWidth: W })
    expect(still).toEqual({ target: 'closed', offset: 0, velocity: 0, duration: ROW_SETTLE_MAX_MS })

    // Stopped before lifting: the stale samples count as no speed.
    const stopped = swipeEnd(swiping(-60, -0.45), { t: ROW_RELEASE_T + 200, actionWidth: W })
    expect(stopped).toEqual({ target: 'open', offset: -W, velocity: 0, duration: ROW_SETTLE_MAX_MS })

    // Past half but drifting away from the action: it still opens, unhurried.
    const away = swipeEnd(swiping(-60, 0.2), { t: ROW_RELEASE_T, actionWidth: W })
    expect(away.target).toBe('open')
    expect(away.velocity).toBeCloseTo(0.2, 10)
    expect(away.duration).toBe(ROW_SETTLE_MAX_MS)

    // Thrown shut from an open row: speed toward closed is the rightward speed.
    const shut = swipeEnd(swiping(30, 0.75, -W), { t: ROW_RELEASE_T, actionWidth: W })
    expect(shut.target).toBe('closed')
    expect(shut.offset).toBe(0)
    expect(shut.duration).toBe(150)
    for (const r of [flick, fast, still, stopped, away, shut]) {
      expect(r.duration).toBeGreaterThanOrEqual(ROW_SETTLE_MIN_MS)
      expect(r.duration).toBeLessThanOrEqual(ROW_SETTLE_MAX_MS)
    }

    // Released from the overshoot: it settles back to the open edge.
    const over = swipeEnd(swiping(-120), { t: ROW_RELEASE_T, actionWidth: W })
    expect(over.target).toBe('open')
    expect(over.offset).toBe(-W)
    expect(over.duration).toBe(ROW_SETTLE_MAX_MS)

    // Released exactly where it belongs: nothing to animate.
    const home = swipeEnd(swiping(-W), { t: ROW_RELEASE_T, actionWidth: W })
    expect(home).toEqual({ target: 'open', offset: -W, velocity: 0, duration: 0 })
  })
})
