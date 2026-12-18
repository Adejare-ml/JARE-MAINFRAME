# Proposal 5 spec (revision 2): the thumb pass

Sheet gesture, quick log figure, More slot, press feedback, SwipeRow, haptics. All paths are under `/home/user/JARE-MAINFRAME`. Line numbers refer to commit `7845830`. Baseline measured in this session: `npm test` 83 files and 1351 tests passing; `npm run lint` 0 errors, 43 warnings.

## 0. What changed from revision 1

Fixed (reviewers were right, each checked against the code):
- Scroll containment no longer uses `.sheet-surface *`; it would have cut chaining between QuickLog's category list (`QuickLog.jsx:384`) and its body scroller (`:634`).
- Controls inside a drag zone are never drag starts, and the slop is 10px, so a sloppy tap on Close or Back still clicks.
- Flick threshold raised from 0.11 to 0.4 px/ms, and under 24px of travel never dismisses.
- "Reopen during exit" is no longer promised to the owner: the closing scrim (`z-50`) covers the + button (`z-40`).
- Task order: all four `--nav-height` adoptions land in one task with one test.
- The closing pointer guard (`Sheet.jsx:135`) is kept and made testable.
- The CSS replacement range is 272-296, so the centred-dialog rules (298-308) survive, with a pin test.
- `travel`, `pushSample` and the amount-edit edge cases are now defined exactly.
- The keyboard-up consequence for the Android back gesture is stated, and the checklist item is rewritten.

Cut:
- The `@custom-variant hover` override. Tailwind 4.3.5 already wraps `hover:` in `@media (hover: hover)` (`node_modules/tailwindcss/dist/lib.mjs`, and the existing `dist/assets/*.css`).
- Escape closing without animation, `onExited`, `rubberBandInverse`, `transitionMs`, `suppressNextClick`, the `--touch` shots flag, `isInMore` sub-paths, the absent-identifier grep tests, the haptics Kit buttons.
- `--ease-drawer`: it had the same value as the existing `--ease-out`.

Added from the reviews: offsets read at claim time, pure style builders so the reduced-motion branches are tested, keyboard lift by transform, mouse ignored by `SwipeRow`, drag-zone touch rule scoped to draggable anchors, an integration test of the hook with `leaveSheetThen`.

## 1. Facts the design rests on

- Vitest runs in plain Node; no jsdom or happy-dom, and none may be added. Two techniques were probed against the real sources:
  - `vi.mock('react', ...)` with stub `useRef`/`useEffect` lets a test call `useDismissable(...)`, capture the effect, and run it against `vi.stubGlobal('window'|'document', fake)`.
  - `renderToStaticMarkup(createElement(...))` renders `Sheet`, `BottomNav` (inside `MemoryRouter`) and `Readout`. Test files stay `.js` and use `createElement`.
- `eslint .` lints `tests/**/*.js` with Node globals only (`eslint.config.js`). A bare `window` or `document` in a test is a `no-undef` error: reference fakes through local variables or `globalThis`. `react-hooks/refs` and `set-state-in-effect` are warnings, so the new ref code adds warnings, not errors.
- `QuickLog.jsx:306-317` returns only the floating button when closed, so its `Sheet` unmounts at once and quick log has no exit animation today.
- `QuickLog.jsx:364` uses `autoFocus`, but `useDismissable.js:67` focuses the panel afterwards in a passive effect, so today the amount field loses focus on open and the keyboard does not stay up.
- Navigating from inside an open sheet is unsafe today: the hook's cleanup calls `history.back()` (`useDismissable.js:115-118`) after the router has pushed, undoing the navigation.
- `BottomNav.jsx:20` uses `::before` for the active rule, so nav items cannot use a `::before` press surface.
- `--ease-out` is already `cubic-bezier(0.32, 0.72, 0, 1)` (`index.css:103`), the drawer curve.
- The ledger has no long-press; select mode is a toggle button (`Transactions.jsx:808`). The only row pointer handlers are the swipe ones (`:1067-1068`).
- Every `Sheet` caller's `onClose` closes unconditionally (checked all 14 call sites).
- `index.html` sets `viewport-fit=cover` and no `interactive-widget`, so on Android Chrome the keyboard shrinks only the visual viewport. `index.html` is not changed; the maths in 5.6 is also correct if the layout viewport resizes.
- `Icon` already has `more` and `chevR`.

## 2. Goals

1. `Sheet` is a real gesture: header drag, 1:1 tracking, velocity or distance dismissal, exit from the current offset, upward rubber-band, scrim tied to progress, completion on `transitionend`, keyboard-safe sizing.
2. All gesture maths and all inline-style decisions are pure, unit-tested functions under `src/lib`.
3. Quick log shows a large live grouped figure on the system decimal keyboard and opens with the keyboard up, with no scroll jump. Button, toast, page and bulk-bar offsets derive from `--nav-height`.
4. The bottom bar's fifth slot becomes More: Diet, Debts, Projects, Repairs, Settings.
5. One press vocabulary in `src/index.css`.
6. `SwipeRow` follows the finger in the ledger without changing what the swipe does.
7. `haptics.js` exposes exactly `tick`, `confirm`, `warn`.
8. Kit demos, shots flags, updated motion rules in `docs/design-system.md`.

## 3. Non-goals

- No custom keypad, spring library, new dependency or migration. `scripts/db-test.mjs` and `src/lib/schema.js` are untouched.
- No dragging a sheet from its scrolling content. No full-swipe-to-commit on ledger rows.
- No route transitions, sliding nav indicator, toast swipe. The toast `EXIT_MS` timer stays.
- No change to `Sheet`'s props, to Escape (it keeps today's animated exit), to `Settings.jsx`, `Budget.jsx`, `DailyHQ.jsx`, `index.html`, the sidebar order, or `MealCapture.jsx` beyond its haptics import.
- `resolveSwipe` and its constants stay exported and unchanged.
- No global hover variant override.

## 4. CSS (`src/index.css`)

### 4.1 Tokens

In `@theme`, replace the comment at line 102 and add one token after line 104:

```css
/* Motion. --ease-out is the drawer curve: sheets, indicators, progress and
 * anything settling after a finger. --ease-enter is the strong ease-out for
 * enters and press release. --ease-standard is for state changes. */
--ease-enter: cubic-bezier(0.23, 1, 0.32, 1);
```

In the `:root` block at line 107 add:

```css
--nav-bar-height: 3.5rem; /* BottomNav items are min-h-14 */
--nav-height: calc(var(--nav-bar-height) + env(safe-area-inset-bottom, 0px));
```

`--nav-height` is the same at every breakpoint; existing `lg:` overrides keep desktop unchanged.

### 4.2 Motion header comment (lines 259-262)

Rewrite: transform and opacity only; transitions for anything a finger can interrupt; under reduced motion movement is off and sheets fade over 120ms or less.

### 4.3 Press (replaces lines 264-270)

```css
.press { transition: transform var(--dur-press) var(--ease-enter); }
.press:active:not(:disabled) { transform: scale(0.98); }

.press-surface { position: relative; isolation: isolate; }
.press-surface::before {
  content: ""; position: absolute; inset: 0; z-index: -1;
  background: var(--color-surface-2); border-radius: inherit;
  opacity: 0; pointer-events: none;
  transition: opacity var(--dur-press) var(--ease-enter);
}
.press-surface:active:not(:disabled)::before { opacity: 1; transition-duration: 0ms; }
@media (hover: hover) and (pointer: fine) {
  .press-surface:hover:not(:disabled)::before { opacity: 1; }
}
```

- `.press` changes curve from `--ease-standard` to `--ease-enter`; scale and duration stay.
- `.press-surface` is for full-width rows, where a scale would shift the amount. Press-down is instant; release eases over 120ms.
- Both are unlayered, so they beat Tailwind utilities on the same element: `.press` replaces any `transition-*` class and `.press-surface` forces `position: relative`. Never put `.press-surface` on a `fixed` or `absolute` element.

### 4.4 Sheet block (replaces lines 272-296 only)

Lines 297-308, the two `[data-center="true"]` rules, are not touched.

```css
.sheet-scrim {
  background: rgba(0, 0, 0, 0.6); opacity: 1; touch-action: none;
  transition: opacity var(--dur-sheet) var(--ease-out);
  @starting-style { opacity: 0; }
}
.sheet-scrim[data-state="closing"] { opacity: 0; transition-duration: var(--dur-sheet-exit); }

/* No pull-to-refresh behind an open sheet. */
html:has(.sheet-scrim) { overscroll-behavior-y: contain; }

/* Keyboard lift: by transform, so it animates and never reflows. */
.sheet-wrap {
  transform: translateY(calc(var(--sheet-kb, 0px) * -1));
  transition: transform var(--dur-state) var(--ease-out);
}
.sheet-wrap[data-anchor="center"] { transform: translateY(calc(var(--sheet-kb, 0px) * -0.5)); }
@media (width >= 40rem) {
  .sheet-wrap[data-anchor="bottom-center"] { transform: translateY(calc(var(--sheet-kb, 0px) * -0.5)); }
}

.sheet-panel {
  transform: translateY(0);
  transition: transform var(--dur-sheet) var(--ease-out);
  @starting-style { transform: translateY(100%); }
}
.sheet-panel[data-state="closing"] {
  transform: translateY(calc(100% + var(--sheet-kb, 0px)));
  transition-duration: var(--dur-sheet-exit);
}

.sheet-surface { max-height: calc(var(--sheet-vh, 100dvh) * 0.9); overscroll-behavior: contain; }
.sheet-panel[data-anchor^="bottom"] .sheet-surface {
  padding-bottom: max(0px, calc(env(safe-area-inset-bottom, 0px) - var(--sheet-kb, 0px)));
}
/* Card-coloured filler under a bottom sheet: seen only while it is
 * rubber-banded upward or the keyboard lift is settling. */
.sheet-panel[data-anchor^="bottom"]::after {
  content: ""; position: absolute; left: 0; right: 0; top: calc(100% - 1px); height: 6rem;
  background: var(--color-card); border-inline: 1px solid var(--color-border); pointer-events: none;
}
@media (width >= 40rem) {
  .sheet-panel[data-anchor="bottom-center"]::after { display: none; }
  .sheet-panel[data-anchor="bottom-center"] .sheet-surface { padding-bottom: 0; }
}

/* Drag zones take the touch only where the sheet can actually be dragged. */
.sheet-panel[data-anchor="bottom"] [data-sheet-drag] { touch-action: none; user-select: none; -webkit-user-select: none; }
@media (width < 40rem) {
  .sheet-panel[data-anchor="bottom-center"] [data-sheet-drag] { touch-action: none; user-select: none; -webkit-user-select: none; }
}
```

