import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useDismissable } from '../../hooks/useDismissable'
import { pointerReleased, translationOf } from '../../lib/gesture'
import { haptics } from '../../lib/haptics'
import { isWideViewport, prefersReducedMotion, writeStyles } from '../../lib/motion'
import {
  CLEAR_STYLES,
  DRAG_IGNORE_SELECTOR,
  SHEET_SNAP_MAX_MS,
  SHEET_WATCHDOG_MS,
  dragBegin,
  dragEnd,
  dragMove,
  dragStyles,
  releaseStyles,
  sheetAnchor,
  sheetCanDrag,
  sheetViewport,
  sheetWrapClass,
} from '../../lib/sheetGesture'

/**
 * May a press on `target` start a drag of `panel`? Only inside a drag zone
 * (`data-sheet-drag`: the handle strip, or a caller's title row), never on a
 * control inside one, so a button's tap is never taken, and never while
 * anything between the zone and the panel is scrolled, so a title row that
 * lives inside a scrolled form cannot move the sheet.
 *
 * @param {Element} target - the pointerdown target
 * @param {HTMLElement} panel - the dialog element
 * @returns {boolean}
 */
function startsInDragZone(target, panel) {
  const zone = target?.closest?.('[data-sheet-drag]')
  if (!zone || !panel.contains(zone)) return false
  const control = target.closest(DRAG_IGNORE_SELECTOR)
  if (control && panel.contains(control)) return false
  for (let el = zone; el && el !== panel; el = el.parentElement) {
    if (el.scrollTop > 0) return false
  }
  return true
}

/**
 * A bottom sheet you can back out of.
 *
 * Three overlays existed in the app -- QuickLog, the wallet editor in Settings,
 * and the Debts form -- and each hand-rolled its own backdrop. None of them
 * announced itself as a dialog, none handled Escape, none locked the page
 * behind, and none closed on the Android back gesture. This is the one place
 * that behaviour lives now.
 *
 * Focus moves in on open and returns to whatever opened it on close, because a
 * sheet that leaves focus on the page behind means a screen reader is reading
 * one thing while the eyes are on another.
 *
 * `desktopCenter` widens this for forms that were their own centred-on-desktop
 * modal before this component existed (Debts, GoalForm): still a bottom sheet
 * on a phone, but a floating centred card above `sm:`, matching the layout
 * they already had rather than flattening every dialog in the app into a
 * bottom sheet regardless of screen size.
 *
 * `alwaysCenter` covers the third shape found in the app (Settings' wallet
 * editor): centred on every screen size, never a bottom sheet, because that
 * was this dialog's own deliberate choice, not an oversight to correct.
 *
 * Both off by default so QuickLog's existing always-bottom-anchored
 * behaviour is unchanged.
 *
 * A bottom-anchored sheet (`alwaysCenter` false) follows the finger. A drag
 * starts on the handle strip or on any row a caller marks `data-sheet-drag`,
 * tracks 1:1 downward and resists upward, and on release either leaves from
 * where it is or returns, decided by speed and distance
 * (src/lib/sheetGesture.js, where every threshold and every inline style
 * lives as a tested pure function). Nothing is dragged from the scrolling
 * content, and a `desktopCenter` sheet stops being draggable above `sm:`,
 * where it is a centred card.
 *
 * The drag never sets state: positions are written straight onto the panel
 * and the scrim, which is why the panel takes no `style` prop. The exit ends
 * on the panel's own `transitionend`, with a watchdog behind it.
 *
 * The sheet also sizes itself to what the on-screen keyboard leaves
 * (`--sheet-kb`, `--sheet-vh`, read by index.css), for all three shapes.
 *
 * `onClose` must close the sheet: the scrim, the back gesture and a
 * drag-dismiss all assume it.
 *
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {string} props.title - accessible name; pass the heading the sheet shows
 * @param {React.ReactNode} props.children
 * @param {string} [props.maxWidth] - tailwind class, defaults to max-w-lg
 * @param {boolean} [props.desktopCenter] - centre as a card on sm: and up, bottom sheet below it
 * @param {boolean} [props.alwaysCenter] - centre as a card on every screen size
 */
