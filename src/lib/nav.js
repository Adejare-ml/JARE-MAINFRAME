/**
 * The navigation, in one place.
 *
 * Sidebar and BottomNav each carried their own copy of this array, so they
 * could disagree — and did: `/transactions`, the module the whole email-parsing
 * pipeline exists to feed, appeared in neither, while four static placeholder
 * pages held prime space on a phone.
 *
 * The bottom bar holds five thumb targets and no more: four pages, and a
 * fifth slot, More, that opens a sheet listing the rest (`moreItems()`).
 * `desktopOnly` therefore means "no slot of its own on the bottom bar;
 * reached through More on a phone", and every such item is still on the
 * sidebar like everything else. `secondary` marks the modules that also
 * appear in the "Modules" row at the top of Settings. A route still hidden
 * (`hidden`) resolves for a bookmark but appears nowhere until its page does
 * something.
 *
 * `icon` is a glyph name for src/components/ui/Icon.jsx.
 */
export const NAV_ITEMS = [
  { path: '/', label: 'Daily HQ', icon: 'home' },
  { path: '/budget', label: 'Budget', icon: 'budget' },
  { path: '/transactions', label: 'Ledger', icon: 'ledger' },
  { path: '/goals', label: 'Goals', icon: 'goal' },
  // Debts gave its slot to More: the bar is capped at five and the first
  // four stay where they are. It is brought forward when it matters anyway
  // (Daily HQ attention rows and the payment reminders link straight to it).
  { path: '/debts', label: 'Debts', icon: 'debt', desktopOnly: true },
  // Settings is the last row in More, and keeps its gear in the mobile
  // header (see Layout.jsx).
  { path: '/settings', label: 'Settings', icon: 'settings', desktopOnly: true },

  { path: '/projects', label: 'Projects', icon: 'project', desktopOnly: true, secondary: true },
  { path: '/repairs', label: 'Repairs', icon: 'repair', desktopOnly: true, secondary: true },
  // Meals was secondary like Projects; hidden now that Diet replaced it, so
  // it has no row in More either.
  { path: '/meals', label: 'Meals', icon: 'diet', desktopOnly: true, secondary: true, hidden: true },
  // Diet replaced Meals (docs/diet-module.md, Phase 1): /meals redirects to
  // /diet and is hidden here, so old bookmarks still land. Diet is the first
  // row in More, two taps from anywhere; its card on Daily HQ is the one-tap
  // way in.
  { path: '/diet', label: 'Diet', icon: 'diet', desktopOnly: true, secondary: true },
  // Learn: a topic in, an explanation and a few short video series out
  // (README, "Learning"). Second in More, after Diet.
  { path: '/learn', label: 'Learn', icon: 'book', desktopOnly: true, secondary: true },
  { path: '/ask', label: 'Ask', icon: 'ask', hidden: true },
]

/** Items for the desktop sidebar. */
export const sidebarItems = () => NAV_ITEMS.filter((i) => !i.hidden)

/** The pages with a slot of their own on the mobile bottom bar: four. */
export const bottomNavItems = () => NAV_ITEMS.filter((i) => !i.hidden && !i.desktopOnly)

/** Modules listed in the "Modules" row at the top of Settings. */
export const secondaryItems = () => NAV_ITEMS.filter((i) => !i.hidden && i.secondary)

/** The bottom bar's fifth slot. Not a route: it opens the More sheet. */
export const MORE_ITEM = Object.freeze({ key: 'more', label: 'More', icon: 'more' })

// The order of the rows in More, most used first.
const MORE_ORDER = ['/diet', '/learn', '/debts', '/projects', '/repairs', '/settings']

/**
 * The rows of the More sheet: every visible page without a slot of its own
 * on the bottom bar, in MORE_ORDER. A page added later without a place in
 * that list goes last, in NAV_ITEMS order, so it is never unreachable.
 */
export const moreItems = () => {
  const rank = (item) => {
    const i = MORE_ORDER.indexOf(item.path)
    return i === -1 ? MORE_ORDER.length : i
  }
  // Array.prototype.sort is stable, so equal ranks keep their array order.
  return NAV_ITEMS.filter((i) => !i.hidden && i.desktopOnly).sort((a, b) => rank(a) - rank(b))
}

/** Is this path one of the More rows? Routes are flat, so an exact match. */
export const isInMore = (pathname) => moreItems().some((i) => i.path === pathname)
