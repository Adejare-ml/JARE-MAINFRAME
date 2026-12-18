/**
 * The few DOM reads and writes the gesture components share. Thin on purpose:
 * every decision lives in the pure modules (gesture.js, sheetGesture.js,
 * swipeGesture.js) and these only ask the browser a question or apply an
 * answer.
 */

/** A media query's answer; false where `matchMedia` is missing or throws. */
function matches(win, query) {
  try {
    return win?.matchMedia?.(query)?.matches === true
  } catch {
    return false
  }
}

/**
 * Has the owner asked the system to remove animations?
 *
 * @param {Window} [win]
 * @returns {boolean}
 */
export function prefersReducedMotion(win = globalThis.window) {
  return matches(win, '(prefers-reduced-motion: reduce)')
}

/**
 * Is the viewport at Tailwind's `sm:` breakpoint or wider, where a
 * `desktopCenter` sheet is a centred card?
 *
 * @param {Window} [win]
 * @returns {boolean}
 */
export function isWideViewport(win = globalThis.window) {
  return matches(win, '(min-width: 40rem)')
}

/**
 * Write inline styles straight onto an element, outside React. `''` clears a
 * property. Does nothing for a missing element or missing styles.
 *
 * @param {HTMLElement | null | undefined} el
 * @param {Record<string, string> | null | undefined} styles
 */
export function writeStyles(el, styles) {
  if (!el || !styles) return
  Object.assign(el.style, styles)
}
