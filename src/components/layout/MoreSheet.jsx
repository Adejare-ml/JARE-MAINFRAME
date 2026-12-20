import { useLocation, useNavigate } from 'react-router-dom'
import { moreItems } from '../../lib/nav'
import { leaveSheetThen } from '../../lib/sheetNav'
import Sheet from '../ui/Sheet'
import Icon from '../ui/Icon'
import IconButton from '../ui/IconButton'
import ListRow, { ListRows } from '../ui/ListRow'

/**
 * The sheet behind the bottom bar's fifth slot: every page that has no slot
 * of its own (`moreItems()` in src/lib/nav.js), one row each, two taps from
 * anywhere on a phone.
 *
 * A row leaves through `leaveSheetThen`, not by closing and navigating: the
 * sheet owns a history entry, and consuming it after the router has moved on
 * would undo the navigation. The row for the page already showing only
 * closes the sheet.
 *
 * Rendered by BottomNav outside its `<nav>`, whose stacking context would
 * otherwise hold the scrim under the quick log button.
 *
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose - must close the sheet
 */
export default function MoreSheet({ isOpen, onClose }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()

  const go = (path) => {
    if (pathname === path) {
      onClose()
      return
    }
    leaveSheetThen({ close: onClose, go: () => navigate(path) })
  }

  return (
    <Sheet isOpen={isOpen} onClose={onClose} title="More">
      <div data-sheet-drag className="flex items-center gap-1 min-h-12 pl-4 pr-1 border-b border-border shrink-0">
        <h2 className="flex-1 min-w-0 text-title text-foreground truncate">More</h2>
        <IconButton name="close" label="Close" onClick={onClose} />
      </div>
      <nav aria-label="More" className="overflow-y-auto">
        <ListRows>
          {moreItems().map((item) => {
            const current = pathname === item.path
            return (
              <ListRow
                key={item.path}
                onClick={() => go(item.path)}
                leading={<Icon name={item.icon} size={20} className="text-muted" />}
                title={item.label}
                trailing={
                  current ? (
                    <span className="type-data text-muted">Current</span>
                  ) : (
                    <Icon name="chevR" size={20} className="text-muted" />
                  )
                }
                label={current ? `${item.label}, current page` : undefined}
              />
            )
          })}
        </ListRows>
      </nav>
    </Sheet>
  )
}
