/**
 * Was this pointer movement a deliberate horizontal swipe, or something else
 * that happens to have crossed some pixels -- a scroll, a slow drag, a tap
 * with a shaky hand?
 *
 * Pure geometry, no DOM: given where a pointer went down and where it came
 * up, decide `'left'`, `'right'`, or `null` for "not a swipe, leave it
 * alone." `null` is the important half of this function. Transactions.jsx
 * already has two gestures on a row -- tap to expand, long-press to
 * bulk-select -- and a swipe that fires too eagerly would fight both of
 * them. Rejecting anything too vertical (a page scroll), too short (a tap),
 * or too slow (a drag that paused, not a flick) is what keeps this gesture
 * in its own lane.
 */

/** Shortest horizontal distance that counts as a swipe rather than a tap. */
export const DEFAULT_MIN_DISTANCE = 60

/** How much vertical drift is tolerated before a movement reads as a scroll
 *  instead of a horizontal swipe -- a fraction of the horizontal distance. */
export const DEFAULT_MAX_OFF_AXIS_RATIO = 0.5

/** Longest a pointer-down-to-up gesture may take and still count as a swipe
 *  rather than a slow drag or an accidental long hold. */
export const DEFAULT_MAX_DURATION_MS = 600

/**
 * @typedef {{x: number, y: number, t: number}} Point - clientX/clientY and a timestamp (ms)
 */

/**
 * @param {Point} start - where the pointer went down
 * @param {Point} end - where the pointer came up
 * @param {{minDistance?: number, maxOffAxisRatio?: number, maxDurationMs?: number}} [options]
 * @returns {'left'|'right'|null}
 */
export function resolveSwipe(
  start,
  end,
  {
    minDistance = DEFAULT_MIN_DISTANCE,
    maxOffAxisRatio = DEFAULT_MAX_OFF_AXIS_RATIO,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
  } = {},
) {
  if (!start || !end) return null

  const dx = Number(end.x) - Number(start.x)
  const dy = Number(end.y) - Number(start.y)
  const duration = Number(end.t) - Number(start.t)

  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(duration)) return null

  // Too slow: a pause mid-drag, not a flick. Checked first so a long, lazy
  // drag across the full distance still reads as "not a swipe" rather than
  // sneaking through on distance alone.
  if (duration > maxDurationMs) return null

  // Too vertical: this is a page scroll started on a row, not a horizontal
  // gesture. Guards against dx === 0 dividing by nothing.
  if (Math.abs(dy) > Math.abs(dx) * maxOffAxisRatio) return null

  // Too short: a tap, or a twitch of the thumb -- exactly what tap-to-expand
  // already owns and must not be preempted from.
  if (Math.abs(dx) < minDistance) return null

  return dx < 0 ? 'left' : 'right'
}

// ---- The finger-following row swipe (SwipeRow) ----
//
// `resolveSwipe` above judges a whole movement after the pointer lifts. The
// functions below instead follow the finger: a pointer reducer that locks to
// an axis after 10px, the row's offset while it is held (1:1 inside the
// action's width, resisted beyond either end), and where a release settles.
// Pure, no DOM; SwipeRow.jsx feeds pointer events in and writes the offsets
// out. Offsets are px from the closed position, so an open row is at
// `-actionWidth`. Velocity is px per ms, negative moving left.

import { clamp, lockAxis, pushSample, rubberBand, settleDuration, velocityFrom } from './gesture.js'

/** A slow release opens the row when it is at least this share of the action's width across. */
export const REVEAL_FRACTION = 0.5

/** A release at least this fast (px per ms) is a flick, and its direction decides. */
export const ROW_FLICK_VELOCITY = 0.3

/** A flick needs this much finger travel since the axis lock; less is a twitch. */
export const ROW_FLICK_MIN_TRAVEL = 24

export const ROW_SETTLE_MIN_MS = 120
/** Equals --dur-state in index.css. */
export const ROW_SETTLE_MAX_MS = 180

/**
 * The row's offset for a finger that would put it `raw` px from closed: 1:1
 * while the action is being uncovered, rubber-banded when dragged right of
 * closed or left past the action's width.
 *
 * @param {number} raw
 * @param {number} actionWidth - width of the action behind the row
 * @returns {number}
 */
export function swipeOffset(raw, actionWidth) {
  if (raw > 0) return rubberBand(raw, actionWidth)
  if (raw < -actionWidth) return -(actionWidth + rubberBand(-raw - actionWidth, actionWidth))
  return raw
}

