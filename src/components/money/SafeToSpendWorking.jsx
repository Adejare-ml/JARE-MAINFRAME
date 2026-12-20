import Sheet from '../ui/Sheet'
import ListRow, { ListRows } from '../ui/ListRow'
import Money from '../ui/Money'
import Readout from '../ui/Readout'
import Button from '../ui/Button'

/**
 * How safe to spend is worked out: the liquid balance, minus what is still
 * to save on this period's goals, minus what the month's budget holds back.
 * Every figure comes from monthPosition (src/lib/position.js), the same one
 * Daily HQ, Budget and Ask show, so the rows always add up to the headline.
 *
 * @param {{isOpen: boolean, onClose: () => void, position: object}} props
 */
export default function SafeToSpendWorking({ isOpen, onClose, position }) {
  const p = position || {}
  const goals = p.goals || []
  const budget = p.budgetTarget > 0
  return (
    <Sheet isOpen={isOpen} onClose={onClose} title="How safe to spend is worked out">
      <div className="pb-4 overflow-y-auto">
        <div className="px-4 pb-3" data-sheet-drag>
          <p className="text-title text-foreground">How safe to spend is worked out</p>
          <p className="text-body-sm text-muted mt-1">The same figures Daily HQ, Budget and Ask use.</p>
        </div>
        <ListRows>
          <ListRow
            title="Liquid balance"
            subtitle="Bank, mobile and cash wallets"
            trailing={<Money amount={p.liquidBalance || 0} kobo={false} />}
          />
          <ListRow
            wrap
            title="Still to save on goals"
            subtitle={goals.length > 0 ? goals.map((g) => g.title).join(', ') : 'No savings goal open this period'}
            trailing={<Money amount={-(p.committedGoals || 0)} kobo={false} />}
          />
          <ListRow
            wrap
            title="Spoken for by the budget"
            subtitle={
              budget ? (
                <>
                  <Money amount={p.budgetTarget} kobo={false} tone="muted" /> budget, <Money amount={p.spent || 0} kobo={false} tone="muted" /> spent,{' '}
                  <Money amount={p.budgetLeft || 0} kobo={false} tone="muted" /> left this month
                </>
              ) : (
                'No monthly budget set'
              )
            }
            trailing={<Money amount={-(p.spokenFor || 0)} kobo={false} />}
          />
        </ListRows>
        <div className="px-4 pt-3 border-t border-border">
          <Readout label="Safe to spend" value={p.safeToSpend || 0} whole />
          {p.floored && (
            <p className="text-body-sm text-muted mt-1">The goals ask for more than the balance holds, so this stops at zero.</p>
          )}
          <p className="text-body-sm text-muted mt-2">
            Refunds are left out of spending and income, and money moved between your own wallets is neither.
          </p>
          <div className="mt-3">
            <Button variant="secondary" full onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
