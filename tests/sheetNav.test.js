import { describe, it, expect, vi } from 'vitest'
import { leaveSheetThen } from '../src/lib/sheetNav.js'

/** A window with a history entry, popstate listeners and a task queue. */
function fakeWindow(state) {
  const listeners = new Set()
  const tasks = []
  const win = {
    history: { state, back: vi.fn() },
    addEventListener: vi.fn((type, fn) => {
      if (type === 'popstate') listeners.add(fn)
    }),
    removeEventListener: vi.fn((type, fn) => {
      if (type === 'popstate') listeners.delete(fn)
    }),
    setTimeout: vi.fn((fn, ms) => {
      tasks.push({ fn, ms })
      return tasks.length
    }),
  }
  return {
    win,
    listeners,
    pop: () => [...listeners].forEach((fn) => fn({ type: 'popstate' })),
    runTasks: () => tasks.splice(0).forEach((t) => t.fn()),
    tasks,
  }
}

describe('leaveSheetThen', () => {
  it('goes back first and navigates after the pop when the sheet entry is on top', () => {
    const { win, listeners, pop, runTasks, tasks } = fakeWindow({ sheet: true })
    const close = vi.fn()
    const go = vi.fn()

    expect(leaveSheetThen({ close, go, win })).toBe('back')
    expect(win.history.back).toHaveBeenCalledTimes(1)
    // The listener was in place before the pop was asked for.
    expect(win.addEventListener.mock.invocationCallOrder[0]).toBeLessThan(win.history.back.mock.invocationCallOrder[0])
    expect(listeners.size).toBe(1)
    expect(go).not.toHaveBeenCalled()

    pop()
    // Not inside the pop itself: the router handles the pop first.
    expect(go).not.toHaveBeenCalled()
    expect(tasks).toHaveLength(1)
    expect(tasks[0].ms).toBe(0)
    // One-shot: the listener is gone, so a later back press navigates nowhere.
    expect(listeners.size).toBe(0)
    expect(win.removeEventListener).toHaveBeenCalledTimes(1)

    runTasks()
    expect(go).toHaveBeenCalledTimes(1)
    // The sheet's own popstate handler closes it; this does not.
    expect(close).not.toHaveBeenCalled()

    pop()
    runTasks()
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('closes and navigates directly when there is no sheet entry', () => {
    for (const state of [null, undefined, { idx: 3 }, { sheet: false }]) {
      const { win, listeners } = fakeWindow(state)
      const order = []
      const close = vi.fn(() => order.push('close'))
      const go = vi.fn(() => order.push('go'))

      expect(leaveSheetThen({ close, go, win })).toBe('direct')
      expect(order).toEqual(['close', 'go'])
      expect(win.history.back).not.toHaveBeenCalled()
      expect(win.addEventListener).not.toHaveBeenCalled()
      expect(listeners.size).toBe(0)
    }
  })
})
