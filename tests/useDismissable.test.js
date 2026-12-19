import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * useDismissable, exercised without a DOM.
 *
 * Vitest runs in plain Node here, so React itself is replaced by two stubs:
 * `useRef` hands back the same slot on every "render", and `useEffect` only
 * records the effect. `mountHook()` below then plays React's part: it runs
 * the recorded effect when the dependencies changed and its cleanup before
 * the next run or on unmount. The effect runs against a fake `window` and
 * `document`, reached through local variables (a bare `window` in a test
 * file is a lint error).
 */
const h = vi.hoisted(() => ({ slots: [], cursor: 0, pending: null }))

vi.mock('react', () => ({
  useRef: (initial) => {
    const i = h.cursor++
    if (!h.slots[i]) h.slots[i] = { current: initial }
    return h.slots[i]
  },
  useEffect: (fn, deps) => {
    h.pending = { fn, deps }
  },
}))

import { useDismissable } from '../src/hooks/useDismissable.js'
import { leaveSheetThen } from '../src/lib/sheetNav.js'

/** One mounted instance of the hook. `render` returns true when the effect ran. */
function mountHook() {
  h.slots = []
  let lastDeps = null
  let cleanup
  return {
    render(isOpen, onClose, panelRef) {
      h.cursor = 0
      h.pending = null
      useDismissable(isOpen, onClose, panelRef)
      const { fn, deps } = h.pending
      const changed = !lastDeps || deps.length !== lastDeps.length || deps.some((d, i) => !Object.is(d, lastDeps[i]))
      lastDeps = deps
      if (changed) {
        cleanup?.()
        cleanup = fn() ?? undefined
      }
      return changed
    },
    unmount() {
      cleanup?.()
      cleanup = undefined
    },
  }
}

