/**
 * The arithmetic every touch gesture in the app shares: how fast the finger
 * was going, where that speed would carry something, how a pull past a limit
 * resists, which way a movement is heading, and how long a settle should take
 * so it leaves at the speed the finger let go.
 *
 * Pure functions, no DOM. Positions are CSS pixels, times are milliseconds
 * and velocity is always px per ms. The sheet (sheetGesture.js) and the
 * ledger row (swipeGesture.js) are both built on these.
 */

/** Per-millisecond decay of a released movement, the rate iOS scroll views use. */
export const DECELERATION = 0.998

/** Velocity is measured over the samples from the last this-many milliseconds. */
export const VELOCITY_WINDOW_MS = 100

/** A finger that has not moved for longer than this before lifting has stopped. */
export const VELOCITY_STALE_MS = 80

/** Stiffness of the rubber band: the share of the first pixel that is followed. */
export const RUBBER_BAND_C = 0.55

/** A pointer must travel this far before its direction is decided. */
export const AXIS_LOCK_PX = 10

/** y1 / x1 of cubic-bezier(0.32, 0.72, 0, 1), the --ease-out token: how fast
 *  that curve starts, as a multiple of its average speed. */
export const DRAWER_INITIAL_SLOPE = 2.25

/** Newest samples kept by `pushSample`, whatever the window. */
const MAX_SAMPLES = 20

/**
 * @param {number} n
 * @param {number} lo
 * @param {number} hi
 * @returns {number} `n`, held inside `[lo, hi]`
 */
export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n))
}

/**
 * @typedef {{p: number, t: number}} Sample - a position on one axis and its timestamp (ms)
 */

/**
 * Add a pointer sample to the velocity window.
 *
 * Returns a new array: `sample` appended, samples older than
 * `sample.t - windowMs` dropped, and only the newest 20 kept. A sample with a
 * non-finite position or time is ignored, and the same array instance comes
 * back unchanged.
 *
 * @param {Sample[]} samples
 * @param {Sample} sample
 * @param {number} [windowMs]
 * @returns {Sample[]}
 */
export function pushSample(samples, sample, windowMs = VELOCITY_WINDOW_MS) {
  if (!Number.isFinite(sample?.p) || !Number.isFinite(sample?.t)) return samples
  const oldest = sample.t - windowMs
  const next = samples.filter((s) => s.t >= oldest)
  next.push({ p: sample.p, t: sample.t })
  return next.length > MAX_SAMPLES ? next.slice(next.length - MAX_SAMPLES) : next
}

/**
 * Release velocity in px per ms: distance over time across the window.
 *
 * Zero for fewer than two samples, for a time span that is not positive, and
 * when `now` is given and the last sample is more than `VELOCITY_STALE_MS`
 * old (the finger stopped before it lifted).
 *
 * @param {Sample[]} samples
 * @param {number} [now] - the time of the release
 * @returns {number}
 */
export function velocityFrom(samples, now) {
  if (!samples || samples.length < 2) return 0
  const first = samples[0]
  const last = samples[samples.length - 1]
  const dt = last.t - first.t
  if (!(dt > 0)) return 0
  if (now !== undefined && now !== null && now - last.t > VELOCITY_STALE_MS) return 0
  return (last.p - first.p) / dt
}

/**
 * Where a movement released at `velocity` would come to rest.
 *
 * Apple's `(v / 1000) * d / (1 - d)` with `v` in px per second, written for
 * px per ms. At the default deceleration it is `position + velocity * 499`.
 *
 * @param {number} position
 * @param {number} velocity - px per ms
 * @param {number} [deceleration]
 * @returns {number}
 */
export function project(position, velocity, deceleration = DECELERATION) {
  return position + (velocity * deceleration) / (1 - deceleration)
}

/**
 * How far something moves when it is pulled `distance` past its limit: less
 * and less the further it goes, and never as far as `dimension`.
 *
 * @param {number} distance - how far past the limit the finger is
 * @param {number} dimension - the most the result can approach
 * @param {number} [c] - stiffness
 * @returns {number} zero for a distance at or below zero
 */
export function rubberBand(distance, dimension, c = RUBBER_BAND_C) {
  if (!(distance > 0)) return 0
  return (distance * dimension * c) / (dimension + c * distance)
}

/**
 * Decide which way a pointer is heading.
 *
 * @param {number} dx
 * @param {number} dy
 * @param {number} [threshold]
 * @returns {'x'|'y'|null} `null` until it has travelled `threshold`; then
 *   `'x'` if it moved further sideways than vertically, else `'y'`
 */
export function lockAxis(dx, dy, threshold = AXIS_LOCK_PX) {
  if (Math.hypot(dx, dy) < threshold) return null
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
}

/**
 * Did this pointer's press end where the element could not see it?
 *
 * A mouse or pen that is pressed on an element, slid off it and released
 * sends that element no `pointerup` (only a touch is captured by the element
 * it landed on). The next move it sends over the element then arrives with
 * no button down, and a gesture still tracking that pointer must drop it
 * instead of following a hover.
 *
 * @param {number} buttons - `PointerEvent.buttons` of a `pointermove`
 * @returns {boolean} `true` only for exactly `0`; a finger or pen in contact
 *   and any held mouse button are not zero, and a missing value is not
 *   taken as a release
 */
export function pointerReleased(buttons) {
  return buttons === 0
}

/**
 * How long a transition over `distance` should run so that it starts at the
 * speed the finger was moving: the velocity hand-off. `slope` is the
 * easing curve's initial slope, so `slope * distance / duration` is the
 * transition's starting speed.
 *
 * @param {object} args
 * @param {number} args.distance - px still to travel (sign ignored)
 * @param {number} args.speedToward - px per ms toward the target; zero or
 *   negative when still or moving away
 * @param {number} [args.min]
 * @param {number} [args.max]
 * @param {number} [args.slope]
 * @returns {number} whole milliseconds: `0` when there is nowhere to go,
 *   `max` when still or moving away, otherwise the hand-off inside `[min, max]`
 */
export function settleDuration({ distance, speedToward, min = 120, max = 260, slope = DRAWER_INITIAL_SLOPE }) {
  const d = Math.abs(distance)
  if (d < 0.5) return 0
  if (speedToward <= 0.01) return max
  return Math.round(clamp((slope * d) / speedToward, min, max))
}

/**
 * The translation in a computed `transform` value.
 *
 * @param {string} transform - what `getComputedStyle(el).transform` returns
 * @returns {{x: number, y: number}} zeros for `'none'`, `''` or anything
 *   that is not a readable `matrix()` or `matrix3d()`
 */
export function translationOf(transform) {
  const match = /^\s*matrix(3d)?\(([^)]*)\)\s*$/.exec(typeof transform === 'string' ? transform : '')
  if (!match) return { x: 0, y: 0 }
  const values = match[2].split(',').map((v) => (v.trim() === '' ? NaN : Number(v)))
  const at = match[1] ? 12 : 4
  const x = values[at]
  const y = values[at + 1]
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 }
  return { x, y }
}
