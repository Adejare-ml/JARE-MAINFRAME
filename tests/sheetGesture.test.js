import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rubberBand } from '../src/lib/gesture.js'
import {
  DISMISS_VELOCITY,
  DISMISS_FRACTION,
  MIN_DISMISS_TRAVEL_PX,
  RUBBER_LIMIT_PX,
  SHEET_EXIT_MIN_MS,
  SHEET_EXIT_MAX_MS,
  SHEET_SNAP_MIN_MS,
  SHEET_SNAP_MAX_MS,
  SHEET_WATCHDOG_MS,
  DRAG_IGNORE_SELECTOR,
  EXIT_TRANSFORM,
  CLEAR_STYLES,
  sheetAnchor,
  sheetWrapClass,
  sheetCanDrag,
  sheetOffset,
  dragBegin,
  dragMove,
  dragEnd,
  sheetReleaseAction,
  scrimOpacity,
  dragStyles,
  releaseStyles,
  sheetViewport,
} from '../src/lib/sheetGesture.js'
import { ROW_SETTLE_MAX_MS } from '../src/lib/swipeGesture.js'

const css = readFileSync(fileURLToPath(new URL('../src/index.css', import.meta.url)), 'utf8')
/** A `--dur-*` token from the stylesheet, in milliseconds. */
const durationToken = (name) => {
  const match = css.match(new RegExp(`${name}:\\s*(\\d+)ms;`))
  return match ? Number(match[1]) : null
}

/** A pointer that went down at (100, 200) at t=0. */
const begin = () => dragBegin({ x: 100, y: 200, t: 0, pointerId: 7 })

/**
 * A claimed drag resting at `offset` px and moving at `velocity` px/ms when
 * released at t=1000. Built through the real reducers: claim, then two
 * samples 50ms apart inside the velocity window.
 */
function dragging(offset, velocity = 0) {
  let state = dragBegin({ x: 0, y: 0, t: 0, pointerId: 1 })
  state = dragMove(state, { x: 0, y: 10, t: 0 })
  state = dragMove(state, { x: 0, y: 10 + offset - velocity * 50, t: 950 })
  state = dragMove(state, { x: 0, y: 10 + offset, t: 1000 })
  return state
}
const RELEASE_T = 1000

describe('constants', () => {
  it('are the tuned thresholds', () => {
    expect(DISMISS_VELOCITY).toBe(0.4)
    expect(DISMISS_FRACTION).toBe(0.5)
    expect(MIN_DISMISS_TRAVEL_PX).toBe(24)
    expect(RUBBER_LIMIT_PX).toBe(96)
    expect(SHEET_EXIT_MIN_MS).toBe(100)
    expect(SHEET_SNAP_MIN_MS).toBe(120)
    expect(SHEET_WATCHDOG_MS).toBe(SHEET_SNAP_MAX_MS + 80)
    expect(EXIT_TRANSFORM).toBe('translate3d(0, calc(100% + var(--sheet-kb, 0px)), 0)')
    expect(CLEAR_STYLES).toEqual({
      panel: { transform: '', transition: '', willChange: '' },
      scrim: { opacity: '', transition: '' },
    })
  })

  it('duration constants match the CSS tokens', () => {
    expect(durationToken('--dur-sheet')).toBe(SHEET_SNAP_MAX_MS)
    expect(durationToken('--dur-sheet-exit')).toBe(SHEET_EXIT_MAX_MS)
    expect(durationToken('--dur-state')).toBe(ROW_SETTLE_MAX_MS)
  })

  it('DRAG_IGNORE_SELECTOR covers buttons, links and fields', () => {
    const parts = DRAG_IGNORE_SELECTOR.split(',').map((s) => s.trim())
    for (const selector of ['button', 'a', 'input', 'select', 'textarea', 'label', '[role="button"]', '[contenteditable="true"]']) {
      expect(parts).toContain(selector)
    }
  })
})

