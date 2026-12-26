import React, { useMemo, useState } from 'react'
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native'
import { needsReview } from '@jare/core/queries.js'
import { useApp, type Transaction } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Segmented } from '../components/ui/Segmented'
import { ListRow } from '../components/ui/ListRow'
import { Money } from '../components/ui/Money'
import { Button } from '../components/ui/Button'
import { StatusDot } from '../components/ui/StatusDot'

type LedgerFilter = 'all' | 'review' | 'month' | 'needs' | 'wants' | 'voided'

export function LedgerScreen() {
  const { palette } = useTheme()
  const { data, today, queueTransactionCorrection, openQuickLog } = useApp()
  const [filter, setFilter] = useState<LedgerFilter>('all')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Transaction | null>(null)

  const monthPrefix = today.slice(0, 7)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return data.transactions.filter((tx) => {
      if (filter === 'voided') {
        if (!tx.voided) return false
      } else if (tx.voided) {
        return false
      }
      if (filter === 'review' && !needsReview(tx)) return false
      if (filter === 'month' && !String(tx.transaction_date || '').startsWith(monthPrefix)) return false
      if (filter === 'needs' && tx.want_or_need !== 'need') return false
      if (filter === 'wants' && tx.want_or_need !== 'want') return false
      if (q) {
        const hay = `${tx.category} ${tx.description || ''} ${tx.recipient || ''} ${tx.note || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [data.transactions, filter, search, monthPrefix])

  const header = (
    <View style={styles.headerBlock}>
      <View style={styles.topRow}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search category, payee, note..."
          placeholderTextColor={palette.hint}
          style={[styles.search, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
        />
        <Button title="Log" size="sm" onPress={() => openQuickLog()} />
      </View>

      <Segmented
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: 'All' },
          { value: 'review', label: 'Review' },
          { value: 'month', label: 'This Month' },
          { value: 'needs', label: 'Needs' },
          { value: 'wants', label: 'Wants' },
          { value: 'voided', label: 'Voided' },
        ]}
      />

      {selected ? (
        <Panel
          label="Selected Entry"
          meta={selected.transaction_date}
          action={<Button title="Done" variant="ghost" size="sm" onPress={() => setSelected(null)} />}
        >
          <View style={styles.selectedBody}>
            <Text style={[styles.selTitle, { color: palette.foreground }]}>
              {selected.description || selected.category}
            </Text>
            <Money
              amount={selected.type === 'debit' ? -Math.abs(selected.amount) : selected.amount}
              tone={selected.type === 'credit' ? 'accent' : 'default'}
            />
            <View style={styles.actions}>
              <Button
                title="Mark Need"
                variant="secondary"
                size="sm"
                onPress={async () => {
                  await queueTransactionCorrection(selected, { want_or_need: 'need', reviewed: true })
                  setSelected(null)
                }}
              />
              <Button
                title="Mark Want"
                variant="secondary"
                size="sm"
                onPress={async () => {
                  await queueTransactionCorrection(selected, { want_or_need: 'want', reviewed: true })
                  setSelected(null)
                }}
              />
              <Button
                title={selected.voided ? 'Restore' : 'Void'}
                variant="danger"
                size="sm"
                onPress={async () => {
                  await queueTransactionCorrection(selected, { voided: !selected.voided })
                  setSelected(null)
                }}
              />
            </View>
          </View>
        </Panel>
      ) : null}

      <View style={styles.sectionHeader}>
        <Text style={[TYPE_SCALE.label, { color: palette.muted }]}>TRANSACTIONS</Text>
        <Text style={[TYPE_SCALE.data, { color: palette.muted }]}>{filtered.length} row(s)</Text>
      </View>
    </View>
  )

  return (
    <FlatList
      style={[styles.root, { backgroundColor: palette.background }]}
      contentContainerStyle={styles.content}
      data={filtered}
      keyExtractor={(tx) => tx.id}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={header}
      ListEmptyComponent={
        <View style={[styles.cardWrap, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Text style={[styles.empty, { color: palette.muted }]}>No transactions match this filter.</Text>
        </View>
      }
      renderItem={({ item: tx, index }) => (
        <View
          style={[
            styles.rowBox,
            { backgroundColor: palette.card, borderColor: palette.border },
            index === 0 && styles.firstRow,
            index === filtered.length - 1 && styles.lastRow,
          ]}
        >
          <ListRow
            title={tx.recipient || tx.description || tx.category}
            subtitle={tx.category}
            meta={`${tx.transaction_date}${tx.source ? ` · ${tx.source}` : ''}`}
            trailing={
              <View style={styles.trailCol}>
                <Money
                  amount={tx.type === 'debit' ? -Math.abs(tx.amount) : tx.amount}
                  tone={tx.type === 'credit' ? 'accent' : 'default'}
                />
                {tx.reviewed === false ? <StatusDot status="attention" label="Review" /> : null}
              </View>
            }
            onPress={() => setSelected(tx)}
            last={index === filtered.length - 1}
          />
        </View>
      )}
    />
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, paddingBottom: 110 },
  headerBlock: { gap: SPACING.gap, marginBottom: 8 },
  topRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  search: {
    flex: 1,
    minHeight: SPACING.targetSize,
    ...TYPE_SCALE.body,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  selectedBody: { gap: 10 },
  selTitle: { ...TYPE_SCALE.heading },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  cardWrap: { borderWidth: 1, borderRadius: RADIUS.panel },
  rowBox: { borderLeftWidth: 1, borderRightWidth: 1 },
  firstRow: { borderTopWidth: 1, borderTopLeftRadius: RADIUS.panel, borderTopRightRadius: RADIUS.panel },
  lastRow: { borderBottomWidth: 1, borderBottomLeftRadius: RADIUS.panel, borderBottomRightRadius: RADIUS.panel },
  trailCol: { alignItems: 'flex-end', gap: 3 },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
