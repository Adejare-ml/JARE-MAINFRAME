import React, { useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { monthPosition } from '@jare/core/position.js'
import { excludeRefunded } from '@jare/core/refunds.js'
import { addMonthsClamped } from '@jare/core/dayMath.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Readout } from '../components/ui/Readout'
import { ListRow } from '../components/ui/ListRow'
import { Money } from '../components/ui/Money'
import { Button } from '../components/ui/Button'

export function BudgetScreen() {
  const { palette } = useTheme()
  const { data, today, netWorthSummary } = useApp()
  const [monthAnchor, setMonthAnchor] = useState(today.slice(0, 7) + '-01')

  const pos = useMemo(
    () =>
      monthPosition({
        wallets: data.wallets,
        rows: data.transactions,
        goals: data.goals,
        budgetTarget: data.budgetTarget,
        today,
        month: monthAnchor.slice(0, 7),
      }),
    [data.wallets, data.transactions, data.goals, data.budgetTarget, today, monthAnchor],
  )

  const categoryTotals = useMemo(() => {
    const { rows: cleanRows } = excludeRefunded(
      data.transactions.filter(
        (t) => t.type === 'debit' && !t.voided && String(t.transaction_date || '').startsWith(monthAnchor.slice(0, 7)),
      ),
    )
    const map = new Map<string, number>()
    for (const r of cleanRows as Array<{ category?: string; amount?: number }>) {
      const cat = r.category || 'Uncategorized'
      map.set(cat, (map.get(cat) || 0) + Number(r.amount || 0))
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [data.transactions, monthAnchor])

  const shiftMonth = (delta: number) => {
    setMonthAnchor((prev) => addMonthsClamped(prev, delta, 1) || prev)
  }

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel
        label="Monthly Position"
        meta={monthAnchor.slice(0, 7)}
        action={
          <View style={styles.monthControls}>
            <Button title="Prev" variant="secondary" size="sm" onPress={() => shiftMonth(-1)} />
            <Button title="Next" variant="secondary" size="sm" onPress={() => shiftMonth(1)} />
          </View>
        }
      >
        <Readout
          value={(pos.income ?? 0) - (pos.spent ?? 0)}
          size="display"
          tone={((pos.income ?? 0) - (pos.spent ?? 0)) >= 0 ? 'accent' : 'danger'}
          sub="Net cash flow after excluding matched refunds & internal transfers"
        />
        <View style={styles.grid}>
          <View style={styles.cell}>
            <Text style={[styles.label, { color: palette.muted }]}>Income</Text>
            <Money amount={pos.income ?? 0} kobo={false} tone="accent" sign />
          </View>
          <View style={styles.cell}>
            <Text style={[styles.label, { color: palette.muted }]}>Spending</Text>
            <Money amount={pos.spent ?? 0} kobo={false} />
          </View>
          <View style={styles.cell}>
            <Text style={[styles.label, { color: palette.muted }]}>Net Worth</Text>
            <Money amount={pos.netWorth ?? 0} kobo={false} />
          </View>
          <View style={styles.cell}>
            <Text style={[styles.label, { color: palette.muted }]}>Net Position</Text>
            <Money amount={netWorthSummary.netPosition ?? 0} kobo={false} />
          </View>
        </View>
      </Panel>

      <Panel label="Category Breakdown" meta={`${categoryTotals.length} categories`} flush>
        {categoryTotals.map(([cat, total], idx) => (
          <ListRow
            key={cat}
            title={cat}
            trailing={<Money amount={total} />}
            last={idx === categoryTotals.length - 1}
          />
        ))}
        {categoryTotals.length === 0 ? (
          <Text style={[styles.empty, { color: palette.muted }]}>No expenses recorded for {monthAnchor.slice(0, 7)}.</Text>
        ) : null}
      </Panel>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  monthControls: { flexDirection: 'row', gap: 6 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 },
  cell: { width: '47%' },
  label: { ...TYPE_SCALE.label, marginBottom: 4 },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