describe('sheet shape', () => {
  it('sheetAnchor names the three shapes', () => {
    expect(sheetAnchor({})).toBe('bottom')
    expect(sheetAnchor({ alwaysCenter: false, desktopCenter: false })).toBe('bottom')
    expect(sheetAnchor({ desktopCenter: true })).toBe('bottom-center')
    expect(sheetAnchor({ alwaysCenter: true })).toBe('center')
    expect(sheetAnchor({ alwaysCenter: true, desktopCenter: true })).toBe('center')
  })

  const BASE = 'sheet-wrap fixed z-50 flex justify-center pointer-events-none'

  it('sheetWrapClass keeps the three position variants', () => {
    expect(sheetWrapClass({ alwaysCenter: true })).toBe(`${BASE} inset-0 items-center p-4`)
    expect(sheetWrapClass({ desktopCenter: true })).toBe(`${BASE} inset-0 items-end sm:items-center p-0 sm:p-4`)
    expect(sheetWrapClass({})).toBe(`${BASE} bottom-0 left-0 right-0`)
    // alwaysCenter wins when both are set, as it does in Sheet.jsx.
    expect(sheetWrapClass({ alwaysCenter: true, desktopCenter: true })).toBe(`${BASE} inset-0 items-center p-4`)
  })

  it('sheetWrapClass adds the pointer guard only while closing', () => {
    const guard = '[&_*]:pointer-events-none'
    for (const shape of [{}, { desktopCenter: true }, { alwaysCenter: true }]) {
      expect(sheetWrapClass({ ...shape, closing: false }).split(' ')).not.toContain(guard)
      expect(sheetWrapClass(shape).split(' ')).not.toContain(guard)
      expect(sheetWrapClass({ ...shape, closing: true }).split(' ')).toContain(guard)
    }
    expect(sheetWrapClass({ closing: true })).toBe(`${BASE} ${guard} bottom-0 left-0 right-0`)
  })

  it('sheetCanDrag', () => {
    // A plain bottom sheet drags at any width.
    expect(sheetCanDrag({ alwaysCenter: false, desktopCenter: false, wide: false })).toBe(true)
    expect(sheetCanDrag({ alwaysCenter: false, desktopCenter: false, wide: true })).toBe(true)
    // A desktopCenter sheet drags only while it is still a bottom sheet.
    expect(sheetCanDrag({ alwaysCenter: false, desktopCenter: true, wide: false })).toBe(true)
    expect(sheetCanDrag({ alwaysCenter: false, desktopCenter: true, wide: true })).toBe(false)
    // A centred dialog never drags.
    expect(sheetCanDrag({ alwaysCenter: true, desktopCenter: false, wide: false })).toBe(false)
    expect(sheetCanDrag({ alwaysCenter: true, desktopCenter: true, wide: true })).toBe(false)
  })
})

describe('sheetOffset', () => {
  it('is 1:1 downward and resisted upward', () => {
    expect(sheetOffset(0)).toBe(0)
    expect(sheetOffset(1)).toBe(1)
    expect(sheetOffset(240)).toBe(240)
    expect(sheetOffset(-50)).toBeCloseTo(-rubberBand(50, RUBBER_LIMIT_PX), 10)
    expect(sheetOffset(-50)).toBeCloseTo(-21.4, 1)
    expect(sheetOffset(-50)).toBeGreaterThan(-50)
    // However far the finger goes up, the sheet lifts less than the limit.
    expect(sheetOffset(-100000)).toBeGreaterThan(-RUBBER_LIMIT_PX)
    expect(sheetOffset(-200)).toBeLessThan(sheetOffset(-100))
  })
})