/**
 * @typedef {object} SwipeState
 * @property {'pending'|'swiping'|'scrolling'} phase - undecided, claimed, or
 *   left to the page's own scroll for the rest of this pointer
 * @property {number} pointerId
 * @property {number} x0 - where the pointer went down
 * @property {number} y0
 * @property {number} baseX - the finger's x when the swipe was claimed
 * @property {number} startOffset - the row's offset when the swipe was claimed
 * @property {number} raw - the unresisted offset now
 * @property {number} offset - the offset to draw now
 * @property {import('./gesture.js').Sample[]} samples - recent x positions, for the release velocity
 */

/**
 * A pointer went down on a row. Nothing moves yet.
 *
 * A mouse never swipes a row: a drag with one selects text, and the click
 * that follows a mouse flick would close the row again at once.
 *
 * @param {{x: number, y: number, t: number, pointerId: number, pointerType: string}} pointer
 * @returns {SwipeState|null} `null` for a mouse
 */
export function swipeBegin({ x, y, pointerId, pointerType }) {
  if (pointerType === 'mouse') return null
  return { phase: 'pending', pointerId, x0: x, y0: y, baseX: x, startOffset: 0, raw: 0, offset: 0, samples: [] }
}

/**
 * The pointer moved.
 *
 * While pending, nothing happens inside the 10px slop; a vertical move hands
 * the gesture to the page's scroll for good; a sideways move claims it.
 * Claiming re-bases on the finger's position and on the row's translation at
 * that moment (`readOffset`, called exactly once and held inside the row's
 * range), so the slop is not replayed as a jump and a row caught mid-settle
 * is picked up where it is.
 *
 * @param {SwipeState|null} state
 * @param {{x: number, y: number, t: number}} pointer
 * @param {{actionWidth: number, readOffset?: () => number}} row - the
 *   action's width and a reader for the row's current translateX in px
 * @returns {SwipeState|null} the same instance when nothing changed
 */
export function swipeMove(state, { x, y, t }, { actionWidth, readOffset = () => 0 }) {
  if (state?.phase === 'pending') {
    const axis = lockAxis(x - state.x0, y - state.y0)
    if (axis === null) return state
    if (axis === 'y') return { ...state, phase: 'scrolling' }
    const startOffset = clamp(readOffset(), -actionWidth, 0)
    return {
      ...state,
      phase: 'swiping',
      baseX: x,
      startOffset,
      raw: startOffset,
      offset: startOffset,
      samples: [{ p: x, t }],
    }
  }
  if (state?.phase === 'swiping') {
    const raw = state.startOffset + (x - state.baseX)
    return { ...state, raw, offset: swipeOffset(raw, actionWidth), samples: pushSample(state.samples, { p: x, t }) }
  }
  return state
}

/**
 * Where a released row settles.
 *
 * A flick decides by its direction, provided the finger has travelled 24px
 * since the axis lock (in that same direction); otherwise the row opens when
 * it is at least half the action's width across, and closes when it is not.
 *
 * @param {object} args
 * @param {number} args.offset - the row's offset at release
 * @param {number} args.velocity - px per ms, negative moving left
 * @param {number} args.travel - finger travel since the axis lock, negative leftward
 * @param {number} args.actionWidth
 * @returns {'open'|'closed'}
 */
export function swipeReleaseTarget({ offset, velocity, travel, actionWidth }) {
  if (velocity <= -ROW_FLICK_VELOCITY && travel <= -ROW_FLICK_MIN_TRAVEL) return 'open'
  if (velocity >= ROW_FLICK_VELOCITY && travel >= ROW_FLICK_MIN_TRAVEL) return 'closed'
  return offset <= -actionWidth * REVEAL_FRACTION ? 'open' : 'closed'
}

/**
 * The pointer lifted.
 *
 * @param {SwipeState|null} state
 * @param {{t: number, actionWidth: number}} release - the release time and
 *   the action's width
 * @returns {{target: null} | {target: 'open'|'closed', offset: number, velocity: number, duration: number}}
 *   a `null` target for a tap, a scroll or a mouse; otherwise where the row
 *   goes, the offset that is, the release velocity (px per ms, negative
 *   moving left) and how long the settle on --ease-out should run
 */
export function swipeEnd(state, { t, actionWidth }) {
  if (state?.phase !== 'swiping') return { target: null }
  const travel = state.raw - state.startOffset
  const velocity = velocityFrom(state.samples, t)
  const target = swipeReleaseTarget({ offset: state.offset, velocity, travel, actionWidth })
  const offset = target === 'open' ? -actionWidth : 0
  const duration = settleDuration({
    distance: Math.abs(offset - state.offset),
    speedToward: offset < state.offset ? -velocity : velocity,
    min: ROW_SETTLE_MIN_MS,
    max: ROW_SETTLE_MAX_MS,
  })
  return { target, offset, velocity, duration }
}
