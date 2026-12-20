import { clamp, lockAxis, project, pushSample, rubberBand, settleDuration, velocityFrom } from './gesture.js'

/**
 * Every decision Sheet.jsx makes about a drag, as pure functions: which shape
 * the sheet is and whether it can be dragged, how a pointer becomes a drag,
 * what a release does, and the exact inline styles to write at each point.
 *
 * No DOM here. Sheet.jsx feeds pointer events in and writes the returned
 * style objects out, so the rules below (and the reduced-motion branches) are
 * tested without a browser. Offsets are px below the sheet's resting place:
 * positive is down, negative is a pull upward.
 *
 * If the sheet feels too eager or too stubborn on a phone, the two numbers to
 * change are DISMISS_VELOCITY and MIN_DISMISS_TRAVEL_PX.
 */

/** A release moving down at least this fast (px per ms) dismisses the sheet. */
export const DISMISS_VELOCITY = 0.4

/** Otherwise the sheet goes when its projected resting place is past this share of its height. */
export const DISMISS_FRACTION = 0.5

/** Less travel than this never dismisses, whatever the speed: it was a twitch. */
export const MIN_DISMISS_TRAVEL_PX = 24

/** The most a sheet can be pulled above its resting place. */
export const RUBBER_LIMIT_PX = 96

export const SHEET_EXIT_MIN_MS = 100
/** Equals --dur-sheet-exit in index.css. */
export const SHEET_EXIT_MAX_MS = 200
export const SHEET_SNAP_MIN_MS = 120
/** Equals --dur-sheet in index.css. */
export const SHEET_SNAP_MAX_MS = 260

/** How long Sheet.jsx waits for `transitionend` before unmounting anyway. */
export const SHEET_WATCHDOG_MS = SHEET_SNAP_MAX_MS + 80

/** Controls inside a drag zone: a press that starts on one is never a drag. */
export const DRAG_IGNORE_SELECTOR = 'button, a, input, select, textarea, label, [role="button"], [contenteditable="true"]'

/** Where a dismissed panel goes: its own height down, plus the keyboard lift. */
export const EXIT_TRANSFORM = 'translate3d(0, calc(100% + var(--sheet-kb, 0px)), 0)'

/** Inline writes that hand the panel and scrim back to the stylesheet. */
export const CLEAR_STYLES = Object.freeze({
  panel: Object.freeze({ transform: '', transition: '', willChange: '' }),
  scrim: Object.freeze({ opacity: '', transition: '' }),
})

const REST_TRANSFORM = 'translate3d(0, 0, 0)'

/**
 * The sheet's shape, for `data-anchor`.
 *
 * @param {{alwaysCenter?: boolean, desktopCenter?: boolean}} props
 * @returns {'center'|'bottom-center'|'bottom'} centred everywhere; a bottom
 *   sheet that becomes a centred card from `sm:` up; or always a bottom sheet
 */
export function sheetAnchor({ alwaysCenter, desktopCenter }) {
  if (alwaysCenter) return 'center'
  return desktopCenter ? 'bottom-center' : 'bottom'
}

/**
 * Classes for the element that positions the panel.
 *
 * While `closing`, nothing inside takes a pointer, so a second tap on Save or
 * Log during the exit cannot fire twice.
 *
 * @param {{alwaysCenter?: boolean, desktopCenter?: boolean, closing?: boolean}} props
 * @returns {string}
 */
export function sheetWrapClass({ alwaysCenter, desktopCenter, closing }) {
  const position = alwaysCenter
    ? 'inset-0 items-center p-4'
    : desktopCenter
      ? 'inset-0 items-end sm:items-center p-0 sm:p-4'
      : 'bottom-0 left-0 right-0'
  return `sheet-wrap fixed z-50 flex justify-center pointer-events-none${closing ? ' [&_*]:pointer-events-none' : ''} ${position}`
}

/**
 * Can this sheet be dragged right now? A centred dialog never; a
 * `desktopCenter` sheet only while the viewport is narrow enough for it to be
 * a bottom sheet.
 *
 * @param {{alwaysCenter?: boolean, desktopCenter?: boolean, wide?: boolean}} args
 * @returns {boolean}
 */