Stated changes: bottom sheets gain safe-area bottom padding (none today); the closing transform also clears the keyboard lift.

### 4.5 Other edits

- `.toast` and `.row-enter`: `var(--ease-out)` becomes `var(--ease-enter)`. Same durations.
- Add `.swipe-row-slide { touch-action: pan-y; }`.
- After the focus block (line 227) add `.amount-input:focus-visible { outline: none; }`. The field shows focus with an accent underline on its wrapper.
- Progress, the segmented indicator, the centred fade, milestone and check-pop keep `--ease-out`.

### 4.6 Reduced motion (inside the block at lines 402-449)

Replace the sheet rules (lines 406-419) with:

```css
.sheet-wrap { transition: none; }
.sheet-panel,
.sheet-panel[data-state="closing"],
.sheet-panel[data-center="true"] {
  transform: none; opacity: 1; transition: opacity 120ms linear;
  @starting-style { transform: none; opacity: 0; }
}
.sheet-panel[data-state="closing"],
.sheet-panel[data-center="true"][data-state="closing"] { opacity: 0; transition-duration: 100ms; }
.sheet-scrim { transition: opacity 120ms linear; }
.sheet-scrim[data-state="closing"] { transition-duration: 100ms; }
.press-surface::before { transition: none; }
```

Behaviour change, stated: under reduced motion a sheet used to appear and vanish instantly (`Sheet.jsx:100-102`). It now fades in over 120ms and out over 100ms, with no movement, for all three shapes. The centred selectors are listed because `.sheet-panel[data-center="true"]` (lines 298-305) outranks a bare `.sheet-panel`.

## 5. Pure modules

Every function is a named export with JSDoc and no DOM access unless stated. Velocity is always px per ms.

### 5.1 `src/lib/gesture.js` (new)

```js
export const DECELERATION = 0.998
export const VELOCITY_WINDOW_MS = 100
export const VELOCITY_STALE_MS = 80
export const RUBBER_BAND_C = 0.55
export const AXIS_LOCK_PX = 10
export const DRAWER_INITIAL_SLOPE = 2.25   // y1/x1 of cubic-bezier(0.32, 0.72, 0, 1), --ease-out

export function clamp(n, lo, hi)
export function pushSample(samples, sample, windowMs = VELOCITY_WINDOW_MS)
export function velocityFrom(samples, now)
export function project(position, velocity, deceleration = DECELERATION)
export function rubberBand(distance, dimension, c = RUBBER_BAND_C)
export function lockAxis(dx, dy, threshold = AXIS_LOCK_PX)
export function settleDuration({ distance, speedToward, min = 120, max = 260, slope = DRAWER_INITIAL_SLOPE })
export function translationOf(transform)
```

- `pushSample`: returns a new array with `{p, t}` appended, drops samples older than `sample.t - windowMs`, keeps the newest 20. For a non-finite `p` or `t` it returns the same array instance unchanged.
- `velocityFrom`: `0` for fewer than two samples, for `dt <= 0`, or when `now` is given and `now - last.t > VELOCITY_STALE_MS`. Otherwise `(last.p - first.p) / (last.t - first.t)`.
- `project`: `position + velocity * deceleration / (1 - deceleration)`. Apple's `(v/1000) * d/(1-d)` with `v` in px/s; at 0.998 it is `position + velocity * 499`.
- `rubberBand`: `0` for `distance <= 0`, else `(distance * dimension * c) / (dimension + c * distance)`.
- `lockAxis`: `null` while `Math.hypot(dx, dy) < threshold`; then `'x'` if `|dx| > |dy|`, else `'y'`.
- `settleDuration`: `0` when `|distance| < 0.5`; `max` when `speedToward <= 0.01`; otherwise `Math.round(clamp(slope * |distance| / speedToward, min, max))`. The slope makes the transition's starting speed equal the release speed: that is the velocity hand-off.
- `translationOf`: `'none'`, `''` or anything unparseable gives `{x: 0, y: 0}`; `matrix(a,b,c,d,tx,ty)` gives indices 4 and 5; `matrix3d(...)` gives 12 and 13.

### 5.2 `src/lib/sheetGesture.js` (new)

```js
export const DISMISS_VELOCITY = 0.4
export const DISMISS_FRACTION = 0.5
export const MIN_DISMISS_TRAVEL_PX = 24
export const RUBBER_LIMIT_PX = 96
export const SHEET_EXIT_MIN_MS = 100
export const SHEET_EXIT_MAX_MS = 200   // equals --dur-sheet-exit
export const SHEET_SNAP_MIN_MS = 120
export const SHEET_SNAP_MAX_MS = 260   // equals --dur-sheet
export const SHEET_WATCHDOG_MS = SHEET_SNAP_MAX_MS + 80
export const DRAG_IGNORE_SELECTOR = 'button, a, input, select, textarea, label, [role="button"], [contenteditable="true"]'
export const EXIT_TRANSFORM = 'translate3d(0, calc(100% + var(--sheet-kb, 0px)), 0)'
export const CLEAR_STYLES = { panel: { transform: '', transition: '', willChange: '' }, scrim: { opacity: '', transition: '' } }

export function sheetAnchor({ alwaysCenter, desktopCenter })          // 'center' | 'bottom-center' | 'bottom'
export function sheetWrapClass({ alwaysCenter, desktopCenter, closing })
export function sheetCanDrag({ alwaysCenter, desktopCenter, wide })
export function sheetOffset(raw)
export function dragBegin({ x, y, t, pointerId })
export function dragMove(state, { x, y, t }, readOffset = () => 0)
export function dragEnd(state, { t, height, inset = 0 })
export function sheetReleaseAction({ offset, velocity, height })
export function scrimOpacity(offset, height)
export function dragStyles(offset, height)
export function releaseStyles({ action, duration, reduced })
export function sheetViewport({ innerHeight, viewportHeight, viewportOffsetTop = 0, scale = 1 })
```

State: `{ phase: 'pending'|'dragging'|'rejected', pointerId, x0, y0, baseY, startRaw, raw, offset, samples }`.

