/**
 * Three short buzzes, where the device actually supports them.
 *
 * - `tick`: a gesture landed (a sheet flicked away, a ledger row revealed).
 * - `confirm`: something was saved or logged.
 * - `warn`: something destructive happened (a void).
 *
 * `navigator.vibrate` is desktop-absent and iOS-Safari-absent -- calling it
 * where it does not exist is a silent no-op in every browser that matters
 * here, so the guard is defensive rather than load-bearing, and a throw
 * inside (some browsers refuse without a recent user gesture) must never
 * take down the action it was decorating.
 */

/** Vibration patterns: ms, or an on/off/on pattern. */
export const PATTERNS = Object.freeze({ tick: 8, confirm: 15, warn: Object.freeze([20, 40, 20]) })

/** @param {'tick'|'confirm'|'warn'} name */
function buzz(name) {
  try {
    navigator.vibrate?.(PATTERNS[name])
  } catch {
    // Decoration, not a dependency.
  }
}

function tick() {
  buzz('tick')
}

function confirm() {
  buzz('confirm')
}

function warn() {
  buzz('warn')
}

/**
 * The only way to buzz. An object, not three loose exports, so a call site
 * that loses its import cannot fall through to `window.confirm`. The methods
 * take no arguments: the patterns are the three above and nothing else.
 */
export const haptics = Object.freeze({ tick, confirm, warn })