describe('dragBegin and dragMove', () => {
  it('dragBegin starts pending at the pointer', () => {
    expect(begin()).toEqual({
      phase: 'pending',
      pointerId: 7,
      x0: 100,
      y0: 200,
      baseY: 200,
      startRaw: 0,
      raw: 0,
      offset: 0,
      samples: [],
    })
  })

  it('dragMove stays pending inside the slop', () => {
    const state = begin()
    const readOffset = vi.fn(() => 40)
    expect(dragMove(state, { x: 103, y: 206, t: 16 }, readOffset)).toBe(state)
    expect(dragMove(state, { x: 100, y: 209.5, t: 32 }, readOffset)).toBe(state)
    expect(dragMove(state, { x: 94, y: 193, t: 48 }, readOffset)).toBe(state)
    expect(readOffset).not.toHaveBeenCalled()
  })

  it('dragMove claims a vertical move and re-bases so tracking is 1:1', () => {
    const claimed = dragMove(begin(), { x: 102, y: 212, t: 30 })
    expect(claimed).toEqual({
      phase: 'dragging',
      pointerId: 7,
      x0: 100,
      y0: 200,
      baseY: 212,
      startRaw: 0,
      raw: 0,
      offset: 0,
      samples: [{ p: 212, t: 30 }],
    })
    // The 12px spent finding the direction is not replayed as a jump: from
    // here the sheet moves exactly as far as the finger does.
    expect(dragMove(claimed, { x: 102, y: 213, t: 40 }).offset).toBe(1)
    expect(dragMove(claimed, { x: 102, y: 262, t: 50 }).offset).toBe(50)
    // An upward move claims too; the rubber band takes it from there.
    const up = dragMove(begin(), { x: 100, y: 188, t: 30 })
    expect(up.phase).toBe('dragging')
    expect(up.offset).toBe(0)
  })

  it('dragMove rejects a horizontal move', () => {
    const state = begin()
    const readOffset = vi.fn(() => 40)
    const rejected = dragMove(state, { x: 115, y: 203, t: 20 }, readOffset)
    expect(rejected.phase).toBe('rejected')
    expect(readOffset).not.toHaveBeenCalled()
    // Rejected for the life of the pointer, even if it then heads down.
    expect(dragMove(rejected, { x: 115, y: 400, t: 40 }, readOffset)).toBe(rejected)
    expect(readOffset).not.toHaveBeenCalled()
    expect(state.phase).toBe('pending')
  })

  it('dragMove reads the current offset once, at the claim', () => {
    const readOffset = vi.fn(() => 40)
    let state = dragMove(begin(), { x: 100, y: 205, t: 10 }, readOffset)
    expect(readOffset).not.toHaveBeenCalled()
    state = dragMove(state, { x: 100, y: 215, t: 20 }, readOffset)
    expect(readOffset).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ phase: 'dragging', startRaw: 40, raw: 40, offset: 40, baseY: 215 })
    state = dragMove(state, { x: 100, y: 225, t: 30 }, readOffset)
    state = dragMove(state, { x: 100, y: 235, t: 40 }, readOffset)
    expect(readOffset).toHaveBeenCalledTimes(1)
    expect(state.offset).toBe(60)

    // Caught while rubber-banded above rest: the read value passes through sheetOffset.
    const above = dragMove(begin(), { x: 100, y: 215, t: 20 }, () => -50)
    expect(above.raw).toBe(-50)
    expect(above.offset).toBe(sheetOffset(-50))
  })

  it('dragMove tracks offset and samples while dragging', () => {
    const claimed = dragMove(begin(), { x: 100, y: 212, t: 30 })
    const down = dragMove(claimed, { x: 140, y: 292, t: 60 })
    expect(down).toMatchObject({ phase: 'dragging', baseY: 212, startRaw: 0, raw: 80, offset: 80 })
    expect(down.samples).toEqual([{ p: 212, t: 30 }, { p: 292, t: 60 }])
    expect(claimed.samples).toEqual([{ p: 212, t: 30 }])
    expect(claimed.offset).toBe(0)

    const up = dragMove(down, { x: 100, y: 152, t: 90 })
    expect(up.raw).toBe(-60)
    expect(up.offset).toBe(sheetOffset(-60))
    expect(up.samples).toHaveLength(3)

    // Samples older than the velocity window fall away.
    const later = dragMove(up, { x: 100, y: 160, t: 400 })
    expect(later.samples).toEqual([{ p: 160, t: 400 }])
  })
})

