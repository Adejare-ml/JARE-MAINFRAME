# Jare Mainframe design system

The binding decisions behind this live in the redesign spec (tokens, type, motion, emoji policy, the naira rule). This page is the working reference for anyone building a page. "Mainframe" means a system of record that reports its own state, treats numbers as the hero and shows where data came from. It is not a costume: no scanlines, glow, typewriter text or jargon.

## Rules

- **Compose, don't restyle.** Pages use `PageHeader`, `Panel`, `ListRow` and the other primitives in `src/components/ui/`. No local card, button or input styling.
- **Tokens only.** No hex, no `-[#…]`, no `white/NN` or `black/NN`, no white or black literal classes. `node scripts/check-style.mjs <files>` enforces this and the emoji rule.
- **No emoji** anywhere, and no pictograph stand-ins (check marks, crosses, stars, warning signs). Use `<Icon>` or words. Toasts are plain sentences; the container adds a status dot.
- **Colour means state.** Green: OK, positive money, primary action. Amber: attention. Red: fault, negative, destructive. Neutral information is never coloured, and every status colour comes with a word or a glyph. Expense amounts are `foreground`; only income and positive deltas are `accent`.
- **Text is 12px or larger.** Uppercase only in the `label` step. Mono (IBM Plex Mono) only for labels and data, never for body text or money.
- **48px targets.** `Button size="sm"` and `IconButton` keep a 48px hit area. Every glyph-only control has a label.
- **Hover only where the pointer can hover.** A hover style must never stick after a tap. Tailwind 4 already wraps `hover:` in `@media (hover: hover)`; a hand-written hover rule goes inside `@media (hover: hover) and (pointer: fine)`, as `.press-surface` does.
- **One `display` figure per page**, through `Readout size="display"`.
- **Off limits to page agents:** `src/index.css`, `src/components/ui/*`, `src/components/layout/*`, `src/lib/nav.js`, `src/lib/constants.js`, `src/lib/categories.js`. If a primitive lacks something, write it in the scratchpad's `primitive-requests.md` and compose locally.

## Tokens (`src/index.css`)

Colours are utilities: `bg-*`, `text-*`, `border-*` with these names. Solid hex in all three themes (dark default, `data-theme="light"`, `data-oled="true"`), each text pair at 4.5:1 or better and both borders at 3:1 on every surface (`tests/contrast.test.js`).

| Token | Use |
|---|---|
| `background` | page |
| `card` | panel surface |
| `surface-2` | inputs, pressed or selected rows, chips, icon tiles, skeletons |
| `foreground` | primary text and figures |
| `muted` | secondary text, labels |
| `muted-dim` | tertiary text, provenance |
| `hint` | placeholders only |
| `border` | every panel outline, divider, control outline |
| `border-strong` | focused or active control outline |
| `accent` | OK, positive money, primary fill, focus ring |
| `on-accent` | text on an accent, warn or danger fill (`bg-accent text-on-accent`) |
| `warn` | attention |
| `danger` | fault, negative, destructive |

Elevation is by surface (background, card, surface-2), never shadow. No gradients, no blur.

Radius: `rounded-panel` and `rounded-control` 6px, `rounded-chip` 4px, `rounded-sheet` 10px (sheet tops). Tailwind's own `rounded-xl/2xl/3xl` now mean 6px and `rounded-lg/md` 4px. `rounded-full` only for status dots, progress tracks, avatars and the QuickLog button.

Spacing: page gutter 16px, 12px between panels (`space-y-3`), panel padding 12px (16px at `lg`), rows 48px (56px with a subtitle) with 12px side padding.

`--nav-height` is the bottom bar's height plus the safe-area inset (`--nav-bar-height`, 56px, plus `env(safe-area-inset-bottom)`). Anything that floats above the bar on a phone is placed from it and never from a fixed class: the quick log button and the ledger's bulk bar at `bottom-[calc(var(--nav-height)+1.5rem)]`, toasts at `+5.5rem`, the page's bottom padding at `+6.5rem`. `tests/motionCss.test.js` fails on a `bottom-20`, `bottom-36` or `pb-40` in those files.

Easing: `--ease-out` is the drawer curve, `cubic-bezier(0.32, 0.72, 0, 1)`, for sheets, indicators, progress and anything settling after a finger. `--ease-enter`, `cubic-bezier(0.23, 1, 0.32, 1)`, is the strong ease-out for enters and press release. `--ease-standard` is for state changes. Durations: `--dur-press` 120ms, `--dur-state` 180ms, `--dur-sheet` 260ms, `--dur-sheet-exit` 200ms.

## Type scale

