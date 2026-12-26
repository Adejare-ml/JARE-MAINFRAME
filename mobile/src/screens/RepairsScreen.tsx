import React, { useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { costTotals, filterRepairs, nextStatus, sortRepairs } from '@jare/core/repairs.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Segmented } from '../components/ui/Segmented'
import { ListRow } from '../components/ui/ListRow'
import { Money } from '../components/ui/Money'
import { StatusDot } from '../components/ui/StatusDot'

export function RepairsScreen() {
  const { palette } = useTheme()
  const { data, queueRepairStatus } = useApp()
  const [priority, setPriority] = useState<'all' | 'urgent' | 'soon' | 'someday'>('all')

  const list = sortRepairs(filterRepairs(data.repairs, priority))
  const costs = costTotals(data.repairs)

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel label="Estimated Ahead">
        <Money amount={costs.openEstimate} kobo={false} tone={costs.openEstimate > 0 ? 'warn' : 'default'} />
      </Panel>

      <Segmented
        value={priority}
        onChange={setPriority}
        options={[
          { value: 'all', label: 'All' },
          { value: 'urgent', label: 'Urgent' },
          { value: 'soon', label: 'Soon' },
          { value: 'someday', label: 'Someday' },
        ]}
      />

      <Panel label="Repairs Queue" meta={`${list.length} item(s) · tap row to advance status`} flush>
        {list.map((r, idx) => (
          <ListRow
            key={r.id}
            title={r.title || r.item}
            subtitle={r.priority}
            trailing={
              <View style={styles.trail}>
                {r.estimated_cost ? <Money amount={Number(r.estimated_cost)} kobo={false} /> : null}
                <StatusDot
                  status={r.status === 'done' ? 'ok' : r.priority === 'urgent' ? 'danger' : 'warn'}
                  label={r.status}
                />
              </View>
            }
            onPress={() => queueRepairStatus(r, nextStatus(r.status))}
            last={idx === list.length - 1}
          />
        ))}
        {list.length === 0 ? (
          <Text style={[styles.empty, { color: palette.muted }]}>No repairs in this priority filter.</Text>
        ) : null}
      </Panel>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  trail: { alignItems: 'flex-end', gap: 4 },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