- `sheetWrapClass`: `'sheet-wrap fixed z-50 flex justify-center pointer-events-none'`, plus `' [&_*]:pointer-events-none'` when `closing`, plus the position variant exactly as `Sheet.jsx:136-140`: `inset-0 items-center p-4`, or `inset-0 items-end sm:items-center p-0 sm:p-4`, or `bottom-0 left-0 right-0`. The closing guard stops a second tap on Save or Log during the exit.
- `sheetCanDrag`: `!alwaysCenter && !(desktopCenter && wide)`.
- `sheetOffset(raw)`: `raw` when `raw >= 0`, else `-rubberBand(-raw, RUBBER_LIMIT_PX)`.
- `dragBegin`: `{ phase: 'pending', pointerId, x0: x, y0: y, baseY: y, startRaw: 0, raw: 0, offset: 0, samples: [] }`.
- `dragMove`:
  - `pending`: `axis = lockAxis(x - x0, y - y0)`. `null` returns the same state. `'x'` returns `phase: 'rejected'`. `'y'` claims: call `readOffset()` once (the panel's translation right now, so a sheet caught mid-animation does not jump), then return `phase: 'dragging'`, `baseY: y`, `startRaw` set to that value, `raw: startRaw`, `offset: sheetOffset(startRaw)`, `samples: [{p: y, t}]`.
  - `dragging`: `raw = startRaw + (y - baseY)`, `offset = sheetOffset(raw)`, `samples = pushSample(samples, {p: y, t})`.
  - `rejected`: returned unchanged.
- `sheetReleaseAction`, in this order:
  1. `height` not above 0: `'snap'`.
  2. `offset < MIN_DISMISS_TRAVEL_PX`: `'snap'`.
  3. `velocity <= -DISMISS_VELOCITY`: `'snap'`.
  4. `velocity >= DISMISS_VELOCITY`: `'dismiss'`.
  5. `'dismiss'` when `project(offset, velocity) > height * DISMISS_FRACTION`, else `'snap'`.
- `dragEnd`: `{ action: 'none' }` unless `phase === 'dragging'`. Otherwise `velocity = velocityFrom(samples, t)`, `action = sheetReleaseAction(...)`, and it returns `{ action, velocity, duration }`:
  - dismiss: `settleDuration({ distance: height + inset - offset, speedToward: velocity, min: SHEET_EXIT_MIN_MS, max: SHEET_EXIT_MAX_MS })`.
  - snap: `settleDuration({ distance: Math.abs(offset), speedToward: offset > 0 ? -velocity : velocity, min: SHEET_SNAP_MIN_MS, max: SHEET_SNAP_MAX_MS })`.
- `scrimOpacity`: `1` when `height` is not above 0, else `clamp(1 - Math.max(0, offset) / height, 0, 1)`.
- `dragStyles`: `{ panel: { transform: 'translate3d(0, <offset>px, 0)', transition: 'none', willChange: 'transform' }, scrim: { opacity: String(scrimOpacity(offset, height)), transition: 'none' } }`.
- `releaseStyles` returns `{ panel, scrim }` objects of inline style writes (`''` clears a property):
  - dismiss, normal: panel `{ transition: 'transform <d>ms var(--ease-out)', transform: EXIT_TRANSFORM, willChange: '' }`; scrim `{ transition: 'opacity <d>ms var(--ease-out)', opacity: '0' }`.
  - dismiss, reduced: panel `{ transition: '', willChange: '' }` with no `transform` key, so the panel stays where the finger left it and the CSS fade runs in place; scrim `{ transition: '', opacity: '' }`.
  - snap, normal, `duration > 0`: panel `{ transition: 'transform <d>ms var(--ease-out)', transform: 'translate3d(0, 0, 0)', willChange: '' }`; scrim `{ transition: 'opacity <d>ms var(--ease-out)', opacity: '1' }`.
  - snap, reduced or `duration === 0`: `CLEAR_STYLES`.
- `sheetViewport`: `null` if any input is non-finite or `|scale - 1| > 0.01` (pinch zoom is not a keyboard, and must not resize the sheet). Otherwise `{ inset, height }` with `inset = Math.round(innerHeight - viewportHeight - viewportOffsetTop)` floored to 0 when below 1, and `height = Math.round(viewportHeight)`.

### 5.3 `src/lib/motion.js` (new, thin DOM helpers)

```js
export function prefersReducedMotion(win = globalThis.window)   // (prefers-reduced-motion: reduce)
export function isWideViewport(win = globalThis.window)         // (min-width: 40rem)
export function writeStyles(el, styles)                         // Object.assign(el.style, styles); no-op for a null el or styles
```

The first two return `false` when `matchMedia` is missing or throws.

### 5.4 `src/lib/swipeGesture.js` (extended; lines 1-68 untouched)

```js
export const REVEAL_FRACTION = 0.5
export const ROW_FLICK_VELOCITY = 0.3
export const ROW_FLICK_MIN_TRAVEL = 24
export const ROW_SETTLE_MIN_MS = 120
export const ROW_SETTLE_MAX_MS = 180   // equals --dur-state

export function swipeOffset(raw, actionWidth)
export function swipeBegin({ x, y, t, pointerId, pointerType })
export function swipeMove(state, { x, y, t }, { actionWidth, readOffset = () => 0 })
export function swipeReleaseTarget({ offset, velocity, travel, actionWidth })
export function swipeEnd(state, { t, actionWidth })
```

State: `{ phase: 'pending'|'swiping'|'scrolling', pointerId, x0, y0, baseX, startOffset, raw, offset, samples }`.

- `swipeBegin`: returns `null` for `pointerType === 'mouse'`; otherwise a `pending` state.
- `swipeOffset`: `raw` inside `[-actionWidth, 0]`; `rubberBand(raw, actionWidth)` when `raw > 0`; `-(actionWidth + rubberBand(-raw - actionWidth, actionWidth))` when `raw < -actionWidth`.
- `swipeMove`: `pending` uses `lockAxis` from `gesture.js`. `null` returns the same state; `'y'` returns `phase: 'scrolling'`, ignored from then on; `'x'` claims: `startOffset = clamp(readOffset(), -actionWidth, 0)`, `baseX = x`, `raw = startOffset`, `offset = startOffset`, first sample `{p: x, t}`. `swiping` updates `raw = startOffset + (x - baseX)`, `offset = swipeOffset(raw, actionWidth)` and the samples.
- `swipeReleaseTarget`, where `travel` is finger travel since the axis lock:
  - `velocity <= -ROW_FLICK_VELOCITY && travel <= -ROW_FLICK_MIN_TRAVEL`: `'open'`.
  - `velocity >= ROW_FLICK_VELOCITY && travel >= ROW_FLICK_MIN_TRAVEL`: `'closed'`.
  - otherwise `'open'` when `offset <= -actionWidth * REVEAL_FRACTION`, else `'closed'`.
- `swipeEnd`: `{ target: null }` unless `phase === 'swiping'`. Otherwise `travel = state.raw - state.startOffset`, `velocity = velocityFrom(samples, t)`, and it returns `{ target, offset, velocity, duration }` with `offset = target === 'open' ? -actionWidth : 0` and `duration = settleDuration({ distance: Math.abs(offset - state.offset), speedToward: velocity signed toward the target, min: ROW_SETTLE_MIN_MS, max: ROW_SETTLE_MAX_MS })`. The row settles on `--ease-out`, so the default slope is the right one.

Recognition change, stated: the old rule was 60px within 600ms with at most 0.5 off-axis drift, resolved on release. The new rule is an axis lock at 10px, then release past 40px (half the 80px action) or a 24px flick at 0.3 px/ms. A slow deliberate drag now works. Mouse pointers are ignored: by reading the code, a mouse flick today reveals the button and the click that follows closes it at once (`handleRowClick`, `Transactions.jsx:485`), so nothing that worked is lost, and selecting text on desktop cannot open a row. What the reveal does is unchanged.

### 5.5 `src/lib/amountInput.js` (new)

```js
export const MAX_INTEGER_DIGITS = 12
export const MAX_DECIMALS = 2
export function sanitizeAmountAt(raw, caret)      // -> { value, caret, overflow }
export function sanitizeAmount(raw)                // sanitizeAmountAt(raw, 0).value
export function groupAmount(canonical)
export function caretAfterSignificant(text, n)
export function applyAmountEdit(prevText, nextText, caret, { forward = false } = {})
```

- `sanitizeAmountAt`:
  1. Walk `raw`, keeping digits and the first `.`. `k` is the number of kept characters at an index below `caret`.
  2. Split at the dot into integer and decimal parts. `overflow` is true when the integer part has more than 12 digits or the decimal part more than 2, before any truncation.
  3. Strip leading zeros from the integer part, keeping one `0` when it was all zeros. Subtract from `k` the number of stripped zeros (never below 0).
  4. If the integer part is empty and there is a dot, it becomes `0`; add 1 to `k` when `k >= 1`.
  5. Truncate the integer part to 12 digits and decimals to 2; a trailing `.` is kept. Clamp `k` to the value's length.
  - Examples for `value`: `'' → ''`, `'007' → '7'`, `'.5' → '0.5'`, `'12.' → '12.'`, `'1,234.567' → '1234.56'`, `'1.2.3' → '1.23'`, `'abc' → ''`, `'00' → '0'`.
- `groupAmount`: commas every three integer digits, decimal part verbatim. `'1234567.5' → '1,234,567.5'`, `'12.' → '12.'`, `'0.50' → '0.50'`, `'' → ''`.
- `caretAfterSignificant(text, n)`: the index just after the `n`th digit-or-dot in `text`; `0` for `n <= 0`; `text.length` when `n` exceeds the count.
- `applyAmountEdit` returns `{ value, text, caret }`:
  1. `prevCanon = sanitizeAmount(prevText)`; `s = sanitizeAmountAt(nextText, caret)`.
  2. Refused keystroke. If `nextText.length === prevText.length + 1` and either `s.overflow` is true or `nextText` holds more than one `.`, return `{ value: prevCanon, text: prevText, caret: Math.max(0, caret - 1) }`. A thirteenth integer digit, a third decimal anywhere in the decimals, and a second dot are all refused whole; a typed dot never moves the decimal point.
  3. Separator-only deletion. If `s.value === prevCanon` and `nextText.length < prevText.length`, a comma was deleted. Remove one character from `s.value`: at index `s.caret - 1` for backspace (nothing when `s.caret` is 0), or at index `s.caret` when `forward`. Re-run `sanitizeAmountAt` on the result with the caret at the removal point.
  4. `text = groupAmount(value)`; `caret = caretAfterSignificant(text, s.caret)`.
  - A paste or replacement (any other length change) is sanitised with truncation, so `₦1,234.567` gives `1234.56`.

`value` is the canonical ungrouped string. QuickLog's `amount` state keeps holding it, so every `parseFloat(amount)` and `validateTransfer({ amount })` call is unchanged.

### 5.6 `src/lib/sheetNav.js` (new)

```js
/** Leave an open sheet, then run `go`. Returns 'back' or 'direct'. */
export function leaveSheetThen({ close, go, win = globalThis.window })
```

- If `win.history.state?.sheet === true`: register a one-shot `popstate` listener that removes itself and calls `win.setTimeout(go, 0)`, then call `win.history.back()`. Return `'back'`. The hook's own popstate handler (registered earlier, so it runs first) closes the sheet and marks the entry consumed; `close` is not called.
- Otherwise call `close()`, then `go()`, and return `'direct'`. This is the sub-frame window before the hook's deferred push; the hook's cleanup then cancels the push and does not go back.

### 5.7 `src/lib/haptics.js` (rewritten)

```js
export const PATTERNS = Object.freeze({ tick: 8, confirm: 15, warn: [20, 40, 20] })
export const haptics = Object.freeze({ tick, confirm, warn })
```

Each method calls `navigator.vibrate?.(PATTERNS[name])` inside try/catch, as today's guard does. `confirmBuzz` and the free pattern argument are removed; no caller passes a pattern. The export is an object so no call site can fall through to `window.confirm`.

### 5.8 `src/lib/nav.js`

- `/debts` gains `desktopOnly: true`. Comment: the flag now means "no slot of its own on the bottom bar; reached through More on a phone".
- Rewrite the header comment (lines 9-14) and the Settings, Meals and Diet comments to describe More.
- Add:

```js
export const MORE_ITEM = Object.freeze({ key: 'more', label: 'More', icon: 'more' })
const MORE_ORDER = ['/diet', '/debts', '/projects', '/repairs', '/settings']
export const moreItems = () => { /* non-hidden desktopOnly items, sorted by MORE_ORDER, unknown paths last in array order */ }
export const isInMore = (pathname) => moreItems().some((i) => i.path === pathname)
```

- `sidebarItems`, `bottomNavItems`, `secondaryItems` keep their bodies. `bottomNavItems()` now returns four: `/`, `/budget`, `/transactions`, `/goals`. Routes are flat (`App.jsx:94-105`), so exact match is enough.

**Which slot gives way: Debts.** The bar is capped at five by the module's own rule (`nav.js:9`); the brief keeps the first four where they are, so only the fifth can change, and the fifth is Debts. Debts is already brought to him when it matters: Daily HQ attention rows link to `/debts` when a payment is due (`DailyHQ.jsx:677-689`) and push reminders deep-link there (`src/lib/reminders.js:34`). A sixth slot was rejected: at 360px each slot would be 60px and all four kept slots would shift.

## 6. `Sheet.jsx` rebuild

### 6.1 Props

Unchanged. No new prop.

### 6.2 Structure

```jsx
const anchor = sheetAnchor({ alwaysCenter, desktopCenter })
<>
  <div ref={scrimRef} className="sheet-scrim fixed inset-0 z-50" data-state={state}
       onClick={closing ? undefined : onClose} aria-hidden="true" />
  <div ref={wrapRef} data-anchor={anchor} className={sheetWrapClass({ alwaysCenter, desktopCenter, closing })}>
    <div ref={panelRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
         data-state={state} data-center={alwaysCenter ? 'true' : undefined} data-anchor={anchor}
         className={`sheet-panel relative pointer-events-auto w-full ${maxWidth} focus:outline-none`}
         onPointerDown onPointerMove onPointerUp onPointerCancel onLostPointerCapture onTransitionEnd>
      <div className={`sheet-surface bg-card border border-border overflow-hidden flex flex-col ${rounded classes from line 157}`}>
        {!alwaysCenter && (
          <div data-sheet-drag aria-hidden="true"
               className={`w-full flex justify-center py-2.5 shrink-0 cursor-grab active:cursor-grabbing ${desktopCenter ? 'sm:hidden' : ''}`}>
            <span className="w-10 h-1 rounded-full bg-border" />
          </div>
        )}
        {children}
      </div>
    </div>
  </div>
</>
```

- The panel has no `style` prop, so React never overwrites the direct style writes.
- `max-h-[90vh]` is gone; `.sheet-surface` sets the max height and carries the classes the panel carried, so children lay out as before.

### 6.3 Drag zones

A drag may start only when all of these hold for the `pointerdown` target:
- `e.target.closest('[data-sheet-drag]')` is non-null (the zone);
- `e.target.closest(DRAG_IGNORE_SELECTOR)` is null, so a button, link or field inside a zone is never a drag start and its tap is never taken;
- no element from the zone up to the panel has `scrollTop > 0`, so a title row that lives inside a scrolled form cannot move the sheet.

Zones are Sheet's own handle strip plus any caller row marked `data-sheet-drag`:

| File | Row |
|---|---|
| `QuickLog.jsx:620` | the `h-12 border-b` header div |
| `src/components/settings/parts.jsx:17` | `SheetHeader` root div (five Settings sheets; inert on the two `alwaysCenter` ones) |
| `CategoryPickerSheet.jsx:34` | the title row div |
| `MoreSheet.jsx` | its header |
| `Kit.jsx` | the demo sheet header |
| `Debts.jsx:525`, `Projects.jsx:500`, `Repairs.jsx:351` | the `flex items-center justify-between gap-3` title row |
| `AddFoodSheet.jsx:171` | the title row |
| `GoalForm.jsx:209, 227` | both title rows |

`MealCapture.jsx` keeps the handle strip only.

### 6.4 Pointer handling

All drag state is in refs: `dragRef`, `heightRef`, `kbRef`, `exitRef`, `settlingRef`. There is no `setState` during a drag. Style writes go through `writeStyles` with objects from `dragStyles`, `releaseStyles` and `CLEAR_STYLES`.

**`onPointerDown`** returns early when the sheet is closing, `!e.isPrimary` (this alone ignores a second finger), a mouse with `e.button !== 0`, `!sheetCanDrag({ alwaysCenter, desktopCenter, wide: isWideViewport() })`, or the target fails 6.3. Otherwise:
- if an older drag is still tracked, release its capture (try/catch) and drop it; a new primary pointer always replaces old state, so a lost `pointerup` can never lock the sheet;
- `dragRef.current = dragBegin({ x: e.clientX, y: e.clientY, t: e.timeStamp, pointerId: e.pointerId })`;
- `heightRef.current = panel.getBoundingClientRect().height`.

It does not call `preventDefault`.

**`onPointerMove`** ignores other pointer ids, then `next = dragMove(state, sample, () => translationOf(getComputedStyle(panel).transform).y)`:
- `rejected`: clear `dragRef`.
- `pending` to `dragging`: `panel.setPointerCapture?.(id)` in try/catch, `settlingRef.current = false`.
- while `dragging`: write `dragStyles(next.offset, heightRef.current)` to panel and scrim.

**`onPointerUp`** (same pointer id) clears `dragRef`. If the phase was not `dragging`, do nothing: it was a tap. Otherwise `r = dragEnd(state, { t: e.timeStamp, height: heightRef.current, inset: kbRef.current })`:
- **dismiss:** `exitRef.current = { duration: r.duration }`, `haptics.tick()`, `onClose()`. The exit styles are written by the closing effect (6.5), the one place an exit starts.
- **snap:** write `releaseStyles({ action: 'snap', duration: r.duration, reduced: prefersReducedMotion() })`; set `settlingRef.current` when a transition was written.

**`onPointerCancel` and `onLostPointerCapture`** (same pointer id): if the phase is `dragging`, snap back with `SHEET_SNAP_MAX_MS`. Clear `dragRef`.

**`onTransitionEnd`:** ignore unless `e.target === e.currentTarget` and `propertyName` is `transform` or `opacity`.
- While closing: call `finish()` only if `exitArmedRef.current` (6.5).
- While open with `settlingRef` set: write `CLEAR_STYLES` and clear the ref.

### 6.5 Mount and close lifecycle

- Keep the render-phase `isOpen !== prevOpen` adjustment (lines 89-104) but delete the `matchMedia` branch: closing always sets `closing = true`.
- Delete `EXIT_MS`, `DISMISS_THRESHOLD`, the `setTimeout` effect (lines 105-112), `dragY`, `dragging`, `dragStartY` and the three old handlers.
- `finish()`: `if (!closingLiveRef.current) return; closingLiveRef.current = false; setMounted(false); setClosing(false)`. The guard is per closing episode, so a second close still unmounts.
- `useLayoutEffect` keyed on `[closing, mounted]`; do nothing when `!mounted`.
  - **closing:**
    1. Take `drag = dragRef.current`, set `dragRef.current = null` first, then release its capture if it was dragging. Clearing first means the resulting `lostpointercapture` cannot run the snap path.
    2. If `exitRef.current`, write `releaseStyles({ action: 'dismiss', duration: exitRef.current.duration, reduced: prefersReducedMotion() })`. Otherwise write `CLEAR_STYLES`, so the CSS closing rule runs from the current on-screen value (a close by button, scrim or back during a drag exits from where the sheet is).
    3. `closingLiveRef.current = true; exitArmedRef.current = false`. Arm with `requestAnimationFrame(() => { exitArmedRef.current = true })`. This stops the enter transition's own `transitionend`, delivered in the frame the close commits, from unmounting the sheet with no exit.
    4. Arm `setTimeout(finish, SHEET_WATCHDOG_MS)`. `transitionend` is the normal path; the watchdog covers a hidden tab or an exit with no distance.
    5. Cleanup cancels the frame and the timer.
  - **open:** set `closingLiveRef`, `settlingRef` to false and `exitRef` to null, and write `CLEAR_STYLES`. If a caller reopens during the exit, CSS reverses from the current position. This path is for programmatic reopen only: while closing, the scrim covers the page, so the owner cannot tap + mid-exit.
- Contract, already assumed by the scrim and the back gesture: `onClose` closes the sheet. All 14 call sites do.

### 6.6 Keyboard-safe sizing

`useLayoutEffect` keyed on `[mounted]`. Do nothing if `!mounted` or `window.visualViewport` is missing. `apply(e)`:
- return if `closingLiveRef.current` (the lift is frozen during the exit, so the panel leaves below the keyboard line and the wrap does not jump);
- `v = sheetViewport({ innerHeight: window.innerHeight, viewportHeight: vv.height, viewportOffsetTop: vv.offsetTop, scale: vv.scale })`; return if `null`;
- `wrap.style.setProperty('--sheet-kb', v.inset + 'px')`, `wrap.style.setProperty('--sheet-vh', v.height + 'px')`, `kbRef.current = v.inset`;
- only when `e?.type === 'resize'` and the inset went from 0 to above 0: if `document.activeElement` is inside the panel and is not the panel, call `scrollIntoView({ block: 'nearest' })` on it. Never on `scroll`, which would fight the user panning.

Call `apply()` once, subscribe to `vv` `resize` and `scroll`, unsubscribe on cleanup. The variables change only when the viewport changes, never during a drag, and apply to all three anchors, so the centred wallet editor also clears the keyboard.

### 6.7 `src/hooks/useDismissable.js`

One change: line 67 becomes `panelRef?.current?.focus({ preventScroll: true })`, with one sentence added to the comment. Nothing else changes.

## 7. Quick log

### 7.1 `src/components/ui/Readout.jsx`

Extract lines 42-51 into a named export with no behaviour change, and have `Readout` call it:

```js
export function readoutSizeClass(size, len)
```

### 7.2 `src/components/ui/AmountField.jsx` (new)

```jsx
export default function AmountField({ id, value, onChange, onEnter, inputRef, placeholder = '0' })
```

- `text = groupAmount(value)`. Size class: `readoutSizeClass('display', 1 + Math.max(1, text.length))`, so the figure follows the naira overflow steps (32, 26, 22px).

```jsx
<div className={`amount-field inline-flex items-baseline justify-center border-b-2 border-border-strong focus-within:border-accent pb-1 font-sans tabular-nums text-foreground ${sizeClass}`}>
  <span aria-hidden="true" className="text-muted mr-1">₦</span>
  <input ref={inputRef} id={id} type="text" inputMode="decimal" autoComplete="off" autoCorrect="off"
         spellCheck={false} enterKeyHint="next" value={text} placeholder={placeholder}
         style={{ width: `${Math.max(1, text.length)}ch` }}
         className="amount-input bg-transparent border-none p-0 font-semibold placeholder:text-hint" />
</div>
```

- `onChange`: `r = applyAmountEdit(text, e.target.value, e.target.selectionStart ?? e.target.value.length, { forward: e.nativeEvent?.inputType === 'deleteContentForward' })`. Store `r.caret` in a ref, call `onChange(r.value)` when the value changed, and bump a local tick so a refused edit still re-renders.
- A `useLayoutEffect` keyed on `[text, tick]` restores the caret with `setSelectionRange(c, c)` when the input is the active element.
- `onKeyDown`: Enter calls `onEnter?.()`.
- No `.money` class: a figure being typed must not blur in zen mode.

### 7.3 `src/components/ui/QuickLog.jsx`

- **Always render the Sheet.** Replace the early return at lines 306-317. The component returns a fragment: `{!isOpen && <button ...FAB />}` and the `<Sheet>`. The button is still rendered only while closed, exactly as today, so focus behaviour after closing is unchanged (no focus ring appears on +).
  - FAB classes: `press fixed bottom-[calc(var(--nav-height)+1.5rem)] right-4 lg:bottom-8 lg:right-8 z-40 bg-accent text-on-accent w-14 h-14 rounded-full flex items-center justify-center`. With a zero inset this is the same 80px as `bottom-20`.
- **Reset on open intent, not on close.** Add `const open = (openType = 'debit', preset = {}) => { resetForm(); setType(MODES.includes(openType) ? openType : 'debit'); if (preset?.debt?.id) { ...the three setters from lines 98-100 }; setIsOpen(true) }`. The FAB's `onClick` and `openListener` both call it. The effect at lines 85-92 loses its `else resetForm()` branch, so the form no longer snaps back to step 1 during the exit.
- `finishLogged` (line 168): remove `setJustLogged(false)` from the timeout so the check mark stays through the exit; `resetForm` clears it on the next open.
- **Amount step** (lines 358-370): replace the `<div className="flex items-center text-display ...">` block with `<AmountField id="quicklog-amount" value={amount} onChange={setAmount} inputRef={amountRef} onEnter={() => { if (amount && parseFloat(amount) > 0) handleNext() }} />`. The `Label htmlFor="quicklog-amount"` stays.
- **Focus without a jump.** `const amountRef = useRef(null)` and `useEffect(() => { if (isOpen && step === STEPS.AMOUNT) amountRef.current?.focus({ preventScroll: true }) }, [isOpen, step])`. It is a passive effect in the parent, so it runs after the hook's panel focus in the child.
  - Behaviour change, stated: quick log now opens with the keyboard up. Section 6.6 keeps the figure and the Next button above it.
  - Consequence, stated: on Android the back gesture hides the keyboard first, so with the keyboard up, leaving quick log by back takes two presses where today it takes one. With the keyboard down it is still one.
- Line 384: `max-h-[50vh]` becomes `max-h-[50dvh]`.
- Lines 400 and 518 (category and tag tiles): replace `transition-colors duration-150` with `press`.
- Line 444 (wallet rows, full width with a trailing amount): replace `transition-colors duration-150` with `press-surface` and drop `hover:bg-surface-2` from line 445.
- Line 620 gains `data-sheet-drag`. Lines 8 and 162 become the `haptics` import and `haptics.confirm()`.

## 8. Navigation

### 8.1 `src/components/layout/MoreSheet.jsx` (new)

```jsx
export default function MoreSheet({ isOpen, onClose })
```

- Uses `useNavigate` and `useLocation`.
- Renders `<Sheet isOpen={isOpen} onClose={onClose} title="More">` with:
  - a header row: `data-sheet-drag`, classes `flex items-center gap-1 min-h-12 pl-4 pr-1 border-b border-border shrink-0`, an `h2.text-title` "More", and `IconButton name="close" label="Close"`;
  - `<nav aria-label="More" className="overflow-y-auto">` holding `<ListRows>`.
- One `ListRow` per `moreItems()` entry: `onClick={() => go(item.path)}`, `leading={<Icon name={item.icon} size={20} className="text-muted" />}`, `title={item.label}`. On the current route, `trailing` is `<span className="type-data text-muted">Current</span>` and `label` is `` `${item.label}, current page` ``; otherwise `trailing` is the `chevR` icon.
- `go(path)`: if `pathname === path`, call `onClose()`. Otherwise `leaveSheetThen({ close: onClose, go: () => navigate(path) })`.

### 8.2 `src/components/layout/BottomNav.jsx`

- Returns a fragment: the `<nav>` and, outside it, `<MoreSheet>`. The sheet must not sit inside the nav: the nav's `fixed z-40` stacking context would trap the scrim below the + button.
- Inside the nav: the four `NavLink`s as now, then:

```jsx
<button type="button" onClick={() => setMoreOpen(true)} aria-haspopup="dialog" aria-expanded={moreOpen}
        aria-label={inMore ? 'More, current section' : 'More'} className={...same classes as a link...}>
  <Icon name={MORE_ITEM.icon} size={22} />
  <span className="text-xs font-medium leading-4">{MORE_ITEM.label}</span>
</button>
```

- `inMore = isInMore(useLocation().pathname)`. When true the button takes the active-link classes (accent text plus the `before:` top rule).
- All five targets: add `press`, remove `transition-colors duration-150`. `min-h-14` stays; `--nav-bar-height` depends on it.

### 8.3 `src/components/layout/Layout.jsx`

Line 34: `pb-40` becomes `pb-[calc(var(--nav-height)+6.5rem)]` (160px at zero inset, as now). The header gear at line 29 stays.

## 9. Press feedback adoption

| File | Change |
|---|---|
| `ListRow.jsx:36` | `const interactive = 'press-surface'`. Update the JSDoc at lines 6-8. |
| `Segmented.jsx:47` | Add `press`, remove `transition-colors duration-150`. The colour flip becomes instant; the indicator still slides. |
| `ToastContainer.jsx:36` | `bottom-36` becomes `bottom-[calc(var(--nav-height)+5.5rem)]` (144px at zero inset). Rewrite the comment at lines 29-32 without the old class names. |
| `ToastContainer.jsx:62, 71` | Add `press` to both buttons. |
| `Button.jsx`, `IconButton.jsx` | No change; they already use `.press`. |

## 10. `SwipeRow` and the ledger

### 10.1 `src/components/ui/SwipeRow.jsx` (new)

```jsx
export default function SwipeRow({ children, action, actionWidth = 80, revealed = false, onRevealChange, disabled = false, className = '' })
```

```jsx
<div className={`relative overflow-hidden ${className}`}>
  {action && <div className="absolute inset-y-0 right-0 flex" style={{ width: actionWidth }}>{action}</div>}
  <div ref={slideRef} className="swipe-row-slide relative"
       onPointerDown onPointerMove onPointerUp onPointerCancel onLostPointerCapture>
    {children}
  </div>
</div>
```

- Controlled: the parent owns `revealed` and must apply `onRevealChange`. No `style` prop on the slide element.
- **`onPointerDown`:** ignore when `disabled`, when there is no `action`, or when `!e.isPrimary`. Otherwise `trackRef.current = swipeBegin({ x, y, t, pointerId, pointerType: e.pointerType })`, replacing any older state. A mouse gives `null`.
- **`onPointerMove`** (same pointer): `swipeMove(state, sample, { actionWidth, readOffset: () => translationOf(getComputedStyle(slide).transform).x })`.
  - `pending` to `swiping`: `setPointerCapture` (try/catch), `transition = 'none'`, `willChange = 'transform'`.
  - `swiping`: write `translate3d(<offset>px, 0, 0)`.
- **`onPointerUp`:** `r = swipeEnd(state, { t, actionWidth })`; clear `trackRef`. A `null` target is a tap; do nothing.
  - Otherwise write `transition: transform <duration>ms var(--ease-out)` (none under reduced motion), the target transform, and clear `willChange`. Set `writtenRef.current = r.offset`.
  - If the target differs from `revealed`, call `onRevealChange?.(r.target === 'open')`, and `haptics.tick()` when it opened.
- **`onPointerCancel` and `onLostPointerCapture`:** if swiping, settle back to the offset matching the `revealed` prop over `--dur-state`. Clear `trackRef`. Do not call `onRevealChange`.
- A `useLayoutEffect` keyed on `[revealed, disabled, actionWidth, Boolean(action)]`, skipped while a swipe is tracked: `target = revealed && !disabled && action ? -actionWidth : 0`. If `writtenRef.current === target`, return: the gesture already put the row there at its own speed. Otherwise write the transform (no transition on the first run or under reduced motion; `transform var(--dur-state) var(--ease-out)` after) and set `writtenRef.current = target`.
- No click suppression is needed: a touch that moved past the 10px lock does not produce a click, and the mouse is ignored.

### 10.2 `src/pages/Transactions.jsx`

- Line 33: remove the `resolveSwipe` import. Line 99: remove `swipeStart`. Delete `handleSwipeStart` and `handleSwipeEnd` (lines 513-537); move the "inert when" part of that comment to the new call.
- Lines 1025-1146: the outer `div` (key, `relative overflow-hidden`, `row-enter`) stays. Inside it:

```jsx
<SwipeRow
  revealed={isRevealed}
  onRevealChange={(open) => setRevealedId(open ? t.id : null)}
  disabled={selectMode || expandedId === t.id || !hasColumn('transactions.voided')}
  action={!selectMode && hasColumn('transactions.voided') ? voidButton : null}
>
  {mainRow}
</SwipeRow>
{isExpanded && editor}
```

- `voidButton` is the existing button (lines 1033-1048) with `absolute inset-y-0 right-0 w-20` replaced by `w-full`. Its `onClick`, `disabled`, `aria-hidden`, `tabIndex`, label and colours are unchanged.
- `mainRow` loses `onPointerDown`, `onPointerUp` and the inline `style` (lines 1067-1072). In its class, `bg-card hover:bg-surface-2` becomes `bg-card press-surface`, and `press-surface` is also added on the selected or expanded branch.
- Stated changes: the row's `background-color` transition (line 1071) is removed, so the select and expand surface change is instant; and without the `voided` column the row used to slide open onto nothing, where the swipe is now disabled.
- `handleRowClick` (lines 480-511) is unchanged. A tap on a revealed row still closes it.
- Line 1336: `bottom-20` becomes `bottom-[calc(var(--nav-height)+1.5rem)]`.
- Line 32 and line 688: the `haptics` import and `haptics.warn()`.

## 11. Haptics call sites

Replace each import with `import { haptics } from '<same path>/haptics'`. Eleven files, eighteen calls.

| File:line | Call |
|---|---|
| `src/components/diet/AddFoodSheet.jsx:103, 155` | `haptics.confirm()` |
| `src/components/diet/DietToday.jsx:47` | `haptics.confirm()` |
| `src/components/diet/ParsedReview.jsx:78, 109` | `haptics.confirm()` |
| `src/components/diet/PhotoFlow.jsx:132` | `haptics.confirm()` |
| `src/components/diet/WeightTab.jsx:69` | `haptics.confirm()` |
| `src/components/meals/MealCapture.jsx:357` | `haptics.confirm()` |
| `src/components/ui/QuickLog.jsx:162` | `haptics.confirm()` |
| `src/pages/Debts.jsx:228, 255` | `haptics.confirm()` |
| `src/pages/Projects.jsx:219, 246, 260, 272` | `haptics.confirm()` |
| `src/pages/Repairs.jsx:157, 185` | `haptics.confirm()` |
| `src/pages/Transactions.jsx:688` | `haptics.warn()` (a void is destructive) |

New `tick` sites: a sheet drag-dismiss and a `SwipeRow` reveal.

## 12. Kit, shots, docs

### 12.1 `src/dev/Kit.jsx`

Do not reorder existing panels; the other track adds a chart panel.

- **Example sheet** (lines 197-203): give it a `data-sheet-drag` header (title plus close `IconButton`), a scrolling list of 30 rows and one `Input`. Copy: "Drag the header down or flick it, tap the scrim, or press Escape." The button at line 169 keeps the exact text "Open sheet".
- In the "Toast and sheet" panel add two buttons, "Card on desktop" (`desktopCenter`) and "Centred dialog" (`alwaysCenter`), each opening a small sheet. Neither label contains "Open sheet".
- New panel **Amount field**: `AmountField` with local state and a `type-data` line showing the canonical value.
- New panel **Swipe row**: three `SwipeRow`s in a flush `Panel`, each with an 80px danger action, local `revealedId`, the action firing `toast.info('Action tapped')`, and a `type-data` note: "Touch only: use a phone or DevTools touch emulation."

The existing `ListRow`, `Segmented` and `Button` examples show the new press states with no change.

### 12.2 `scripts/shots.mjs`

Additive; the default run is unchanged. Document the flags in the header comment.

- Line 42: the route filter must not treat the argument after a valueless flag as its value. `const BOOLEAN_FLAGS = new Set(['--reduced-motion'])`, and a route is any non-flag argument whose predecessor is not a value-taking flag.
- `--reduced-motion`: pass `reducedMotion: 'reduce'` to `newContext`; file names gain `-reduced`.
- `--open quicklog|more|kit`: after the normal captures, click one locator:
  - `quicklog`: `button[aria-label="Quick log"]`
  - `more`: `nav[aria-label="Main"] button[aria-haspopup="dialog"]`
  - `kit`: `page.getByRole('button', { name: 'Open sheet', exact: true })`

  Then wait for `[role="dialog"]`, wait until `document.getAnimations().every((a) => a.playState !== 'running')` plus 50ms, capture `<name>-sheet-<which>.png`, and run the same overflow and small-text report. Also flag a dialog whose bottom edge is past `window.innerHeight`, and, with `--reduced-motion`, a `.sheet-panel` whose computed `transform` is not `none`.

### 12.3 `docs/design-system.md`

- **Rules:** hover styles apply only where the primary input can hover (Tailwind 4's default for `hover:`; hand-written hover rules use `(hover: hover) and (pointer: fine)`).
- **Tokens:** add `--nav-height` and `--ease-enter`; say `--ease-out` is the drawer curve.
- **Primitives:** update `Sheet` (`data-sheet-drag` zones, keyboard-safe sizing, same props); add `SwipeRow` and `AmountField` rows; note `press` against `press-surface`, that `ListRow` uses `press-surface`, and that both are unlayered.
- **Motion:** rewrite with these rules: transform and opacity only; `--ease-enter` for enters and press release, `--ease-out` for sheets and anything settling after a finger, never ease-in; under 300ms; exit faster than enter; never from `scale(0)`; no new animation on a keyboard-initiated action; transitions, not keyframes, for anything a finger can interrupt; animate from the current on-screen value; feedback on pointer-down; reduced motion is a 100 to 120ms opacity fade with no movement, while a dragged sheet still follows the finger; gesture thresholds live in `src/lib/sheetGesture.js` and `src/lib/swipeGesture.js`.
- **Haptics:** three patterns and when each is used.
- **Navigation:** four slots plus More; `moreItems()` is the source.
- **Tools:** the new shots flags.

## 13. Edge cases

**Sheet**
- A second finger during a drag is ignored; lifting it does nothing.
- A tap on a header button clicks normally however sloppy; a slide that starts on a button never drags the sheet.
- A horizontal movement in the header rejects the gesture for that pointer.
- Under 24px of travel never dismisses, whatever the speed.
- Releasing while still moving down carries on in that direction: the projected end point decides, as on iOS. Stopping first, short of half, returns the sheet.
- Grabbing the sheet during its enter or snap-back picks it up from where it is at the moment the drag is claimed.
- A close by button, scrim or back gesture during a drag cancels the drag and exits from the current offset.
- If `transitionend` never fires, the watchdog unmounts the sheet after 340ms.
- StrictMode double effects: listeners, frames and timers are paired with cleanups; `finish` runs once per close.
- A `desktopCenter` sheet at 640px and wider, and any `alwaysCenter` sheet, cannot be dragged, and its header row scrolls and selects normally.
- Pinch zoom neither moves nor resizes the sheet.
- Closing with the keyboard up: the panel leaves below the keyboard line and the lift does not change mid-exit.

**Quick log**
- Backspace over a comma deletes the digit before it; the Delete key deletes the digit after.
- A thirteenth integer digit, a third decimal and a second dot are refused.
- `.5` becomes `0.5`. Pasting `₦1,234.50` yields `1234.50`.
- A lone `0` or `0.` keeps Next disabled.
- Opened from Debts with a preset, the reset runs before the preset is applied.
- A keyboard whose decimal key types a comma cannot enter kobo; the app is used in English (Nigeria), where the key is a dot.

**Navigation**
- Tapping the row for the current page only closes the sheet.
- Tapping a row before the deferred history push takes the direct path.
- A push notification to `/debts` still resolves, and More shows active.

**SwipeRow**
- A vertical scroll that starts on a row never moves it.
- `pointercancel` (notification shade, incoming call) returns the row to its prior state.
- Dragging right on a closed row rubber-bands and returns.
- Revealing a second row closes the first through the `revealed` prop.
- A mouse drag does nothing.

## 14. Tests

All files are `tests/*.test.js`. PIN tests are written first and must pass on the untouched source.

**`tests/useDismissable.test.js`** (PIN; `vi.mock('react')`, fake `window` and `document`, fake timers)
- `pushes exactly one history entry, deferred by a task`: no `pushState` synchronously; one call after timers run, with `{ sheet: true }`.
- `cancels the deferred push when torn down first, and does not go back`.
- `closes on popstate and does not consume the entry twice`: `onClose` once; cleanup makes no `history.back` call.
- `consumes its entry when closed by a button`: cleanup calls `history.back` once, after the popstate listener is removed.
- `closes on Escape and ignores other keys`.
- `focuses the panel on open`: asserts `focus` was called.
- `returns focus to the opener when it is still in the document, and not when it is gone`.
- `locks the page and restores the inline styles and scroll position`.
- `calls the latest onClose without re-running the effect`.
- `does nothing while closed`.
- After the change: `focuses the panel without scrolling` asserts `{ preventScroll: true }`.
- After `sheetNav.js` exists, an integration case in this file, `leaving through a More row goes back once and navigates after the pop`: the fake window models `history.state`, `pushState`, an asynchronous `back()` that dispatches `popstate`, and listeners. Run the real hook effect, let the push fire, call `leaveSheetThen`, run timers, run the cleanup. Assert `onClose` once, `go` once and after the pop, `history.back` exactly once in total.

**`tests/sheet.test.js`** (SSR)
- PIN `renders nothing while closed`.
- PIN `is a labelled modal dialog when open`: `role="dialog"`, `aria-modal="true"`, `aria-label`, `tabindex="-1"`, `data-state="open"`, scrim `aria-hidden="true"`.
- PIN `a centred dialog has data-center and no handle`.
- PIN `a bottom sheet draws a handle`.
- New `marks its handle strip as a drag zone`.
- New `sets data-anchor for each shape`: `bottom`, `bottom-center`, `center`, on wrap and panel.
- New `wraps its children in sheet-surface inside sheet-wrap`.

**`tests/gesture.test.js`**
- `clamp bounds a value`.
- `pushSample appends without mutating, drops samples outside the window, caps the length`, and `returns the same array for a non-finite sample`.
- `velocityFrom is zero for fewer than two samples`, `is distance over time across the window`, `is negative moving up`, `is zero when the last sample is stale`, `is zero for a zero time span`.
- `project matches Apple's formula` (0, 1 gives 499; 100, -0.2 gives 0.2), `returns the position at zero velocity`.
- `rubberBand is zero at or below zero, grows monotonically, never reaches the dimension` (50, 96 gives about 21.4).
- `lockAxis is null inside 10px`, `locks x for a horizontal move, y for a vertical one, y on a tie`.
- `settleDuration hands off velocity` (300, 3 gives 225), `clamps to min and max`, `uses max when moving away or still`, `is zero for no distance`.
- `translationOf reads matrix, matrix3d and none`.

**`tests/sheetGesture.test.js`**
- `sheetAnchor names the three shapes`.
- `sheetWrapClass keeps the three position variants` (strings equal to today's `Sheet.jsx:136-140`) and `adds the pointer guard only while closing`.
- `sheetCanDrag` truth table (four cases).
- `sheetOffset is 1:1 downward and resisted upward`.
- `dragMove stays pending inside the slop`, `claims a vertical move and re-bases so tracking is 1:1`, `rejects a horizontal move`, `reads the current offset once, at the claim` (a `readOffset` spy returning 40 is called once and the first offset is 40), `tracks offset and samples while dragging`.
- `sheetReleaseAction snaps under 24px of travel at any speed` (offset 8, velocity 1, height 600), `dismisses on a downward flick` (30, 0.5, 600), `snaps a 110px drag on a 600px sheet released at 0.2 px/ms`, `snaps a 24px drag released at 0.11 px/ms` (height 400), `snaps on an upward flick even past half` (400, -0.5, 600), `dismisses a slow release past half` (320, 0, 600), `snaps a slow release short of half` (280, 0, 600), `uses the projection near the threshold` (250 at 0.15 dismisses, 250 at 0.05 snaps, height 600), `snaps when height is unknown`.
- `dragEnd returns none for a tap`, `gives a shorter exit for a faster flick, within 100 to 200ms`, `counts the keyboard inset in the exit distance`, `gives a snap duration within 120 to 260ms`.
- `scrimOpacity is 1 at rest, 0 at full height, linear between, 1 when rubber-banded`.
- `dragStyles writes a transform with no transition and the matching scrim opacity`.
- `releaseStyles for a dismiss carries the duration and the exit transform`, `for a reduced-motion dismiss leaves the transform alone and clears the rest`, `for a snap returns to zero`, `for a reduced-motion or zero-length snap clears everything`.
- `sheetViewport is the hidden strip and the visible height`, `accounts for a panned visual viewport`, `has no inset when the layout viewport already resized`, `is null while pinch-zoomed`, `is null for missing values`.
- `DRAG_IGNORE_SELECTOR covers buttons, links and fields`.
- `duration constants match the CSS tokens`: parse `--dur-sheet`, `--dur-sheet-exit`, `--dur-state` from `src/index.css` and compare with `SHEET_SNAP_MAX_MS`, `SHEET_EXIT_MAX_MS`, `ROW_SETTLE_MAX_MS`. The tokens exist today, so this is never skipped.

**`tests/motion.test.js`**
- `prefersReducedMotion and isWideViewport read matchMedia and survive its absence or a throw`.
- `writeStyles assigns onto style and ignores a missing element`.

**`tests/swipeGesture.test.js`** (existing `resolveSwipe` tests untouched; new blocks)
- `swipeBegin ignores a mouse and accepts touch and pen`.
- `swipeOffset is 1:1 inside the action width and resisted beyond both ends`.
- `swipeMove ignores a vertical gesture for good`, `re-bases at the lock so the row does not jump`, `starts from the row's current offset, read at the claim`.
- `swipeReleaseTarget opens past half`, `closes short of half`, `opens on a left flick with 24px of travel`, `does not open on a fast 10px twitch`, `closes an open row on a right flick`.
- `swipeEnd returns a null target for a tap`, `measures travel from the lock, not from pointer-down`, `returns the target offset and a duration within 120 to 180ms`.

**`tests/amountInput.test.js`**
- `sanitizeAmount`: the eight examples. `groupAmount`: the four examples.
- `sanitizeAmountAt keeps the caret after the same character` for stripped commas, stripped leading zeros and an inserted leading zero, and `reports overflow before truncating`.
- `caretAfterSignificant counts digits and dots only`.
- `applyAmountEdit appends a digit at the end` (`1,234` plus 5 gives `12,345`, caret 6).
- `inserts in the middle and keeps the caret after the typed digit`.
- `backspace over a comma deletes the digit before it` (`1,234`, caret after the comma, gives `234`, caret 0).
- `forward delete over a comma deletes the digit after it`.
- `backspace at the end removes the last digit`.
- `typing a dot first gives 0. with the caret after it`.
- `refuses a thirteenth integer digit`, `refuses a third decimal at the end`, `refuses a third decimal typed mid-decimals` (`12.34` with 9 typed after the dot stays `12.34`), `refuses a second dot before or after the first` (`12.5` stays `12.5`).
- `strips leading zeros and keeps the caret in range`.
- `takes a pasted formatted amount, truncating extra decimals`.
- `clearing gives the empty string`.

**`tests/haptics.test.js`** (rewritten)
- `tick, confirm and warn send their own patterns`.
- `exports exactly three patterns`.
- `confirm keeps the 15ms buzz every confirmation had`.
- The three no-throw cases, kept: no `vibrate`, no `navigator`, a throwing `vibrate`.

**`tests/nav.test.js`** (updated)
- Keep: transactions present, hidden route off both surfaces, secondary modules, hidden-not-secondary, hidden kept in source, no duplicates.
- Change `fits five items` to `holds four slots and leaves the fifth for More`: paths equal `['/', '/budget', '/transactions', '/goals']`.
- Change the Settings test to `keeps Settings out of the bar's own slots and inside More`.
- New `More lists Diet first, then Debts, Projects, Repairs, Settings`.
- New `More never lists a hidden route`.
- New `every non-hidden route is reachable on a phone`: the union of `bottomNavItems()` and `moreItems()` equals `sidebarItems()` as sets.
- New `isInMore is true for the five More routes and false for the four bar routes`.
- New `MORE_ITEM uses a real glyph`.

**`tests/sheetNav.test.js`** (fake window)
- `goes back first and navigates after the pop when the sheet entry is on top`: `history.back` called; `go` not called until `popstate` fires and timers run; `close` not called; listener removed.
- `closes and navigates directly when there is no sheet entry`.

**`tests/motionCss.test.js`** (reads source text). Rule assertions are scoped to the Motion section of `src/index.css`, from the `Motion (docs/design-system.md` banner to the end of the file, so chart styles the other track adds outside it cannot turn these red.
- PIN `reduced motion turns the sheet's movement off`: the reduced-motion block has `.sheet-panel` with `transform: none`.
- PIN `a centred dialog fades and does not slide`: `.sheet-panel[data-center="true"]` has `transform: none` and an opacity transition.
- `declares the enter curve and keeps the drawer curve`: exact `cubic-bezier` strings for `--ease-enter` and `--ease-out`.
- `never eases in`: no `ease-in` that is not `ease-in-out`.
- `no duration token is over 300ms and the sheet exits faster than it enters`.
- `transitions touch only transform, opacity and stroke-dashoffset`.
- `nothing scales from zero`.
- `--nav-height includes the safe-area inset`.
- `the row hover is gated to fine pointers`: `.press-surface:hover` sits inside `(hover: hover) and (pointer: fine)`.
- `reduced-motion sheets fade in 120ms or less, centred dialogs included`.
- `sheet scroll containment is on the surface only`: the section has `.sheet-surface` with `overscroll-behavior: contain` and no `.sheet-surface *` selector.
- `offsets derive from --nav-height`: `QuickLog.jsx`, `ToastContainer.jsx`, `Layout.jsx` and `Transactions.jsx` contain `var(--nav-height)` and none of `bottom-20`, `bottom-36`, `pb-40`.

**`tests/uiMarkup.test.js`** (SSR)
- PIN `Readout keeps its size steps` for 11, 12, 14 and 15 character values.
- PIN `the bottom bar keeps its first four links in order, with aria-current on the active one`.
- `the fifth slot is a More button with aria-haspopup and aria-expanded`.
- `More is marked active on /diet and not on /budget`.
- `an interactive ListRow carries press-surface and a static one does not`.
- `Segmented buttons carry press`.
- `AmountField renders a grouped text input with inputmode decimal and no number type`.
- `AmountField steps its size down for long amounts`.
- `SwipeRow renders its action behind a pan-y slide element`.

## 15. Manual phone checklist (owner, Android, installed app, before merge)

**Sheet (open quick log with the + button)**
1. Drag the header a third of the way down, stop, then lift: the sheet returns.
2. Drag slowly past halfway and lift: it leaves from where the finger was, with no jump back.
3. Flick down about 2cm: it leaves; a faster flick leaves faster.
4. Drag down, then flick up: it stays.
5. Drag up: it resists, lifts a little with no gap under it, and returns.
6. The dark backdrop lightens as the sheet goes down.
7. With one finger dragging, a second finger does nothing.
8. Close and Back in the header work on every tap, including a sloppy one; sliding a finger off Back does not move the sheet.
9. On the category step, scroll the list to its end and keep going: the rest of the sheet scrolls, and the sheet itself never moves. Pulling down anywhere, the dark backdrop included, does not refresh the page.
10. Back gesture: with the keyboard up, the first back hides the keyboard and the second closes the sheet. With the keyboard down, one back closes it. Either way the page stays, and the next back behaves as before with no dead press.
11. Debts, New debt: drag from the title row. Settings, Add wallet (centred): cannot be dragged, and its fields stay above the keyboard.

**Keyboard**
12. Quick log opens with the number keyboard up. The sheet rises with the keyboard and ends fully above it; the figure and Next are both visible.
13. Details step: tap Note; the field stays visible.
14. Close quick log with the keyboard up (X, or drag down): the sheet leaves cleanly and nothing is left showing behind the keyboard.
15. Rotate the phone with the keyboard open: the sheet still fits.

**Quick log figure**
16. Type 1250000: it reads ₦1,250,000 as you type and shrinks in steps, never wrapping.
17. Put the caret in the middle and type or delete: the caret stays where you were.
18. Backspace over a comma removes the digit before it.
19. Type 12.345: the third decimal is refused. A second dot is refused.
20. The + button sits the same distance above the bar with gesture navigation and with three-button navigation. A toast appears above it, not over it.

**More**
21. The bar shows Daily HQ, Budget, Ledger, Goals, More in that order.
22. More, then Diet: Diet opens in two taps.
23. On Diet, Debts, Projects, Repairs or Settings the More slot is marked active.
24. Open More, choose Debts, then press back: you return to the page you were on, not to an open sheet, and not two pages back.
25. A debt reminder notification still opens Debts.
26. On a tablet-width or narrow desktop window, More still navigates and back returns to the previous page.

**Press**
27. Rows, tabs, bar items and buttons respond the moment the finger lands. Nothing stays highlighted after you lift.

**Ledger swipe**
28. Drag a row left: it follows the finger. Release past halfway: Void stays open. Release before halfway: it closes.
29. A short quick flick left opens it. After any swipe the row does not also expand.
30. Scrolling the list with a finger on a row never slides the row.
31. Tap an open row: it closes. Tap Void: the row is voided and the Undo toast works, as before.
32. In select mode and on an expanded row, swiping does nothing.
33. Pull down the notification shade mid-swipe: the row returns.

**Reduced motion** (Settings, Accessibility, Remove animations)
34. Sheets, centred dialogs included, fade in and out with no sliding. A dragged sheet still follows the finger and fades when dismissed.

**Haptics**
35. Logging gives one short buzz, voiding a double buzz, a flick-dismiss or a row reveal a very light tick.

If the sheet feels too eager or too stubborn in items 1 to 4, the two numbers to change are `DISMISS_VELOCITY` and `MIN_DISMISS_TRAVEL_PX` in `src/lib/sheetGesture.js`.

## 16. Ordered tasks

Each task ends with its command. Run `npm run lint` after any task that touches `src/` and keep it at 0 errors.

1. **Baseline.** `npm test`, `npm run lint`, `npm run build`, `node scripts/check-style.mjs`. Expect 1351 tests in 83 files and 0 lint errors. No file changes.
2. **Pin current behaviour.** Create `tests/useDismissable.test.js` (all but the `preventScroll` and integration cases) and the PIN tests in `tests/sheet.test.js`, `tests/uiMarkup.test.js`, `tests/motionCss.test.js`. No source changes. Verify: `npx vitest run tests/useDismissable.test.js tests/sheet.test.js tests/uiMarkup.test.js tests/motionCss.test.js`.
3. **`src/lib/gesture.js`**, tests first. Verify: `npx vitest run tests/gesture.test.js`.
4. **`src/lib/sheetGesture.js` and `src/lib/motion.js`**, tests first. Verify: `npx vitest run tests/sheetGesture.test.js tests/motion.test.js`.
5. **Extend `src/lib/swipeGesture.js`**, tests first. Verify: `npx vitest run tests/swipeGesture.test.js`.
6. **`src/lib/amountInput.js`**, tests first. Verify: `npx vitest run tests/amountInput.test.js`.
7. **Haptics.** Rewrite `tests/haptics.test.js`, then `src/lib/haptics.js`, then the eleven call-site files in section 11. Verify: `npx vitest run tests/haptics.test.js && npm run lint && npm run build`.
8. **`src/index.css`.** Add the new `motionCss` assertions except `offsets derive from --nav-height`, then make the edits in section 4. Verify: `npx vitest run tests/motionCss.test.js tests/sheetGesture.test.js tests/contrast.test.js tests/style.test.js && npm run build`.
9. **`--nav-height` adoption, all four files together.** Add the `offsets derive from --nav-height` test, then change the class only at `QuickLog.jsx:311`, `ToastContainer.jsx:29-36` (class and comment), `Layout.jsx:34` and `Transactions.jsx:1336`. Verify: `npx vitest run tests/motionCss.test.js && npm run build`.
10. **Sheet.** Add the new `sheet.test.js` assertions and the `preventScroll` test, then rebuild `Sheet.jsx` (section 6) and edit `useDismissable.js:67`. Add `data-sheet-drag` to the rows in 6.3, except QuickLog, MoreSheet and Kit. Verify: `npx vitest run tests/sheet.test.js tests/useDismissable.test.js && npm run lint && npm run build`.
11. **Quick log.** Add the `AmountField` markup tests. Then edit `Readout.jsx`, create `AmountField.jsx`, and edit `QuickLog.jsx` (section 7). Verify: `npx vitest run tests/uiMarkup.test.js tests/motionCss.test.js && npm run lint`.
12. **Navigation.** Update `tests/nav.test.js`; add `tests/sheetNav.test.js`, the integration case in `tests/useDismissable.test.js` and the BottomNav markup tests. Then edit `nav.js`, create `sheetNav.js` and `MoreSheet.jsx`, edit `BottomNav.jsx`. Verify: `npx vitest run tests/nav.test.js tests/sheetNav.test.js tests/useDismissable.test.js tests/routes.test.js tests/uiMarkup.test.js`.
13. **Press adoption.** Add the ListRow and Segmented markup tests, then edit `ListRow.jsx`, `Segmented.jsx` and the two toast buttons. Verify: `npx vitest run tests/uiMarkup.test.js`.
14. **SwipeRow.** Add the SwipeRow markup test, create `SwipeRow.jsx`, then edit `Transactions.jsx` (section 10.2). Verify: `npx vitest run tests/uiMarkup.test.js tests/swipeGesture.test.js && npm run lint && npm run build`.
15. **Kit and shots.** Edit `Kit.jsx` and `shots.mjs`. Verify, where Playwright is installed globally:
    - `node --check scripts/shots.mjs`
    - `npm run shots -- / --open quicklog --out shots/p5`
    - `npm run shots -- --reduced-motion / --open more --out shots/p5` (the flag first, to prove the route is not swallowed)
    - `npm run shots -- /__kit --open kit --out shots/p5`

    Each must exit 0. If Playwright is absent, say so in the hand-off and do not claim the captures.
16. **Docs.** Edit `docs/design-system.md` (section 12.3). Verify: `node scripts/check-style.mjs docs/design-system.md`.
17. **Full gate.** `npm test && npm run lint && npm run build && node scripts/check-style.mjs`, then `grep -rl jare_fixture dist` (must find nothing). Hand the checklist in section 15 to the owner; the branch is not ready to merge until it passes on his phone.