| Class | Size/line | Weight | Use |
|---|---|---|---|
| `text-display` | 32/36 | 600 | the page's one hero figure |
| `text-figure` | 22/28 | 600 | panel readouts |
| `text-title` | 18/24 | 600 | page and sheet titles |
| `text-heading` | 15/20 | 600 | emphasised row text, buttons |
| `text-body` | 15/22 | 400 | default text, row titles |
| `text-body-sm` | 13/18 | 400 | subtitles, helper and error text, toasts |
| `type-label` | 12/16 | 500 mono, uppercase, 0.06em | panel labels, field labels, badges (or `<Label>`) |
| `type-data` | 13/18 | 400 mono | timestamps, provenance, counts, IDs |

Money is always Inter weight 500+, through `Money` or `Readout` (they force `font-sans`, so a `₦` inside a mono line still renders in Inter). Numerals are tabular everywhere.

## Primitives (`src/components/ui/`)

| Component | Props | Notes |
|---|---|---|
| `Icon` | `name, size=20, className, title` | 77 inline-SVG glyphs (see `/__kit`). Names are 8 characters max. Decorative unless `title`. |
| `Panel` | `label, meta, action, flush, tone, className` | Bordered surface with the header strip (mono label, data meta, action, rule below). `flush` drops body padding for row lists. `tone="warn"/"danger"` adds a 2px left rule. |
| `PageHeader` | `title, meta, actions` | Title step, data-step meta above it, actions on the right. |
| `Readout` | `value, kind='naira'\|'number'\|'percent', label, unit, size='display'\|'figure', tone, sub, whole` | Applies the naira overflow rule (below); exact value in `title`/`aria-label`. `whole` drops kobo at figure size, for estimates. |
| `Money` | `amount, kobo=true, sign=false, tone, className` | Inline amount, `.money` for zen mode, U+2212 for negatives, `sign` adds `+`. |
| `Stat` | `label, value, tone` | Label over value, for grids. Pass `<Money>` as the value. |
| `ListRow` / `ListRows` | `leading, title, subtitle, meta, trailing, onClick, to, isNew, wrap, label` | Title truncates, trailing never shrinks. `to` renders a Link, `onClick` a button. `isNew` plays the row-insertion motion. `wrap` lets the subtitle take two lines. Wrap rows in `<ListRows>` inside a `flush` Panel. An interactive row carries `press-surface` (below). |
| `Label` | `children, as` | The `label` step. |
| `Button` | `variant='primary'\|'secondary'\|'ghost'\|'danger', size='md'\|'sm', icon, loading, full, to` | `buttonClasses()` is exported for a `<label>` that must look like a button (file inputs). `Spinner` is exported too. |
| `IconButton` | `name, label (required), variant='ghost'\|'secondary'\|'primary', to` | 48px square. |
| `Field`, `Input`, `Select`, `Textarea` | `label, hint, error` (+ native props) | `controlClasses(invalid)` is exported for a bare control. Inputs render at 16px. |
| `Segmented` | `options, value, onChange, label, tabs, idPrefix, full` | Replaces pill-chip rows. With `tabs`, ids are `${idPrefix}-tab-${value}` / `${idPrefix}-panel-${value}`. |
| `StatusDot` | `status, pulseOnce` | `ok, attention, failing, stale, never, offline, loading` (health.js STATUS) plus `accent, warn, danger, muted`. Always beside words. |
| `StatusRail` / `StatusJobList` | none | Read `useSystemStatus()`; mounted by Layout only. |
| `Provenance` | `source, at` | "GTBank alert · 09:41" from `transactions.source` and `transaction_time`. Renders nothing when there is nothing true to say. |
| `ProgressBar` | `value, max=100, tone, label` | 4px track. |
| `CategoryMark` | `category, size='md'\|'sm'` | 16px glyph in a 28px surface-2 tile, beside the plain category name. |
| `Sheet` | `isOpen, onClose, title, maxWidth='max-w-lg', desktopCenter, alwaysCenter` | Props unchanged. A bottom sheet follows the finger: it drags from its handle strip and from any row the caller marks `data-sheet-drag` (a title row), never from scrolling content, and a button, link or field inside a zone keeps its own tap. `desktopCenter` is a centred card from 640px and stops dragging there; `alwaysCenter` never drags. Keyboard-safe: it sizes to the visual viewport and lifts above the keyboard by transform. `onClose` must close it. It draws no heading: put the title in your own header row. |
| `SwipeRow` | `children, action, actionWidth=80, revealed, onRevealChange, disabled, className` | A row that slides left under a touch to uncover one action. Controlled: keep one `revealedId` and apply `onRevealChange`, so opening a row closes the last. Give the child a solid surface (`bg-card`) and make the action `w-full`. Touch and pen only; a mouse never swipes. A closed row has no transform; an open one sits at `translate3d(-80px, 0, 0)`. |
| `AmountField` | `id, value, onChange, onEnter, inputRef, placeholder='0'` | The amount being typed, as a large figure grouped live (`1,250,000.5`) on the decimal keyboard, stepping down by the naira overflow rule. `value` is the canonical ungrouped string, so `parseFloat(value)` works; `inputRef` is a ref object. The edit arithmetic is `src/lib/amountInput.js`. |
| `TimeSeries` | `label (required), history, forecast, events, low, axisLabels, variant='full'\|'compact', onScrub, width` | A balance over time: recorded history, a dashed forecast with its usual range, a rail of dated payments, a ring on the low point. 1:1 pixels, text in HTML, a text summary is built in. With `onScrub` it is a slider (hover, drag, arrow keys). Geometry and scrub logic in `src/lib/timeseries.js`. |