describe('sheetReleaseAction', () => {
  it('snaps under 24px of travel at any speed', () => {
    expect(sheetReleaseAction({ offset: 8, velocity: 1, height: 600 })).toBe('snap')
    expect(sheetReleaseAction({ offset: 23.9, velocity: 5, height: 600 })).toBe('snap')
    expect(sheetReleaseAction({ offset: -30, velocity: 2, height: 600 })).toBe('snap')
  })

  it('dismisses on a downward flick', () => {
    expect(sheetReleaseAction({ offset: 30, velocity: 0.5, height: 600 })).toBe('dismiss')
    expect(sheetReleaseAction({ offset: 24, velocity: DISMISS_VELOCITY, height: 600 })).toBe('dismiss')
  })

  it('snaps a 110px drag on a 600px sheet released at 0.2 px/ms', () => {
    expect(sheetReleaseAction({ offset: 110, velocity: 0.2, height: 600 })).toBe('snap')
  })

  it('snaps a 24px drag released at 0.11 px/ms', () => {
    expect(sheetReleaseAction({ offset: 24, velocity: 0.11, height: 400 })).toBe('snap')
  })

  it('snaps on an upward flick even past half', () => {
    expect(sheetReleaseAction({ offset: 400, velocity: -0.5, height: 600 })).toBe('snap')
    expect(sheetReleaseAction({ offset: 400, velocity: -DISMISS_VELOCITY, height: 600 })).toBe('snap')
  })

  it('dismisses a slow release past half', () => {
    expect(sheetReleaseAction({ offset: 320, velocity: 0, height: 600 })).toBe('dismiss')
  })

  it('snaps a slow release short of half', () => {
    expect(sheetReleaseAction({ offset: 280, velocity: 0, height: 600 })).toBe('snap')
    expect(sheetReleaseAction({ offset: 300, velocity: 0, height: 600 })).toBe('snap')
  })

  it('uses the projection near the threshold', () => {
    expect(sheetReleaseAction({ offset: 250, velocity: 0.15, height: 600 })).toBe('dismiss')
    expect(sheetReleaseAction({ offset: 250, velocity: 0.05, height: 600 })).toBe('snap')
    // Past half but drifting back up, slower than a flick: the projection lands short.
    expect(sheetReleaseAction({ offset: 320, velocity: -0.1, height: 600 })).toBe('snap')
  })

  it('snaps when height is unknown', () => {
    expect(sheetReleaseAction({ offset: 500, velocity: 2, height: 0 })).toBe('snap')
    expect(sheetReleaseAction({ offset: 500, velocity: 2, height: undefined })).toBe('snap')
    expect(sheetReleaseAction({ offset: 500, velocity: 2, height: NaN })).toBe('snap')
    expect(sheetReleaseAction({ offset: 500, velocity: 2, height: -10 })).toBe('snap')
  })
})

