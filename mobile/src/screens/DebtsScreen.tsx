import React, { useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { paidTotals, outstanding, debtTotals, planPayoff, isRotating } from '@jare/core/debts.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { ListRow } from '../components/ui/ListRow'
import { Money } from '../components/ui/Money'
import { Button } from '../components/ui/Button'
import { Segmented } from '../components/ui/Segmented'

export function DebtsScreen() {
  const { palette } = useTheme()
  const { data, openQuickLog } = useApp()
  const [strategy, setStrategy] = useState<'snowball' | 'avalanche'>('snowball')
  const [monthlyBudget, setMonthlyBudget] = useState('50000')

  const paidByDebt = useMemo(
    () => paidTotals(data.debts, data.transactions.filter((t) => Boolean(t.debt_id))) as Record<string, number>,
    [data.debts, data.transactions],
  )
  const totals = useMemo(() => debtTotals(data.debts, paidByDebt), [data.debts, paidByDebt])
  const plan = useMemo(
    () => planPayoff(data.debts, Number(monthlyBudget) || 0, strategy, { paidByDebt }),
    [data.debts, monthlyBudget, strategy, paidByDebt],
  )

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel label="Debt Position">
        <View style={styles.grid}>
          <View style={styles.cell}>
            <Text style={[styles.label, { color: palette.muted }]}>I Owe</Text>
            <Money amount={totals.iOwe} kobo={false} tone={totals.iOwe > 0 ? 'warn' : 'default'} />
          </View>
          <View style={styles.cell}>
            <Text style={[styles.label, { color: palette.muted }]}>Owed to Me</Text>
            <Money amount={totals.owedToMe} kobo={false} tone="accent" />
          </View>
        </View>
      </Panel>

      <Panel label="Payoff Simulator">
        <View style={styles.stack}>
          <Segmented
            value={strategy}
            onChange={setStrategy}
            options={[
              { value: 'snowball', label: 'Snowball' },
              { value: 'avalanche', label: 'Avalanche' },
            ]}
          />
          <TextInput
            value={monthlyBudget}
            onChangeText={setMonthlyBudget}
            keyboardType="decimal-pad"
            placeholder="Monthly budget (NGN)"
            placeholderTextColor={palette.hint}
            style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
          />
          <Text style={[styles.note, { color: palette.muted }]}>
            Estimated payoff horizon: {plan.months} month(s)
          </Text>
        </View>
      </Panel>

      <Panel label="Debts & Ajo / Esusu" meta={`${data.debts.length}`} flush>
        {data.debts.map((d, idx) => {
          const left = outstanding(d, paidByDebt[d.id] ?? d.amount_paid ?? 0)
          return (
            <ListRow
              key={d.id}
              title={d.name}
              subtitle={isRotating(d.kind) ? `Rotating (${d.kind})` : d.direction === 'i_owe' ? 'I owe' : 'Owed to me'}
              trailing={
                <View style={styles.trail}>
                  <Money amount={left} kobo={false} tone={d.direction === 'i_owe' ? 'warn' : 'accent'} />
                  <Button title="Pay" variant="secondary" size="sm" onPress={() => openQuickLog({ debt: d })} />
                </View>
              }
              last={idx === data.debts.length - 1}
            />
          )
        })}
      </Panel>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  grid: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1 },
  label: { ...TYPE_SCALE.label, marginBottom: 4 },
  stack: { gap: 10 },
  input: {
    ...TYPE_SCALE.body,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  note: { ...TYPE_SCALE.bodySm },
  trail: { alignItems: 'flex-end', gap: 6 },
})