Restyled with unchanged APIs: `Badge` (now takes `tone`), `EmptyState` (ignores `icon`), `ErrorState`, `ToastContainer`, `Skeleton`, `PageSkeleton`, `ProgressRing` (pass `color="var(--color-warn)"` etc.), `WalletCard`, `CategoryBreakdown`, `CategoryPickerList`, `CategoryPickerSheet`, `MonthRecap`, `NetWorthSparkline`, `QuickLog`, `SchemaBanner`, `ZenModeToggle`.

### Press feedback

Two classes in `src/index.css`, and nothing else, say "this responds to a finger":

- `.press`: scales to 0.98 while held. For controls that stand alone: buttons, tiles, tabs, bar items. Built into `Button`, `IconButton`, `Segmented` and the bottom bar.
- `.press-surface`: a `surface-2` fill that comes up the instant a finger lands and eases away on release, with no scale, which would shift an amount. For full-width rows. `ListRow` uses it, as do the ledger rows and quick log's wallet rows. On hover it shows only for a fine pointer.

Both are unlayered, so they beat Tailwind utilities on the same element: `.press` replaces any `transition-*` class, and `.press-surface` forces `position: relative` and draws on `::before`. Never put `.press-surface` on a `fixed` or `absolute` element, or on one that already uses `::before`.

## Icons and stored emoji

`CATEGORY_ICONS`, `GOAL_ICONS`, `CUSTOM_CATEGORY_ICONS` and `nav.js` icons are glyph names. `getCategoryIcon(category)` returns a glyph name. `goals.icon` and `categories.icon` may still hold emoji from before: always render them through `resolveIcon(value, 'goal' | 'tag')` (`src/lib/constants.js`), never raw.

## Naira overflow rule

Figures never wrap, truncate or scroll. `Readout` at `display`: whole naira; 32px up to 11 characters, 26px for 12 to 14, 22px for 15 or more; ₦1,000,000,000 and over compact ("₦1.23B"). At `figure`: 22px up to 10 characters, 18px beyond; kobo only under ₦100,000. Two readouts side by side at 360px only at `figure` size; stack them if either passes 10 characters. Rows always show kobo and put the amount in `trailing`. Helpers: `formatNairaSigned`, `formatNairaWhole`, `formatNairaCompact` in `src/lib/formatters.js`.

## Motion

CSS only. The rules, most of them enforced by `tests/motionCss.test.js`:

