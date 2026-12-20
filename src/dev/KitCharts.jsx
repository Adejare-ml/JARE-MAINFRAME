import { Fragment, useEffect, useMemo, useState } from 'react'
import Panel from '../components/ui/Panel'
import Label from '../components/ui/Label'
import Readout from '../components/ui/Readout'
import Money from '../components/ui/Money'
import TimeSeries from '../components/ui/TimeSeries'
import NetWorthSparkline from '../components/ui/NetWorthSparkline'
import { buildForecast, backtestForecast, describeAccuracy } from '../lib/forecast'
import { describeForecastPanel } from '../lib/forecastCopy'
import { addDays, shortDay } from '../lib/dayMath'
import { buildForecastFixture } from './forecastFixture'

/**
 * DEV-ONLY: the TimeSeries chart in every state, for /__kit.
 *
 * Nothing here is drawn from made-up points. Each state is a real
 * buildForecast result over the generated fixture ledger at one fixed date,
 * so what is looked at by eye is what the Budget panel will be handed.
 */
const TODAY = '2026-12-18'

const GT = 'kit-gt'
const OPAY = 'kit-opay'
const CASH = 'kit-cash'
const WALLETS = [
  { id: GT, name: 'GTBank', type: 'bank', balance: 482450.75, is_active: true, alert_sender: 'gens@gtbank.com', balance_as_of: `${TODAY}T08:41:00Z` },
  { id: OPAY, name: 'OPay', type: 'mobile', balance: 23910, is_active: true, alert_sender: 'no-reply@opay-nigeria.com', balance_as_of: `${addDays(TODAY, -1)}T17:02:00Z` },
  { id: CASH, name: 'Cash', type: 'cash', balance: 6500, is_active: true },
  { id: 'kit-piggy', name: 'PiggyVest', type: 'savings', balance: 410000, is_active: true },
  { id: 'kit-bamboo', name: 'Bamboo', type: 'investment', balance: 1250300.4, is_active: true },
]

function recentRow(id, back, type, amount, category, description, wallet_id, utc, over = {}) {
  const date = addDays(TODAY, -back)
  return {
    id: `kit-recent-${id}`,
    type,
    amount,
    category,
    description,
    recipient: null,
    wallet_id,
    transaction_date: date,
    confidence: 'HIGH',
    reviewed: true,
    debt_id: null,
    voided: false,
    created_at: `${date}T${utc}:00Z`,
    ...over,
  }
}

/** The last ten days by hand, as the `?fixture` session has them: the salary came in three days ago. */
const RECENT = [
  recentRow(1, 0, 'debit', 2500, 'Transport', 'Bolt ride to Wuse', OPAY, '08:41'),
  recentRow(2, 0, 'debit', 4200, 'Feeding / Groceries', 'Shoprite Jabi', GT, '07:15'),
  recentRow(3, 0, 'credit', 35000, 'Transfer In', 'From Tunde, refund for tickets', GT, '06:02'),
  recentRow(4, 0, 'debit', 1200, 'Uncategorized', 'POS 0042 ABUJA', GT, '08:12', { reviewed: false, confidence: 'LOW' }),
  recentRow(5, 1, 'debit', 15000, 'Airtime & Data', 'MTN data bundle 25GB', GT, '17:20'),
  recentRow(6, 1, 'debit', 1800, 'Dining Out', 'Suya, Area 11', CASH, '19:05'),
  recentRow(7, 1, 'debit', 6800, 'Electricity', 'AEDC prepaid token', GT, '09:30'),
  recentRow(8, 2, 'debit', 52000, 'Rent', 'Service charge, Q4', GT, '11:00'),
  recentRow(9, 3, 'credit', 420000, 'Cash Received', 'December salary', GT, '08:00', { recipient: 'Halden Ltd' }),
  recentRow(10, 4, 'debit', 9500, 'Pharmacy', 'MedPlus', OPAY, '15:40'),
  recentRow(11, 5, 'debit', 3200, 'Transport', 'Fuel, Total Garki', CASH, '06:50'),
  recentRow(12, 6, 'debit', 12000, 'Subscriptions', 'Netflix and Spotify', GT, '05:00'),
  recentRow(13, 8, 'debit', 7400, 'Feeding / Groceries', 'Market, Wuse', CASH, '10:15'),
  recentRow(14, 9, 'debit', 2500, 'Transport', 'Bolt ride home', OPAY, '20:10'),
  recentRow(15, 27, 'debit', 15700, 'Subscriptions', 'DSTV Compact', GT, '07:00'),
  recentRow(16, 57, 'debit', 15700, 'Subscriptions', 'DSTV Compact', GT, '07:00'),
  recentRow(17, 87, 'debit', 15700, 'Subscriptions', 'DSTV Compact', GT, '07:00'),
]