/** A window and document with just what the hook touches. */
function fakeEnv({ scrollY = 0, bodyStyle = {} } = {}) {
  const registry = () => {
    const map = new Map()
    return {
      add: vi.fn((type, fn) => {
        if (!map.has(type)) map.set(type, new Set())
        map.get(type).add(fn)
      }),
      remove: vi.fn((type, fn) => {
        map.get(type)?.delete(fn)
      }),
      emit: (type, event = {}) => [...(map.get(type) ?? [])].forEach((fn) => fn({ type, ...event })),
      count: (type) => map.get(type)?.size ?? 0,
    }
  }
  const winEvents = registry()
  const docEvents = registry()
  const opener = { focus: vi.fn() }
  const body = { style: { position: '', top: '', width: '', overflow: '', ...bodyStyle } }
  const doc = {
    activeElement: opener,
    body,
    contains: vi.fn(() => true),
    addEventListener: docEvents.add,
    removeEventListener: docEvents.remove,
  }
  const win = {
    scrollY,
    scrollTo: vi.fn(),
    history: { pushState: vi.fn(), back: vi.fn() },
    addEventListener: winEvents.add,
    removeEventListener: winEvents.remove,
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  return { win, doc, body, opener, winEvents, docEvents }
}

describe('useDismissable', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('pushes exactly one history entry, deferred by a task', () => {
    const { win } = fakeEnv()
    const hook = mountHook()
    hook.render(true, vi.fn())
    expect(win.history.pushState).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(win.history.pushState).toHaveBeenCalledTimes(1)
    expect(win.history.pushState.mock.calls[0][0]).toEqual({ sheet: true })
    // A re-render while open must not push again.
    hook.render(true, vi.fn())
    vi.runAllTimers()
    expect(win.history.pushState).toHaveBeenCalledTimes(1)
  })

  it('cancels the deferred push when torn down first, and does not go back', () => {
    const { win } = fakeEnv()
    const hook = mountHook()
    hook.render(true, vi.fn())
    hook.unmount()
    vi.runAllTimers()
    expect(win.history.pushState).not.toHaveBeenCalled()
    expect(win.history.back).not.toHaveBeenCalled()
  })

  it('closes on popstate and does not consume the entry twice', () => {
    const { win, winEvents } = fakeEnv()
    const onClose = vi.fn()
    const hook = mountHook()
    hook.render(true, onClose)
    vi.runAllTimers()
    winEvents.emit('popstate')
    expect(onClose).toHaveBeenCalledTimes(1)
    hook.render(false, onClose)
    expect(win.history.back).not.toHaveBeenCalled()
  })

  it('consumes its entry when closed by a button', () => {
    const { win, winEvents } = fakeEnv()
    const listenersAtBack = []
    win.history.back.mockImplementation(() => listenersAtBack.push(winEvents.count('popstate')))
    const onClose = vi.fn()
    const hook = mountHook()
    hook.render(true, onClose)
    vi.runAllTimers()
    expect(winEvents.count('popstate')).toBe(1)
    hook.render(false, onClose)
    expect(win.history.back).toHaveBeenCalledTimes(1)
    // The listener was already gone, so the pop this causes closes nothing.
    expect(listenersAtBack).toEqual([0])
    winEvents.emit('popstate')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on Escape and ignores other keys', () => {
    const { docEvents } = fakeEnv()
    const onClose = vi.fn()
    const hook = mountHook()
    hook.render(true, onClose)
    docEvents.emit('keydown', { key: 'Enter' })
    docEvents.emit('keydown', { key: 'a' })
    expect(onClose).not.toHaveBeenCalled()
    docEvents.emit('keydown', { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    hook.unmount()
    expect(docEvents.count('keydown')).toBe(0)
  })

  it('focuses the panel on open', () => {
    fakeEnv()
    const panel = { focus: vi.fn() }
    const hook = mountHook()
    hook.render(true, vi.fn(), { current: panel })
    expect(panel.focus).toHaveBeenCalledTimes(1)
  })

  it('focuses the panel without scrolling', () => {
    fakeEnv()
    const panel = { focus: vi.fn() }
    const hook = mountHook()
    hook.render(true, vi.fn(), { current: panel })
    // A sheet lifted over the keyboard must not be scrolled into view by its
    // own focus call.
    expect(panel.focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('returns focus to the opener when it is still in the document, and not when it is gone', () => {
    const present = fakeEnv()
    const first = mountHook()
    first.render(true, vi.fn())
    expect(present.opener.focus).not.toHaveBeenCalled()
    first.render(false, vi.fn())
    expect(present.doc.contains).toHaveBeenCalledWith(present.opener)
    expect(present.opener.focus).toHaveBeenCalledTimes(1)

    const gone = fakeEnv()
    gone.doc.contains.mockReturnValue(false)
    const second = mountHook()
    second.render(true, vi.fn())
    second.render(false, vi.fn())
    expect(gone.opener.focus).not.toHaveBeenCalled()
  })

  it('locks the page and restores the inline styles and scroll position', () => {
    const { win, body } = fakeEnv({ scrollY: 420, bodyStyle: { position: 'relative', overflow: 'auto' } })
    const hook = mountHook()
    hook.render(true, vi.fn())
    expect(body.style).toMatchObject({ position: 'fixed', top: '-420px', width: '100%', overflow: 'hidden' })
    expect(win.scrollTo).not.toHaveBeenCalled()
    hook.render(false, vi.fn())
    expect(body.style).toMatchObject({ position: 'relative', top: '', width: '', overflow: 'auto' })
    expect(win.scrollTo).toHaveBeenCalledWith(0, 420)
  })

  it('calls the latest onClose without re-running the effect', () => {
    const { win, winEvents, docEvents } = fakeEnv()
    const first = vi.fn()
    const second = vi.fn()
    const hook = mountHook()
    expect(hook.render(true, first)).toBe(true)
    vi.runAllTimers()
    expect(hook.render(true, second)).toBe(false)
    vi.runAllTimers()
    expect(win.history.pushState).toHaveBeenCalledTimes(1)
    expect(winEvents.add).toHaveBeenCalledTimes(1)
    docEvents.emit('keydown', { key: 'Escape' })
    winEvents.emit('popstate')
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('does nothing while closed', () => {
    const { win, doc, body, winEvents, docEvents } = fakeEnv({ scrollY: 30 })
    const panel = { focus: vi.fn() }
    const hook = mountHook()
    hook.render(false, vi.fn(), { current: panel })
    vi.runAllTimers()
    hook.unmount()
    expect(win.history.pushState).not.toHaveBeenCalled()
    expect(win.history.back).not.toHaveBeenCalled()
    expect(win.scrollTo).not.toHaveBeenCalled()
    expect(winEvents.add).not.toHaveBeenCalled()
    expect(docEvents.add).not.toHaveBeenCalled()
    expect(panel.focus).not.toHaveBeenCalled()
    expect(doc.contains).not.toHaveBeenCalled()
    expect(body.style).toEqual({ position: '', top: '', width: '', overflow: '' })
  })

  it('leaving through a More row goes back once and navigates after the pop', () => {
    // A window whose history really moves: pushState puts the sheet entry on
    // top, and back() pops it a task later, as a browser does, then tells the
    // popstate listeners.
    const env = fakeEnv()
    const { win, winEvents } = env
    const log = []
    win.history.state = { idx: 0 }
    win.history.pushState = vi.fn((state) => {
      win.history.state = state
    })
    win.history.back = vi.fn(() => {
      setTimeout(() => {
        win.history.state = { idx: 0 }
        log.push('pop')
        winEvents.emit('popstate')
      }, 0)
    })
    win.setTimeout = (fn, ms) => setTimeout(fn, ms)

    const onClose = vi.fn(() => log.push('close'))
    const go = vi.fn(() => log.push('go'))
    const hook = mountHook()
    hook.render(true, onClose)
    vi.runAllTimers()
    expect(win.history.state).toEqual({ sheet: true })

    // The owner taps a row in More.
    expect(leaveSheetThen({ close: onClose, go, win })).toBe('back')
    expect(go).not.toHaveBeenCalled()
    vi.runAllTimers()
    // The pop closed the sheet, and the caller re-renders it closed.
    hook.render(false, onClose)
    vi.runAllTimers()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(go).toHaveBeenCalledTimes(1)
    // The hook's own handler closes first, and the navigation comes after
    // the pop: a navigation before it would be undone by it.
    expect(log).toEqual(['pop', 'close', 'go'])
    // One back in total: the entry was consumed by the pop, so the cleanup
    // must not go back again (that would undo the navigation).
    expect(win.history.back).toHaveBeenCalledTimes(1)
    expect(winEvents.count('popstate')).toBe(0)
  })
})
