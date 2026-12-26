import React from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { goalProgress, isTaskDone } from '@jare/core/planning.js'
import { formatGoalAmount } from '@jare/core/formatters.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { ListRow } from '../components/ui/ListRow'
import { StatusDot } from '../components/ui/StatusDot'

export function GoalsScreen() {
  const { palette } = useTheme()
  const { data, queueGoalToggle } = useApp()

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel label="Goals & Targets" meta={`${data.goals.length} active`} flush>
        {data.goals.map((g, idx) => {
          const prog = goalProgress(g, data.transactions)
          const done = isTaskDone(g, data.transactions) || Boolean(g.completed)
          const pct = g.target_amount ? Math.min(100, Math.round(prog.share * 100)) : null
          return (
            <ListRow
              key={g.id}
              title={g.title}
              subtitle={
                g.target_amount
                  ? `${formatGoalAmount(prog.done, g.metric || undefined)} of ${formatGoalAmount(Number(g.target_amount), g.metric || undefined)}`
                  : g.period || 'milestone'
              }
              meta={g.target_date ? `Due ${g.target_date}` : undefined}
              trailing={
                <StatusDot
                  status={done ? 'ok' : pct != null && pct >= 50 ? 'accent' : 'muted'}
                  label={pct != null ? `${pct}%` : done ? 'Done' : 'Open'}
                />
              }
              onPress={() => queueGoalToggle(g)}
              last={idx === data.goals.length - 1}
            />
          )
        })}
        {data.goals.length === 0 ? (
          <Text style={[styles.empty, { color: palette.muted }]}>No active goals cached yet.</Text>
        ) : null}
      </Panel>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
