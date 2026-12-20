import { useState } from 'react'
import Panel from '../ui/Panel'
import ListRow, { ListRows } from '../ui/ListRow'
import Money from '../ui/Money'
import Button from '../ui/Button'
import { noteSeen, markNoteSeen } from '../../lib/moneyNote'

/**
 * Shown once per page, the first time the shared money figures appear:
 * which headline moved, from what, to what. Dismissed for good on this
 * device with "Got it" (localStorage, through moneyNote.js).
 *
 * @param {{page: 'hq'|'budget', changes: Array<{key: string, label: string, before: number, after: number, delta: number}>}} props
 */
export default function MoneyChangeNote({ page, changes }) {
  const [hidden, setHidden] = useState(() => noteSeen(page))
  if (hidden) return null
  if (!changes || changes.length === 0) return null

  const dismiss = () => {
    markNoteSeen(page)
    setHidden(true)
  }

  return (
    <Panel label="What changed" flush action={<Button size="sm" variant="ghost" onClick={dismiss}>Got it</Button>}>
      <p className="px-3 pt-3 pb-2 lg:px-4 text-body-sm text-muted">
        These figures now mean the same thing on every page. A salary filed as Cash Received counts as income, refunds are left
        out of both sides, a move between your own wallets is not spending, and safe to spend subtracts your savings goals everywhere.
      </p>
      <ListRows>
        {changes.map((c) => (
          <ListRow
            key={c.key}
            title={c.label}
            subtitle={
              <>
                Was <Money amount={c.before} kobo={false} tone="muted" />, now <Money amount={c.after} kobo={false} tone="muted" />
              </>
            }
            trailing={<Money amount={c.delta} kobo={false} sign={c.delta > 0} />}
          />
        ))}
      </ListRows>
    </Panel>
  )
}