/** How far under zero the shortfall state's low point is pushed. */
const SHORT_BY = 25000
const PIN = { date: TODAY, amount: 600000, repeat: 'none' }

/**
 * The forecasts behind the chart states, all at 2026-12-18.
 * @returns {{today: string, accuracy: object, full: object, short: object, pinned: object, long: object, netWorth: object[]}}
 */
export function buildKitChartStates() {
  const fixture = buildForecastFixture({ today: TODAY, wallets: WALLETS, recentRows: RECENT })
  const transactions = [...RECENT, ...fixture.transactions]
  const { snapshots } = fixture
  const full = buildForecast({ today: TODAY, wallets: WALLETS, transactions, snapshots })
  const accuracy = describeAccuracy(backtestForecast({ today: TODAY, wallets: WALLETS, transactions, snapshots }))

  // 2. The same month, with one large payment gone out this morning: the
  // balance now is that much lower, and the low point ends up under zero.
  const cut = Math.ceil(((full.low?.value || 0) + SHORT_BY) / 1000) * 1000
  const paid = recentRow('short', 0, 'debit', cut, 'Family Support', 'Transfer to Mum, hospital deposit', GT, '09:05')
  const short = buildForecast({
    today: TODAY,
    wallets: WALLETS.map((w) => (w.id === GT ? { ...w, balance: w.balance - cut } : w)),
    transactions: [...transactions, paid],
    snapshots,
  })

  // 3. A gym bill that falls due today and a pinned payment expected today:
  // money out and money in on the anchor itself.
  const gym = [30, 60, 90].map((back) => recentRow(`gym-${back}`, back, 'debit', 8000, 'Personal Care', 'Monthly membership', GT, '07:30', { recipient: 'I-Fitness' }))
  const withGym = buildForecastFixture({ today: TODAY, wallets: WALLETS, recentRows: [...RECENT, ...gym] })
  const pinned = buildForecast({
    today: TODAY,
    wallets: WALLETS,
    transactions: [...RECENT, ...gym, ...withGym.transactions],
    snapshots: withGym.snapshots,
    expectedIncome: PIN,
  })

  // 4. The longest the chart ever gets: 45 days ahead, 15 back. The older pay
  // days are left out, so no income is found and nothing lifts the line.
  const long = buildForecast({
    today: TODAY,
    wallets: WALLETS,
    transactions: transactions.filter((r) => !(r.recipient === 'Halden Ltd' && r.transaction_date < addDays(TODAY, -40))),
    snapshots,
    horizonDays: 45,
  })

  return { today: TODAY, accuracy, full, short, pinned, long, netWorth: snapshots.slice(-90) }
}

/** The panel's sentences: strings, with amounts as Money so zen mode blurs them. */
function Segs({ segments }) {
  return segments.map((seg, i) =>
    typeof seg === 'string' ? <Fragment key={i}>{seg}</Fragment> : <Money key={i} amount={seg.money} kobo={false} sign={Boolean(seg.sign)} />,
  )
}

