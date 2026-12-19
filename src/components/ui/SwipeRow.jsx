import { useLayoutEffect, useRef } from 'react'
import { pointerReleased, translationOf } from '../../lib/gesture'
import { haptics } from '../../lib/haptics'
import { prefersReducedMotion, writeStyles } from '../../lib/motion'
import { swipeBegin, swipeEnd, swipeMove } from '../../lib/swipeGesture'

/** The settle after anything that is not a finger letting go: --dur-state. */
const SETTLE = 'transform var(--dur-state) var(--ease-out)'

/** A closed row carries no transform at all, so a list of them costs nothing. */
const transformFor = (offset) => (offset === 0 ? '' : `translate3d(${offset}px, 0, 0)`)

/**
 * A row that slides left under the finger to uncover one action behind it.
 *
 * The row follows a touch 1:1 inside the action's width and resists beyond
 * it; on release it settles open or closed, by distance or by a flick
 * (src/lib/swipeGesture.js, where the thresholds and the arithmetic live as
 * tested pure functions). A vertical move is left to the page's scroll for
 * the rest of that touch (`.swipe-row-slide` is `touch-action: pan-y`), and
 * a mouse never swipes: a drag with one selects text.
 *
 * Controlled: the parent owns `revealed` and must apply `onRevealChange`, so
 * opening one row can close another. The slide element takes no `style`
 * prop; the transform is written straight onto it, as Sheet does.
 *
 * No click is suppressed: a touch that travelled far enough to open the row
 * does not produce one.
 *
 * @param {object} props
 * @param {React.ReactNode} props.children - the row itself; give it a solid surface
 * @param {React.ReactNode} [props.action] - what sits behind it, filling `actionWidth`
 * @param {number} [props.actionWidth] - px, 80 by default
 * @param {boolean} [props.revealed]
 * @param {(revealed: boolean) => void} [props.onRevealChange]
 * @param {boolean} [props.disabled] - no swiping, and the row stays closed
 * @param {string} [props.className]
 */
export default function SwipeRow({
  children,
  action,
  actionWidth = 80,
  revealed = false,
  onRevealChange,
  disabled = false,
  className = '',
}) {
  const slideRef = useRef(null)
  const trackRef = useRef(null) // the tracked pointer's SwipeState, or null
  const writtenRef = useRef(null) // the offset last written; null before the first layout

  const hasAction = Boolean(action)
  /** Where the row rests for the props it has now. */
  const restOffset = revealed && !disabled && hasAction ? -actionWidth : 0

  // Follow the `revealed` prop, except where the gesture has already put the
  // row there at its own speed. Not while a finger holds the row.
  useLayoutEffect(() => {
    if (trackRef.current?.phase === 'swiping') return
    if (writtenRef.current === restOffset) return
    const first = writtenRef.current === null
    writtenRef.current = restOffset
    // Nothing to write for a row that mounts closed.
    if (first && restOffset === 0) return
    writeStyles(slideRef.current, {
      transition: first || prefersReducedMotion() ? 'none' : SETTLE,
      transform: transformFor(restOffset),
      willChange: '',
    })
  }, [restOffset])

  /** Let go of the row: send it to `offset` and remember that it is there. */
  const settle = (offset, transition) => {
    writeStyles(slideRef.current, {
      transition: prefersReducedMotion() ? 'none' : transition,
      transform: transformFor(offset),
      willChange: '',
    })
    writtenRef.current = offset
  }

  const handlePointerDown = (e) => {
    if (disabled || !hasAction || !e.isPrimary) return
    // A new primary pointer replaces any older state; a mouse gives null.
    trackRef.current = swipeBegin({
      x: e.clientX,
      y: e.clientY,
      t: e.timeStamp,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
    })
  }

  const handlePointerMove = (e) => {
    const state = trackRef.current
    if (!state || e.pointerId !== state.pointerId) return
    if (pointerReleased(e.buttons)) {
      // A pen was lifted off the row, so no `pointerup` came here, and this
      // is the pen hovering back. Without this the row would follow the hover.
      trackRef.current = null
      if (state.phase === 'swiping') settle(restOffset, SETTLE)
      return
    }
    const slide = e.currentTarget
    const next = swipeMove(
      state,
      { x: e.clientX, y: e.clientY, t: e.timeStamp },
      // Read once, at the claim: a row caught mid-settle is picked up from
      // where it is.
      { actionWidth, readOffset: () => translationOf(getComputedStyle(slide).transform).x },
    )
    trackRef.current = next
    if (next.phase !== 'swiping') return
    if (state.phase === 'pending') {
      try {
        slide.setPointerCapture?.(e.pointerId)
      } catch {
        // The pointer is already gone; the moves that arrive still track.
      }
      writeStyles(slide, { transition: 'none', willChange: 'transform' })
    }
    slide.style.transform = `translate3d(${next.offset}px, 0, 0)`
  }

  const handlePointerUp = (e) => {
    const state = trackRef.current
    if (!state || e.pointerId !== state.pointerId) return
    trackRef.current = null
    const r = swipeEnd(state, { t: e.timeStamp, actionWidth })
    // A tap, or a touch the page scrolled with: nothing moved.
    if (r.target === null) return
    settle(r.offset, `transform ${r.duration}ms var(--ease-out)`)
    const open = r.target === 'open'
    if (open !== revealed) {
      onRevealChange?.(open)
      if (open) haptics.tick()
    }
  }

  /** The system took the pointer (notification shade, a call): back to where the row was. */
  const handlePointerCancel = (e) => {
    const state = trackRef.current
    if (!state || e.pointerId !== state.pointerId) return
    trackRef.current = null
    if (state.phase === 'swiping') settle(restOffset, SETTLE)
  }

  /**
   * The slide's capture ended without a `pointerup`. Only its own loss
   * counts: a touch is captured by the element it landed on until the claim
   * moves the capture here, and that element's `lostpointercapture` bubbles
   * through this handler at the very moment the swipe starts.
   */
  const handleLostPointerCapture = (e) => {
    if (e.target !== e.currentTarget) return
    handlePointerCancel(e)
  }

  return (
    <div className={`relative overflow-hidden ${className}`}>
      {action && (
        <div className="absolute inset-y-0 right-0 flex" style={{ width: actionWidth }}>
          {action}
        </div>
      )}
      <div
        ref={slideRef}
        className="swipe-row-slide relative"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
      >
        {children}
      </div>
    </div>
  )
}