export function sheetCanDrag({ alwaysCenter, desktopCenter, wide }) {
  return !alwaysCenter && !(desktopCenter && wide)
}

/**
 * The panel's offset for a finger `raw` px from where it would rest: 1:1
 * going down, rubber-banded going up.
 *
 * @param {number} raw
 * @returns {number}
 */
export function sheetOffset(raw) {
  return raw >= 0 ? raw : -rubberBand(-raw, RUBBER_LIMIT_PX)
}

/**
 * @typedef {object} DragState
 * @property {'pending'|'dragging'|'rejected'} phase - undecided, claimed, or
 *   given up on for this pointer
 * @property {number} pointerId
 * @property {number} x0 - where the pointer went down
 * @property {number} y0
 * @property {number} baseY - the finger's y when the drag was claimed
 * @property {number} startRaw - the panel's offset when the drag was claimed
 * @property {number} raw - the unresisted offset now
 * @property {number} offset - the offset to draw now
 * @property {import('./gesture.js').Sample[]} samples - recent y positions, for the release velocity
 */

/**
 * A pointer went down in a drag zone. Nothing moves yet.
 *
 * @param {{x: number, y: number, t: number, pointerId: number}} pointer
 * @returns {DragState}
 */
export function dragBegin({ x, y, pointerId }) {
  return { phase: 'pending', pointerId, x0: x, y0: y, baseY: y, startRaw: 0, raw: 0, offset: 0, samples: [] }
}

/**
 * The pointer moved.
 *
 * While pending, nothing happens inside the 10px slop; a sideways move
 * rejects the gesture for this pointer; a vertical move claims it. Claiming
 * re-bases on the finger's position and on the panel's translation at that
 * moment (`readOffset`, called exactly once), so the slop is not replayed as
 * a jump and a sheet caught mid-animation is picked up where it is.
 *
 * @param {DragState} state
 * @param {{x: number, y: number, t: number}} pointer
 * @param {() => number} [readOffset] - the panel's current translateY in px
 * @returns {DragState} the same instance when nothing changed
 */
export function dragMove(state, { x, y, t }, readOffset = () => 0) {
  if (state.phase === 'pending') {
    const axis = lockAxis(x - state.x0, y - state.y0)
    if (axis === null) return state
    if (axis === 'x') return { ...state, phase: 'rejected' }
    const startRaw = readOffset()
    return {
      ...state,
      phase: 'dragging',
      baseY: y,
      startRaw,
      raw: startRaw,
      offset: sheetOffset(startRaw),
      samples: [{ p: y, t }],
    }
  }
  if (state.phase === 'dragging') {
    const raw = state.startRaw + (y - state.baseY)
    return { ...state, raw, offset: sheetOffset(raw), samples: pushSample(state.samples, { p: y, t }) }
  }
  return state
}

/**
 * What a release does, given where the sheet is and how fast it was moving.
 *
 * In order: an unknown height snaps; under 24px of travel snaps; an upward
 * flick snaps; a downward flick dismisses; otherwise the projected resting
 * place decides, so a release that is still moving carries on that way.
 *
 * @param {{offset: number, velocity: number, height: number}} args
 * @returns {'dismiss'|'snap'}
 */
export function sheetReleaseAction({ offset, velocity, height }) {
  if (!(height > 0)) return 'snap'
  if (offset < MIN_DISMISS_TRAVEL_PX) return 'snap'
  if (velocity <= -DISMISS_VELOCITY) return 'snap'
  if (velocity >= DISMISS_VELOCITY) return 'dismiss'
  return project(offset, velocity) > height * DISMISS_FRACTION ? 'dismiss' : 'snap'
}

/**
 * The pointer lifted.
 *
 * @param {DragState} state
 * @param {{t: number, height: number, inset?: number}} release - the release
 *   time, the panel's height, and the keyboard lift the exit must also clear
 * @returns {{action: 'none'} | {action: 'dismiss'|'snap', velocity: number, duration: number}}
 *   `none` for a tap or a rejected gesture; otherwise the action, the release
 *   velocity (px per ms, down is positive) and how long the settle should run
 */
