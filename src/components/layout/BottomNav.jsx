import { useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { MORE_ITEM, bottomNavItems, isInMore } from '../../lib/nav'
import Icon from '../ui/Icon'
import MoreSheet from './MoreSheet'

const navItems = bottomNavItems()

/** One thumb target: the four links and the More button share it. */
const itemClass = (active) =>
  `press relative flex-1 flex flex-col items-center justify-center gap-0.5 min-h-14 ${
    // A rule as well as the colour: state is never colour alone.
    active
      ? "text-accent before:absolute before:top-0 before:inset-x-3 before:h-0.5 before:bg-accent before:content-['']"
      : 'text-muted hover:text-foreground'
  }`

/**
 * The phone's bottom bar: four pages and a fifth slot, More, that opens a
 * sheet with the rest. More reads as active on any page that lives in the
 * sheet. Items are `min-h-14`; `--nav-bar-height` in index.css is that height.
 */
export default function BottomNav() {
  const [moreOpen, setMoreOpen] = useState(false)
  const inMore = isInMore(useLocation().pathname)

  return (
    <>
      <nav aria-label="Main" className="lg:hidden fixed bottom-0 left-0 right-0 bg-card border-t border-border z-40 safe-area-bottom">
        <div className="flex items-stretch justify-around">
          {navItems.map((item) => (
            <NavLink key={item.path} to={item.path} end={item.path === '/'} className={({ isActive }) => itemClass(isActive)}>
              <Icon name={item.icon} size={22} />
              <span className="text-xs font-medium leading-4">{item.label}</span>
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-label={inMore ? 'More, current section' : 'More'}
            className={itemClass(inMore)}
          >
            <Icon name={MORE_ITEM.icon} size={22} />
            <span className="text-xs font-medium leading-4">{MORE_ITEM.label}</span>
          </button>
        </div>
      </nav>

      {/* Outside the nav: its `fixed z-40` stacking context would trap the
          scrim below the quick log button. */}
      <MoreSheet isOpen={moreOpen} onClose={() => setMoreOpen(false)} />
    </>
  )
}