describe('dragEnd', () => {
  it('returns none for a tap', () => {
    expect(dragEnd(begin(), { t: 80, height: 600 })).toEqual({ action: 'none' })
    const inSlop = dragMove(begin(), { x: 103, y: 204, t: 20 })
    expect(dragEnd(inSlop, { t: 80, height: 600 })).toEqual({ action: 'none' })
    const rejected = dragMove(begin(), { x: 130, y: 200, t: 20 })
    expect(dragEnd(rejected, { t: 80, height: 600 })).toEqual({ action: 'none' })
    expect(dragEnd(null, { t: 80, height: 600 })).toEqual({ action: 'none' })
  })

  it('reports the release velocity and the action', () => {
    const flick = dragEnd(dragging(100, 2), { t: RELEASE_T, height: 600 })
    expect(flick.action).toBe('dismiss')
    expect(flick.velocity).toBeCloseTo(2, 10)
    // Held still for longer than the stale limit before lifting: no velocity left.
    const held = dragEnd(dragging(100, 2), { t: RELEASE_T + 200, height: 600 })
    expect(held).toMatchObject({ action: 'snap', velocity: 0 })
  })

  it('gives a shorter exit for a faster flick, within 100 to 200ms', () => {
    const exit = (velocity) => dragEnd(dragging(100, velocity), { t: RELEASE_T, height: 300 })
    const slow = exit(1)
    const fast = exit(3)
    const fastest = exit(6)
    for (const r of [slow, fast, fastest]) {
      expect(r.action).toBe('dismiss')
      expect(r.duration).toBeGreaterThanOrEqual(SHEET_EXIT_MIN_MS)
      expect(r.duration).toBeLessThanOrEqual(SHEET_EXIT_MAX_MS)
    }
    expect(slow.duration).toBe(200) // 2.25 * 200 / 1, held to the token
    expect(fast.duration).toBe(150) // 2.25 * 200 / 3
    expect(fastest.duration).toBe(100) // 75ms, held to the floor
    // A slow release past half has no speed to hand off: the full exit.
    expect(dragEnd(dragging(200, 0), { t: RELEASE_T, height: 300 })).toMatchObject({ action: 'dismiss', duration: 200 })
  })

  it('counts the keyboard inset in the exit distance', () => {
    const state = dragging(100, 4)
    // 340 - 100 = 240px to go: 2.25 * 240 / 4.
    expect(dragEnd(state, { t: RELEASE_T, height: 340 }).duration).toBe(135)
    expect(dragEnd(state, { t: RELEASE_T, height: 340, inset: 0 }).duration).toBe(135)
    // The panel also has to clear an 80px keyboard lift: 320px to go.
    expect(dragEnd(state, { t: RELEASE_T, height: 340, inset: 80 }).duration).toBe(180)
  })

  it('gives a snap duration within 120 to 260ms', () => {
    const snap = (offset, velocity, height = 600) => dragEnd(dragging(offset, velocity), { t: RELEASE_T, height })
    // Released still, short of half: nothing to hand off, the full snap.
    expect(snap(100, 0)).toMatchObject({ action: 'snap', duration: 260 })
    // Flicked back up from 100px at 1 px/ms: 2.25 * 100 / 1.
    expect(snap(100, -1)).toMatchObject({ action: 'snap', duration: 225 })
    // A hard flick up over a short distance is held to the floor.
    expect(snap(30, -2)).toMatchObject({ action: 'snap', duration: 120 })
    // Still drifting down, but not far or fast enough: it has to turn round.
    expect(snap(110, 0.2)).toMatchObject({ action: 'snap', duration: 260 })
    // Rubber-banded above rest: "toward" is downward.
    const lifted = dragging(-100, 0)
    expect(lifted.offset).toBeLessThan(0)
    expect(dragEnd(lifted, { t: RELEASE_T, height: 600 })).toMatchObject({ action: 'snap', duration: 260 })
    const falling = dragEnd(dragging(-100, 0.5), { t: RELEASE_T, height: 600 })
    expect(falling.action).toBe('snap')
    expect(falling.duration).toBe(Math.round((2.25 * Math.abs(lifted.offset)) / 0.5))
    expect(falling.duration).toBeGreaterThanOrEqual(SHEET_SNAP_MIN_MS)
    expect(falling.duration).toBeLessThanOrEqual(SHEET_SNAP_MAX_MS)
    // Already at rest: no transition at all.
    expect(snap(0, 0)).toMatchObject({ action: 'snap', duration: 0 })
  })
})

describe('scrimOpacity', () => {
  it('is 1 at rest, 0 at full height, linear between, 1 when rubber-banded', () => {
    expect(scrimOpacity(0, 600)).toBe(1)
    expect(scrimOpacity(600, 600)).toBe(0)
    expect(scrimOpacity(150, 600)).toBe(0.75)
    expect(scrimOpacity(300, 600)).toBe(0.5)
    expect(scrimOpacity(-30, 600)).toBe(1)
    expect(scrimOpacity(900, 600)).toBe(0)
    expect(scrimOpacity(200, 0)).toBe(1)
    expect(scrimOpacity(200, undefined)).toBe(1)
  })
})

