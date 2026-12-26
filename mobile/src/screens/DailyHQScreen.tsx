import React from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { needsReview } from '@jare/core/queries.js'
import { upcomingDebts, debtTotals, paidTotals } from '@jare/core/debts.js'
import { dayTotals, remaining } from '@jare/core/diet/totals.js'
import { isTaskDone } from '@jare/core/planning.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Readout } from '../components/ui/Readout'
import { ListRow } from '../components/ui/ListRow'
import { Money } from '../components/ui/Money'
import { Button } from '../components/ui/Button'
import { StatusDot } from '../components/ui/StatusDot'

export function DailyHQScreen({ onNavigateMore }: { onNavigateMore: (route: string) => void }) {
  const { palette } = useTheme()
  const {
    data,
    today,
    loading,
    offline,
    schemaBanner,
    pendingCount,
    position,
    refresh,
    openQuickLog,
    queueGoalToggle,
    cashReconciledToday,
    markCashReconciled,
  } = useApp()

  const reviewCount = data.transactions.filter(needsReview).length
  const todayTasks = data.goals.filter((g) => g.period === 'daily' || g.target_date === today).slice(0, 6)
  const paidMap = paidTotals(data.debts, data.transactions.filter((t) => Boolean(t.debt_id))) as Record<string, number>
  const upcoming = upcomingDebts(data.debts, 7, new Date(), paidMap)
  const dueSummary = debtTotals(data.debts, paidMap)
  const todayMeals = data.mealLogs.filter((m) => m.eaten_on === today)
  const dietNow = dayTotals(todayMeals)
  const dietLeft = remaining(dietNow, data.dietSettings)
  const newAccounts = data.discoveredAccounts.filter((a) => a.status === 'new')

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: palette.background }]}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={palette.accent} />}
    >
      {schemaBanner ? (
        <Panel label="Schema Notice" tone="warn">
          <Text style={[styles.bodySm, { color: palette.warn }]}>{schemaBanner}</Text>
        </Panel>
      ) : null}

      {offline || pendingCount > 0 ? (
        <Panel label="Sync Outbox" tone={offline ? 'warn' : undefined}>
          <View style={styles.rowBetween}>
            <StatusDot
              status={offline ? 'offline' : 'attention'}
              label={offline ? 'Offline mode (cached snapshot)' : `${pendingCount} change(s) queued`}
            />
            <Button title="Sync Now" variant="secondary" size="sm" onPress={refresh} />
          </View>
        </Panel>
      ) : null}

      <Panel
        label="Safe to Spend"
        meta={today}
        action={<Button title="Quick Log" size="sm" onPress={() => openQuickLog()} />}
      >
        <Readout
          value={position.safeToSpend ?? 0}
          size="display"
          tone={(position.safeToSpend ?? 0) < 0 ? 'danger' : 'accent'}
          sub={`Net worth tracked across ${data.wallets.length} wallet(s)`}
        />
        <View style={styles.splitRow}>
          <View style={styles.statCell}>
            <Text style={[styles.statLabel, { color: palette.muted }]}>Spent This Month</Text>
            <Money amount={position.spent ?? 0} kobo={false} />
          </View>
          <View style={styles.statCell}>
            <Text style={[styles.statLabel, { color: palette.muted }]}>Earned This Month</Text>
            <Money amount={position.income ?? 0} kobo={false} tone="accent" sign />
          </View>
        </View>
        <View style={styles.actionBar}>
          <Button title="Ask by Voice" variant="secondary" size="sm" onPress={() => onNavigateMore('Ask')} style={{ flex: 1 }} />
          <Button title="Snap Meal" variant="secondary" size="sm" onPress={() => onNavigateMore('Ask')} style={{ flex: 1 }} />
          <Button title="Diet Log" variant="secondary" size="sm" onPress={() => onNavigateMore('Diet')} style={{ flex: 1 }} />
        </View>
      </Panel>

      {(reviewCount > 0 || upcoming.length > 0 || newAccounts.length > 0) ? (
        <Panel label="Needs Attention" tone="warn" flush>
          {reviewCount > 0 ? (
            <ListRow
              title={`${reviewCount} transaction(s) awaiting review`}
              subtitle="Tap to review direction and category in Ledger"
              trailing={<StatusDot status="attention" label="Review" />}
              onPress={() => onNavigateMore('Ledger')}
            />
          ) : null}
          {upcoming.length > 0 ? (
            <ListRow
              title={`${upcoming.length} upcoming payment(s) within 7 days`}
              subtitle="Tap to open Debts & Ajo cycles"
              trailing={<Money amount={dueSummary.iOwe} kobo={false} tone="warn" />}
              onPress={() => onNavigateMore('Debts')}
            />
          ) : null}
          {newAccounts.length > 0 ? (
            <ListRow
              title={`${newAccounts.length} discovered account(s)`}
              subtitle={newAccounts.map((a) => a.slug).join(', ')}
              trailing={<StatusDot status="warn" label="New" />}
              onPress={() => onNavigateMore('Settings')}
              last
            />
          ) : null}
        </Panel>
      ) : null}

      <Panel
        label="Diet Today"
        meta={`${Math.round(dietNow.kcal)} kcal logged`}
        action={<Button title="Open Diet" variant="secondary" size="sm" onPress={() => onNavigateMore('Diet')} />}
      >
        <View style={styles.splitRow}>
          <View style={styles.statCell}>
            <Text style={[styles.statLabel, { color: palette.muted }]}>Remaining kcal</Text>
            <Text style={[styles.figureSm, { color: palette.foreground }]}>
              {dietLeft?.kcal_left != null ? `${Math.round(dietLeft.kcal_left)} kcal` : `${Math.round(dietNow.kcal)} logged`}
            </Text>
          </View>
          <View style={styles.statCell}>
            <Text style={[styles.statLabel, { color: palette.muted }]}>Protein</Text>
            <Text style={[styles.figureSm, { color: palette.foreground }]}>{Math.round(dietNow.protein_g)} g</Text>
          </View>
        </View>
      </Panel>

      <Panel label="Wallets" meta={`${data.wallets.length} active`} flush>
        {data.wallets.map((w, idx) => (
          <ListRow
            key={w.id}
            title={w.name}
            subtitle={w.type}
            trailing={<Money amount={Number(w.balance || 0)} />}
            last={idx === data.wallets.length - 1}
          />
        ))}
        {data.wallets.length === 0 ? (
          <Text style={[styles.empty, { color: palette.muted }]}>No wallets loaded yet.</Text>
        ) : null}
      </Panel>

      <Panel label="Today Tasks" meta={`${todayTasks.length} item(s)`} flush>
        {todayTasks.map((g, idx) => {
          const done = isTaskDone(g, data.transactions) || Boolean(g.completed)
          return (
            <ListRow
              key={g.id}
              title={g.title}
              subtitle={g.period || 'daily'}
              trailing={<StatusDot status={done ? 'ok' : 'muted'} label={done ? 'Done' : 'Open'} />}
              onPress={() => queueGoalToggle(g)}
              last={idx === todayTasks.length - 1}
            />
          )
        })}
        {todayTasks.length === 0 ? (
          <Text style={[styles.empty, { color: palette.muted }]}>No daily tasks scheduled today.</Text>
        ) : null}
      </Panel>

      {!cashReconciledToday ? (
        <Panel label="Cash Reconciliation">
          <View style={styles.rowBetween}>
            <Text style={[styles.bodySm, { color: palette.muted, flex: 1 }]}>
              Confirm your physical cash wallet matches reality today.
            </Text>
            <Button title="Mark Checked" variant="secondary" size="sm" onPress={markCashReconciled} />
          </View>
        </Panel>
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  splitRow: { flexDirection: 'row', gap: 12, marginTop: 14 },
  actionBar: { flexDirection: 'row', gap: 8, marginTop: 14 },
  statCell: { flex: 1 },
  statLabel: { ...TYPE_SCALE.label, marginBottom: 4 },
  figureSm: { ...TYPE_SCALE.figure, fontVariant: ['tabular-nums'] },
  bodySm: { ...TYPE_SCALE.bodySm },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