/** What ForecastPanel hands the chart for a forecast. Built once per forecast, so the chart's props keep their identity. */
function chartPropsFor(forecast, accuracy) {
  if (forecast.status !== 'ok') return { history: forecast.history || [] }
  const tone = describeForecastPanel({ forecast, accuracy, scrub: null }).second.tone
  return {
    history: forecast.history,
    forecast: forecast.days.map((day, i) => (i === 0 ? { ...day, start: forecast.startBalance } : day)),
    events: forecast.events,
    low: { date: forecast.low.date, value: forecast.low.value, tone },
    axisLabels: forecast.arrival ? [{ date: forecast.arrival.date, text: shortDay(forecast.arrival.date), priority: 4 }] : [],
  }
}

/** The second figure with its two fixed lines: the box the chart sits under never changes height. */
function SecondFigure({ second }) {
  return (
    <div className="h-[88px] overflow-hidden">
      <Readout
        whole
        size="figure"
        label={second.label}
        value={second.value}
        tone={second.tone}
        sub={second.lines.map((line, i) => (
          <span key={i} className="block truncate">
            {line.length ? <Segs segments={line} /> : '\u00a0'}
          </span>
        ))}
      />
    </div>
  )
}

function State({ n, title, note, children }) {
  return (
    <div data-kit-state={n}>
      <Label as="p" className="mb-1">{`${n}. ${title}`}</Label>
      {note && <p className="text-body-sm text-muted mb-2">{note}</p>}
      {children}
    </div>
  )
}

const CHART_LABEL = 'Liquid balance, history and forecast'

export default function KitCharts() {
  const kit = useMemo(() => buildKitChartStates(), [])
  const charts = useMemo(
    () => ({
      full: chartPropsFor(kit.full, kit.accuracy),
      short: chartPropsFor(kit.short, kit.accuracy),
      pinned: chartPropsFor(kit.pinned, kit.accuracy),
      long: chartPropsFor(kit.long, kit.accuracy),
    }),
    [kit],
  )
  const [scrub, setScrub] = useState(null)
  const copy = describeForecastPanel({ forecast: kit.full, accuracy: kit.accuracy, scrub })
  const resting = (forecast) => describeForecastPanel({ forecast, accuracy: kit.accuracy, scrub: null }).second

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('section') === 'charts') {
      document.getElementById('kit-charts')?.scrollIntoView()
    }
  }, [])

  return (
    <Panel label="Time series" meta="7 states" id="kit-charts">
      <div className="space-y-8">
        <State n={1} title="Full forecast" note="Hover, drag or focus the chart: the second figure follows the day under it.">
          <Readout
            whole
            size="figure"
            label={copy.headline.label}
            value={copy.headline.value}
            unit={copy.headline.unit}
            tone={copy.headline.tone}
            sub={copy.headline.lines.map((line, i) => (
              <span key={i} className="block">
                <Segs segments={line} />
              </span>
            ))}
          />
          <div className="mt-3">
            <SecondFigure second={copy.second} />
          </div>
          <TimeSeries label={CHART_LABEL} {...charts.full} onScrub={setScrub} />
        </State>

        <State n={2} title="Shortfall" note="A large payment this morning: the low point is under zero and ringed in danger.">
          <SecondFigure second={resting(kit.short)} />
          <TimeSeries label={CHART_LABEL} {...charts.short} />
        </State>

        <State n={3} title="Pinned income and a bill, both today" note="One vertical from the low to the close, drawn once; the ring sits on today.">
          <SecondFigure second={resting(kit.pinned)} />
          <TimeSeries label={CHART_LABEL} {...charts.pinned} />
        </State>

        <State n={4} title="Longest span" note="45 days ahead and 15 back, no income found: 4px a day at 302px.">
          <SecondFigure second={resting(kit.long)} />
          <TimeSeries label={CHART_LABEL} {...charts.long} />
        </State>

        <State n={5} title="220px wide" note="Under 240px the margin column of figures goes, and the axis labels thin out.">
          <TimeSeries label={CHART_LABEL} {...charts.long} width={220} />
        </State>

        <State n={6} title="Compact history" note="The net worth line on Budget.">
          <NetWorthSparkline snapshots={kit.netWorth} />
        </State>

        <State n={7} title="No data">
          <TimeSeries label="Liquid balance" />
        </State>
      </div>
    </Panel>
  )
}