describe('dragStyles', () => {
  it('writes a transform with no transition and the matching scrim opacity', () => {
    expect(dragStyles(120, 600)).toEqual({
      panel: { transform: 'translate3d(0, 120px, 0)', transition: 'none', willChange: 'transform' },
      scrim: { opacity: '0.8', transition: 'none' },
    })
    const lifted = dragStyles(-21.5, 600)
    expect(lifted.panel.transform).toBe('translate3d(0, -21.5px, 0)')
    expect(lifted.scrim.opacity).toBe('1')
  })
})

describe('releaseStyles', () => {
  it('for a dismiss carries the duration and the exit transform', () => {
    expect(releaseStyles({ action: 'dismiss', duration: 150, reduced: false })).toEqual({
      panel: { transition: 'transform 150ms var(--ease-out)', transform: EXIT_TRANSFORM, willChange: '' },
      scrim: { transition: 'opacity 150ms var(--ease-out)', opacity: '0' },
    })
  })

  it('for a reduced-motion dismiss leaves the transform alone and clears the rest', () => {
    const styles = releaseStyles({ action: 'dismiss', duration: 150, reduced: true })
    expect(styles).toEqual({
      panel: { transition: '', willChange: '' },
      scrim: { transition: '', opacity: '' },
    })
    expect('transform' in styles.panel).toBe(false)
  })

  it('for a snap returns to zero', () => {
    expect(releaseStyles({ action: 'snap', duration: 225, reduced: false })).toEqual({
      panel: { transition: 'transform 225ms var(--ease-out)', transform: 'translate3d(0, 0, 0)', willChange: '' },
      scrim: { transition: 'opacity 225ms var(--ease-out)', opacity: '1' },
    })
  })

  it('for a reduced-motion or zero-length snap clears everything', () => {
    expect(releaseStyles({ action: 'snap', duration: 225, reduced: true })).toEqual(CLEAR_STYLES)
    expect(releaseStyles({ action: 'snap', duration: 0, reduced: false })).toEqual(CLEAR_STYLES)
    expect(releaseStyles({ action: 'snap', duration: 0, reduced: true })).toEqual(CLEAR_STYLES)
  })
})

describe('sheetViewport', () => {
  it('is the hidden strip and the visible height', () => {
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 500 })).toEqual({ inset: 300, height: 500 })
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 499.6, viewportOffsetTop: 0, scale: 1 })).toEqual({
      inset: 300,
      height: 500,
    })
    // No keyboard.
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 800 })).toEqual({ inset: 0, height: 800 })
  })

  it('accounts for a panned visual viewport', () => {
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 500, viewportOffsetTop: 40 })).toEqual({
      inset: 260,
      height: 500,
    })
  })

  it('has no inset when the layout viewport already resized', () => {
    expect(sheetViewport({ innerHeight: 500, viewportHeight: 500 })).toEqual({ inset: 0, height: 500 })
    // Sub-pixel and negative differences are not a keyboard.
    expect(sheetViewport({ innerHeight: 500, viewportHeight: 499.6 })).toEqual({ inset: 0, height: 500 })
    expect(sheetViewport({ innerHeight: 500, viewportHeight: 520 })).toEqual({ inset: 0, height: 520 })
  })

  it('is null while pinch-zoomed', () => {
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 400, scale: 2 })).toBe(null)
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 400, scale: 0.9 })).toBe(null)
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 400, scale: 1.02 })).toBe(null)
    // Within rounding of 1 is not a zoom.
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 400, scale: 1.005 })).toEqual({ inset: 400, height: 400 })
  })

  it('is null for missing values', () => {
    expect(sheetViewport({ innerHeight: undefined, viewportHeight: 500 })).toBe(null)
    expect(sheetViewport({ innerHeight: 800, viewportHeight: undefined })).toBe(null)
    expect(sheetViewport({ innerHeight: 800, viewportHeight: NaN })).toBe(null)
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 500, viewportOffsetTop: NaN })).toBe(null)
    expect(sheetViewport({ innerHeight: 800, viewportHeight: 500, scale: null })).toBe(null)
    expect(sheetViewport({ innerHeight: '800', viewportHeight: 500 })).toBe(null)
  })
})