- **Transform and opacity only.** Layout never animates. The one exception in `src/index.css` is the progress ring's `stroke-dashoffset`. A few older components still fade a colour with `transition-colors`; do not add more.
- **Two curves, never ease-in.** `--ease-enter` for enters and press release; `--ease-out` for sheets and anything settling after a finger.
- **Under 300ms, and the exit is faster than the enter.** A sheet enters in 260ms and leaves in 200ms.
- **Never from `scale(0)`.** Things arrive by opacity and a few pixels of movement.
- **No new animation on a keyboard-initiated action.** A key press gets its result; do not add motion for it. (Escape still closes a sheet with the sheet's ordinary exit.)
- **Transitions, not keyframes, for anything a finger can interrupt**, and always from the current on-screen value: a sheet caught mid-flight is picked up where it is, and a close during a drag leaves from the dragged position.
- **Feedback on pointer-down**, not on release: `.press` and `.press-surface`.
- **Reduced motion is a 100 to 120ms opacity fade with no movement**, centred dialogs included. A dragged sheet still follows the finger, then fades where it was left.
- **Gesture thresholds live in code, as tested pure functions:** `src/lib/sheetGesture.js` (when a drag dismisses) and `src/lib/swipeGesture.js` (when a row opens), on the shared arithmetic in `src/lib/gesture.js`. Change a number there, not in a component.

What moves: presses, sheets, toasts, rows inserted after mount (`ListRow isNew`, or `.row-enter`), a swiped row, the one-time sync pulse, progress changes, the segmented indicator, and the kept shake / milestone / check-pop. Nothing animates on page load: `.animate-fade-in` and `.animate-slide-up` are no-ops now, so delete them from your page. No count-ups, staggers, shimmer, hover scale or looping pulses (`animate-pulse` included).

## Haptics

`import { haptics } from '../lib/haptics'` and call one of three, each a short `navigator.vibrate` pattern that does nothing where the device has none:

| Call | Pattern | When |
|---|---|---|
| `haptics.tick()` | 8ms | a gesture landed: a sheet flicked away, a swipe row revealed |
| `haptics.confirm()` | 15ms | something was saved or logged |
| `haptics.warn()` | 20, 40, 20ms | something destructive happened: a void |

There is no free pattern argument. A haptic decorates an action that already has a visible result; it is never the only signal.

## Navigation

`src/lib/nav.js` is the one list. On a phone the bottom bar has five slots and no more: Daily HQ, Budget, Ledger, Goals, and More. More opens a sheet with every page that has no slot of its own, in this order: Diet, Learn, Debts, Projects, Repairs, Settings. `moreItems()` is the source for that sheet and `bottomNavItems()` for the four links; `desktopOnly` on an item means "reached through More on a phone". The sidebar lists everything. A new page gets a row in More by being added to `NAV_ITEMS` with `desktopOnly: true`; it does not get a sixth slot.

Leave an open sheet for another page through `leaveSheetThen` (`src/lib/sheetNav.js`), not by closing and navigating: the sheet owns a history entry, and consuming it after the router has moved undoes the navigation.

## Charts

One chart primitive, `TimeSeries`; `NetWorthSparkline` is its compact form. The rules it follows, for any chart added later:

- Recorded values are a solid `foreground` line. Forecasts are dashed `muted`: recorded money is ink, expected money is pencil.
- A range is a `surface-2` fill with 1px `border` edges.
- Rules and rails are `border`, never `surface-2` (that is 1.1:1 on a card). The zero rule is solid `border-strong`.
- `accent` is only for money in. `warn` and `danger` appear only on the low marker, and always with words beside it that say the same thing.
- Draw 1:1 into the measured width. No `preserveAspectRatio`, so circles stay round and 1px stays 1px; 1px lines sit on half pixels.
- Every label is HTML laid over the drawing, at 12px or more, so the type steps and zen mode apply. Margin figures carry `.money`.
- Scrubbing writes the crosshair straight to the DOM in the pointer event. Nothing in a chart animates: no reveal, no transition.

## Status rail

`useSystemStatus()` (`src/lib/useSystemStatus.js`) reads `sync_runs` once for the app (refetch on mount and on tab focus, at most every five minutes) and exposes `{ rows, rail, pulseKey, available, loading, failed, online, refresh }`. Read `rows` instead of querying `sync_runs` yourself. Words come from `src/lib/systemStatus.js`. The rail links to `/settings#system`: Settings should give the System section `id="system"` and scroll to it (a G5 item).

## Tools

- `/__kit` (DEV only, no sign-in): every primitive in every state, with theme buttons.
- `?fixture` on any dev URL: a DEV-only fixture session (`src/dev/fixture.js`) with plausible data, no backend needed. Rail scenarios: `?fixture=ok|attention|failing|stale|never|offline|nomigration`; `?fixture=off` leaves. `main.jsx` imports it behind `import.meta.env.DEV`, so `npm run build` drops it (check: `grep -rl jare_fixture dist` finds nothing).
- `npm run shots -- <route...> [--themes dark,light,oled] [--scenario stale] [--time 20:30] [--out dir] [--prefix name] [--reduced-motion] [--open quicklog|more|kit]`: 360 x 740 screenshots (viewport and full page) at a fixed Lagos clock (default 10:30), using the global Playwright install. It reports horizontal overflow and text under 12px.
  - `--reduced-motion` takes no value: the pages run with reduced motion and file names gain `-reduced`.
  - `--open` opens one sheet after the normal captures and writes `<route>-<theme>-sheet-<which>.png` once it has settled: `quicklog` and `more` on any page inside the app, `kit` on `/__kit`. It also reports a dialog that ends below the viewport and, with `--reduced-motion`, a sheet panel that still has a transform.
- `node scripts/check-style.mjs <files...>`: emoji and raw-colour check; exits 1 with file:line.
