import { useMemo } from 'react'
import { historyExtremes } from '../../lib/timeseries'
import { shortDay } from '../../lib/dayMath'
import TimeSeries from './TimeSeries'
import Money from './Money'

/**
 * Net worth over the last 90 days: the compact TimeSeries (history in ink,
 * a dot on the latest close, hollow rings on the low and the high), then the
 * low and the high in words, each with its own date.
 *
 * @param {object} props
 * @param {Array<{snapshot_date: string, total_balance: number}>} props.snapshots - ascending by date
 */
export default function NetWorthSparkline({ snapshots }) {
  const history = useMemo(
    () => (snapshots || []).map((s) => ({ date: s.snapshot_date, value: Number(s.total_balance) })),
    [snapshots],
  )
  const extremes = useMemo(() => historyExtremes(history), [history])

  if (!snapshots || snapshots.length < 2) {
    return <p className="text-body-sm text-muted">Not enough history yet to show a trend. Check back after a few days.</p>
  }

  return (
    <div>
      <TimeSeries variant="compact" label="Total net worth, last 90 days" history={history} />
      {extremes && (
        <div className="flex flex-wrap gap-x-3 type-data text-muted-dim mt-1">
          <span className="whitespace-nowrap">
            Low <Money amount={extremes.min.value} kobo={false} tone="muted" /> on {shortDay(extremes.min.date)}
          </span>
          <span className="whitespace-nowrap">
            High <Money amount={extremes.max.value} kobo={false} tone="muted" /> on {shortDay(extremes.max.date)}
          </span>
        </div>
      )}
    </div>
  )
}
