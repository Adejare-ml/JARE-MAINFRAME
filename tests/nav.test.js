import { describe, it, expect } from 'vitest'
import { NAV_ITEMS, MORE_ITEM, sidebarItems, bottomNavItems, secondaryItems, moreItems, isInMore } from '../src/lib/nav.js'
import { isIconName } from '../src/lib/constants.js'

describe('navigation', () => {
  // The whole point of the email parsing pipeline is the ledger, and it was
  // reachable only through "See all" links buried on two other pages.
  it('includes the transactions page', () => {
    expect(sidebarItems().map((i) => i.path)).toContain('/transactions')
    expect(bottomNavItems().map((i) => i.path)).toContain('/transactions')
  })

  // The hidden route resolves for a bookmark but earns no slot anywhere yet.
  it('keeps the still-hidden route off both surfaces', () => {
    expect(sidebarItems().map((i) => i.path)).not.toContain('/ask')
    expect(bottomNavItems().map((i) => i.path)).not.toContain('/ask')
  })

  // Projects and Repairs are real now, but the bottom bar is full: on a
  // phone they are reached through More (and still through the Modules row
  // in Settings), with a sidebar slot on desktop.
  it('puts the secondary modules on the sidebar and in the Modules list, never the bottom bar', () => {
    for (const path of ['/projects', '/repairs', '/learn']) {
      expect(sidebarItems().map((i) => i.path)).toContain(path)
      expect(secondaryItems().map((i) => i.path)).toContain(path)
      expect(bottomNavItems().map((i) => i.path)).not.toContain(path)
    }
  })

  it('never lists a hidden route as a secondary module', () => {
    expect(secondaryItems().every((i) => !i.hidden)).toBe(true)
  })

  it('keeps hidden items in the source list so their routes stay documented', () => {
    expect(NAV_ITEMS.map((i) => i.path)).toContain('/ask')
  })

  // Layout keeps a settings gear in the mobile header; on the bar Settings
  // is a row in More, never a slot of its own.
  it("keeps Settings out of the bar's own slots and inside More", () => {
    expect(sidebarItems().map((i) => i.path)).toContain('/settings')
    expect(bottomNavItems().map((i) => i.path)).not.toContain('/settings')
    expect(moreItems().map((i) => i.path)).toContain('/settings')
  })

  // Five thumb targets and no more: four pages, and the fifth opens More.
  it('holds four slots and leaves the fifth for More', () => {
    expect(bottomNavItems().map((i) => i.path)).toEqual(['/', '/budget', '/transactions', '/goals'])
  })

  it('More lists Diet first, then Learn, Debts, Projects, Repairs, Settings', () => {
    expect(moreItems().map((i) => i.path)).toEqual(['/diet', '/learn', '/debts', '/projects', '/repairs', '/settings'])
    expect(moreItems().map((i) => i.label)).toEqual(['Diet', 'Learn', 'Debts', 'Projects', 'Repairs', 'Settings'])
  })

  it('More never lists a hidden route', () => {
    expect(moreItems().every((i) => !i.hidden)).toBe(true)
    for (const path of ['/meals', '/ask']) expect(moreItems().map((i) => i.path)).not.toContain(path)
  })

  // Nothing may fall between the bar and the sheet.
  it('every non-hidden route is reachable on a phone', () => {
    const onPhone = [...bottomNavItems(), ...moreItems()].map((i) => i.path)
    expect(new Set(onPhone).size).toBe(onPhone.length)
    expect(new Set(onPhone)).toEqual(new Set(sidebarItems().map((i) => i.path)))
  })

  it('isInMore is true for the six More routes and false for the four bar routes', () => {
    for (const path of ['/diet', '/learn', '/debts', '/projects', '/repairs', '/settings']) expect(isInMore(path), path).toBe(true)
    for (const path of ['/', '/budget', '/transactions', '/goals']) expect(isInMore(path), path).toBe(false)
    // Hidden routes resolve, but belong to no slot.
    expect(isInMore('/ask')).toBe(false)
    expect(isInMore('/meals')).toBe(false)
  })

  it('MORE_ITEM uses a real glyph', () => {
    expect(MORE_ITEM.label).toBe('More')
    expect(isIconName(MORE_ITEM.icon)).toBe(true)
    expect(Object.isFrozen(MORE_ITEM)).toBe(true)
  })

  it('has no duplicate paths and every item is renderable', () => {
    const paths = NAV_ITEMS.map((i) => i.path)
    expect(new Set(paths).size).toBe(paths.length)
    for (const item of NAV_ITEMS) {
      expect(item.label).toBeTruthy()
      expect(isIconName(item.icon)).toBe(true)
      expect(item.path.startsWith('/')).toBe(true)
    }
  })
})