export function dragEnd(state, { t, height, inset = 0 }) {
  if (state?.phase !== 'dragging') return { action: 'none' }
  const { offset } = state
  const velocity = velocityFrom(state.samples, t)
  const action = sheetReleaseAction({ offset, velocity, height })
  const duration =
    action === 'dismiss'
      ? settleDuration({
          distance: height + inset - offset,
          speedToward: velocity,
          min: SHEET_EXIT_MIN_MS,
          max: SHEET_EXIT_MAX_MS,
        })
      : settleDuration({
          distance: Math.abs(offset),
          speedToward: offset > 0 ? -velocity : velocity,
          min: SHEET_SNAP_MIN_MS,
          max: SHEET_SNAP_MAX_MS,
        })
  return { action, velocity, duration }
}

/**
 * The scrim's opacity for a panel `offset` px down: it lightens in step with
 * the sheet leaving, and stays full while the sheet is pulled upward.
 *
 * @param {number} offset
 * @param {number} height - the panel's height
 * @returns {number} 0 to 1
 */
export function scrimOpacity(offset, height) {
  if (!(height > 0)) return 1
  return clamp(1 - Math.max(0, offset) / height, 0, 1)
}

/**
 * Inline styles while the finger is down: the panel follows it with no
 * transition, and the scrim follows the panel.
 *
 * @param {number} offset
 * @param {number} height
 * @returns {{panel: object, scrim: object}}
 */
export function dragStyles(offset, height) {
  return {
    panel: { transform: `translate3d(0, ${offset}px, 0)`, transition: 'none', willChange: 'transform' },
    scrim: { opacity: String(scrimOpacity(offset, height)), transition: 'none' },
  }
}

/**
 * Inline styles for the settle after a release. `''` clears a property.
 *
 * Under reduced motion nothing slides: a dismissed panel keeps the transform
 * the finger left it with (there is no `transform` key) and the stylesheet's
 * fade runs in place; a snap hands everything back at once.
 *
 * @param {{action: 'dismiss'|'snap', duration: number, reduced: boolean}} args
 * @returns {{panel: object, scrim: object}}
 */
export function releaseStyles({ action, duration, reduced }) {
  if (action === 'dismiss') {
    if (reduced) return { panel: { transition: '', willChange: '' }, scrim: { transition: '', opacity: '' } }
    return {
      panel: { transition: `transform ${duration}ms var(--ease-out)`, transform: EXIT_TRANSFORM, willChange: '' },
      scrim: { transition: `opacity ${duration}ms var(--ease-out)`, opacity: '0' },
    }
  }
  if (reduced || !(duration > 0)) return CLEAR_STYLES
  return {
    panel: { transition: `transform ${duration}ms var(--ease-out)`, transform: REST_TRANSFORM, willChange: '' },
    scrim: { transition: `opacity ${duration}ms var(--ease-out)`, opacity: '1' },
  }
}

/**
 * What the on-screen keyboard leaves of the viewport.
 *
 * @param {object} args
 * @param {number} args.innerHeight - `window.innerHeight`
 * @param {number} args.viewportHeight - `visualViewport.height`
 * @param {number} [args.viewportOffsetTop] - `visualViewport.offsetTop`
 * @param {number} [args.scale] - `visualViewport.scale`
 * @returns {{inset: number, height: number} | null} the strip hidden at the
 *   bottom and the visible height, in whole px; `null` for a missing value or
 *   while pinch-zoomed (a zoom is not a keyboard and must not resize the sheet)
 */
export function sheetViewport({ innerHeight, viewportHeight, viewportOffsetTop = 0, scale = 1 }) {
  if (![innerHeight, viewportHeight, viewportOffsetTop, scale].every(Number.isFinite)) return null
  if (Math.abs(scale - 1) > 0.01) return null
  const hidden = Math.round(innerHeight - viewportHeight - viewportOffsetTop)
  return { inset: hidden < 1 ? 0 : hidden, height: Math.round(viewportHeight) }
}