export default function Sheet({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = 'max-w-lg',
  desktopCenter = false,
  alwaysCenter = false,
}) {
  const panelRef = useRef(null)
  const scrimRef = useRef(null)
  const wrapRef = useRef(null)
  useDismissable(isOpen, onClose, panelRef)

  // Everything a drag needs lives in refs: there is no setState while a
  // finger is down, so a drag never re-renders the sheet's children.
  const dragRef = useRef(null) // the tracked pointer's DragState, or null
  const heightRef = useRef(0) // the panel's height, measured at pointer-down
  const kbRef = useRef(0) // the keyboard lift in px (see the viewport effect)
  const exitRef = useRef(null) // { duration } when a drag asked for the exit
  const settlingRef = useRef(false) // a snap-back transition is running
  const closingLiveRef = useRef(false) // this closing episode has not finished
  const exitArmedRef = useRef(false) // transitionend may now end the exit

  // Stay mounted for the exit: translateY out (or fade, when centred), then
  // unmount. Entry needs no state: `@starting-style` in index.css runs it.
  const [mounted, setMounted] = useState(isOpen)
  const [closing, setClosing] = useState(false)
  const [prevOpen, setPrevOpen] = useState(isOpen)
  if (isOpen !== prevOpen) {
    // Adjusting state during render, not in an effect: React re-renders
    // once with the new values before painting.
    setPrevOpen(isOpen)
    if (isOpen) {
      setMounted(true)
      setClosing(false)
    } else if (mounted) {
      // Reduced motion closes this way too: the stylesheet fades it out.
      setClosing(true)
    }
  }

  // Unmount, once per closing episode: `transitionend` and the watchdog can
  // both arrive, and a second close must still be able to unmount.
  const finish = useCallback(() => {
    if (!closingLiveRef.current) return
    closingLiveRef.current = false
    setMounted(false)
    setClosing(false)
  }, [])

  // The one place an exit starts, and the one place an open sheet is reset.
  useLayoutEffect(() => {
    if (!mounted) return undefined
    const panel = panelRef.current
    const scrim = scrimRef.current

    if (!closing) {
      // Open, or reopened by the caller during the exit: hand everything
      // back to the stylesheet, which reverses from the current position.
      closingLiveRef.current = false
      settlingRef.current = false
      exitRef.current = null
      writeStyles(panel, CLEAR_STYLES.panel)
      writeStyles(scrim, CLEAR_STYLES.scrim)
      return undefined
    }

    // A close by button, scrim or back during a drag cancels the drag.
    // Cleared before the capture is released, so the `lostpointercapture`
    // that follows finds nothing to snap back.
    const drag = dragRef.current
    dragRef.current = null
    if (drag?.phase === 'dragging') {
      try {
        panel?.releasePointerCapture?.(drag.pointerId)
      } catch {
        // The capture was already gone.
      }
    }

    // A drag-dismiss leaves at the speed the finger let go. Any other close
    // clears the inline styles, so the stylesheet's closing rule runs from
    // wherever the sheet is on screen right now.
    const styles = exitRef.current
      ? releaseStyles({ action: 'dismiss', duration: exitRef.current.duration, reduced: prefersReducedMotion() })
      : CLEAR_STYLES
    writeStyles(panel, styles.panel)
    writeStyles(scrim, styles.scrim)

    // Armed a frame late: the enter transition's own `transitionend` can be
    // delivered in the frame the close commits, and must not unmount the
    // sheet before its exit has run.
    closingLiveRef.current = true
    exitArmedRef.current = false
    const frame = requestAnimationFrame(() => {
      exitArmedRef.current = true
    })
    // `transitionend` is the normal way out. The watchdog covers a hidden
    // tab and an exit with no distance to travel.
    const watchdog = setTimeout(finish, SHEET_WATCHDOG_MS)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(watchdog)
    }
  }, [closing, mounted, finish])

  // Keyboard-safe sizing. On Android the keyboard shrinks only the visual
  // viewport, so the sheet is told how much of the layout viewport is hidden
  // (`--sheet-kb`, a lift by transform) and how tall the visible part is
  // (`--sheet-vh`, its max height). Set only when the viewport changes, never
  // during a drag.
  //
  // Keyed on `closing` as well as `mounted`: the lift is frozen during the
  // exit, so a sheet reopened by its caller before the exit finished would
  // otherwise keep a lift measured for a keyboard that has since gone. This
  // runs after the effect above, so `closingLiveRef` is already current.
  useLayoutEffect(() => {
    if (!mounted) return undefined
    const vv = window.visualViewport
    if (!vv) return undefined

    const apply = (e) => {
      // Frozen during the exit: the panel leaves below the keyboard line it
      // started above, and the wrap does not jump as the keyboard goes.
      if (closingLiveRef.current) return
      const wrap = wrapRef.current
      if (!wrap) return
      const v = sheetViewport({
        innerHeight: window.innerHeight,
        viewportHeight: vv.height,
        viewportOffsetTop: vv.offsetTop,
        scale: vv.scale,
      })
      if (!v) return
      const before = kbRef.current
      wrap.style.setProperty('--sheet-kb', `${v.inset}px`)
      wrap.style.setProperty('--sheet-vh', `${v.height}px`)
      kbRef.current = v.inset

      // The keyboard has just come up: keep the focused field in view. Only
      // on `resize`; on `scroll` it would fight the user panning.
      if (e?.type === 'resize' && before === 0 && v.inset > 0) {
        const panel = panelRef.current
        const active = document.activeElement
        if (panel && active && active !== panel && panel.contains(active)) {
          active.scrollIntoView?.({ block: 'nearest' })
        }
      }
    }

    apply()
    vv.addEventListener('resize', apply)
    vv.addEventListener('scroll', apply)
    return () => {
      vv.removeEventListener('resize', apply)
      vv.removeEventListener('scroll', apply)
    }
  }, [mounted, closing])

  if (!mounted) return null
  const state = closing ? 'closing' : 'open'
  const anchor = sheetAnchor({ alwaysCenter, desktopCenter })

  /** Return the sheet to rest after a drag that did not dismiss it. */
  const snapBack = (duration) => {
    const styles = releaseStyles({ action: 'snap', duration, reduced: prefersReducedMotion() })
    writeStyles(panelRef.current, styles.panel)
    writeStyles(scrimRef.current, styles.scrim)
    // With a transition written, `transitionend` clears the inline styles.
    settlingRef.current = styles !== CLEAR_STYLES
  }

  const handlePointerDown = (e) => {
    // `isPrimary` alone ignores a second finger.
    if (closing || !e.isPrimary) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (!sheetCanDrag({ alwaysCenter, desktopCenter, wide: isWideViewport() })) return
    const panel = e.currentTarget
    if (!startsInDragZone(e.target, panel)) return

    // A new primary pointer always replaces old state, so a lost `pointerup`
    // can never lock the sheet.
    const old = dragRef.current
    dragRef.current = null
    if (old?.phase === 'dragging') {
      try {
        panel.releasePointerCapture?.(old.pointerId)
      } catch {
        // The capture was already gone.
      }
    }

    dragRef.current = dragBegin({ x: e.clientX, y: e.clientY, t: e.timeStamp, pointerId: e.pointerId })
    heightRef.current = panel.getBoundingClientRect().height
    // No preventDefault: a press that turns out to be a tap must still click.
  }

  const handlePointerMove = (e) => {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    if (pointerReleased(e.buttons)) {
      // A mouse or pen was let go off the panel, so no `pointerup` came
      // here, and this is the pointer hovering back with nothing pressed.
      // Without this the sheet would follow the hover.
      dragRef.current = null
      if (drag.phase === 'dragging') snapBack(SHEET_SNAP_MAX_MS)
      return
    }
    const panel = e.currentTarget
    const next = dragMove(
      drag,
      { x: e.clientX, y: e.clientY, t: e.timeStamp },
      // Read once, at the claim: a sheet caught mid-animation is picked up
      // from where it is.
      () => translationOf(getComputedStyle(panel).transform).y,
    )
    if (next.phase === 'rejected') {
      dragRef.current = null
      return
    }
    dragRef.current = next
    if (next.phase !== 'dragging') return
    if (drag.phase === 'pending') {
      try {
        panel.setPointerCapture?.(e.pointerId)
      } catch {
        // The pointer is already gone; the moves that arrive still track.
      }
      settlingRef.current = false
    }
    const styles = dragStyles(next.offset, heightRef.current)
    writeStyles(panel, styles.panel)
    writeStyles(scrimRef.current, styles.scrim)
  }

  const handlePointerUp = (e) => {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    dragRef.current = null
    // Never claimed: it was a tap, and the click belongs to whatever was hit.
    if (drag.phase !== 'dragging') return
    const r = dragEnd(drag, { t: e.timeStamp, height: heightRef.current, inset: kbRef.current })
    if (r.action === 'dismiss') {
      // The closing effect writes the exit styles, from this duration.
      exitRef.current = { duration: r.duration }
      haptics.tick()
      onClose()
    } else if (r.action === 'snap') {
      snapBack(r.duration)
    }
  }

  /** The system took the pointer (notification shade, a call): go back to rest. */
  const handlePointerCancel = (e) => {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    dragRef.current = null
    if (drag.phase === 'dragging') snapBack(SHEET_SNAP_MAX_MS)
  }

  /**
   * The panel's capture ended without a `pointerup`.
   *
   * Only the panel's own loss counts. A touch is captured by the element it
   * landed on until the claim moves the capture to the panel, and that
   * element's `lostpointercapture` bubbles through here at the very moment
   * the drag starts. And only a claimed drag ever held the capture, so for a
   * pointer that is still pending this is the echo of an older drag being
   * replaced (a mouse reuses its pointer id).
   */
  const handleLostPointerCapture = (e) => {
    if (e.target !== e.currentTarget) return
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId || drag.phase !== 'dragging') return
    dragRef.current = null
    snapBack(SHEET_SNAP_MAX_MS)
  }

  const handleTransitionEnd = (e) => {
    if (e.target !== e.currentTarget) return
    if (e.propertyName !== 'transform' && e.propertyName !== 'opacity') return
    if (closing) {
      if (exitArmedRef.current) finish()
      return
    }
    if (settlingRef.current) {
      // The snap-back has landed: hand the panel back to the stylesheet.
      settlingRef.current = false
      writeStyles(panelRef.current, CLEAR_STYLES.panel)
      writeStyles(scrimRef.current, CLEAR_STYLES.scrim)
    }
  }

  return (
    <>
      <div
        ref={scrimRef}
        className="sheet-scrim fixed inset-0 z-50"
        data-state={state}
        onClick={closing ? undefined : onClose}
        // The backdrop is a convenience, not the only way out: Escape, the
        // back gesture and the sheet's own close control all work. Marked
        // hidden so it is not announced as an interactive element with no name.
        aria-hidden="true"
      />

      <div ref={wrapRef} data-anchor={anchor} className={sheetWrapClass({ alwaysCenter, desktopCenter, closing })}>
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
          data-state={state}
          data-center={alwaysCenter ? 'true' : undefined}
          data-anchor={anchor}
          className={`sheet-panel relative pointer-events-auto w-full ${maxWidth} focus:outline-none`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          onTransitionEnd={handleTransitionEnd}
        >
          <div
            className={`sheet-surface bg-card border border-border overflow-hidden flex flex-col ${
              alwaysCenter ? 'rounded-sheet' : desktopCenter ? 'rounded-t-sheet sm:rounded-sheet' : 'rounded-t-sheet'
            }`}
          >
            {/* A centred dialog is not something you drag down to dismiss:
                that gesture belongs to a sheet anchored to an edge. */}
            {!alwaysCenter && (
              <div
                data-sheet-drag
                aria-hidden="true"
                className={`w-full flex justify-center py-2.5 shrink-0 cursor-grab active:cursor-grabbing ${
                  desktopCenter ? 'sm:hidden' : ''
                }`}
              >
                <span className="w-10 h-1 rounded-full bg-border" />
              </div>
            )}
            {children}
          </div>
        </div>
      </div>
    </>
  )
}
