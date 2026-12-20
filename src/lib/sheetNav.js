/**
 * Navigating from inside an open sheet.
 *
 * An open Sheet owns one history entry (src/hooks/useDismissable.js pushes
 * `{ sheet: true }` a task after opening, and consumes it with
 * `history.back()` when the sheet closes by any way other than back). A row
 * that simply closed the sheet and navigated would have that `back()` land
 * after the router had pushed the new page, undoing the navigation.
 */

/**
 * Leave an open sheet, then run `go`.
 *
 * With the sheet's entry on top of the history stack, go back first: the
 * hook's own `popstate` handler (registered when the sheet opened, so it
 * runs before the one added here) closes the sheet and marks its entry
 * consumed, and `go` runs a task after the pop, once the router has seen it.
 * `close` is not called on this path.
 *
 * Without the entry (the sub-frame window before the hook's deferred push),
 * close and go directly: the hook's cleanup then cancels the push and has
 * nothing to go back over.
 *
 * @param {object} args
 * @param {() => void} args.close - closes the sheet
 * @param {() => void} args.go - the navigation
 * @param {Window} [args.win]
 * @returns {'back'|'direct'} which path was taken
 */
export function leaveSheetThen({ close, go, win = globalThis.window }) {
  if (win.history.state?.sheet === true) {
    const onPop = () => {
      win.removeEventListener('popstate', onPop)
      win.setTimeout(go, 0)
    }
    win.addEventListener('popstate', onPop)
    win.history.back()
    return 'back'
  }
  close()
  go()
  return 'direct'
}
