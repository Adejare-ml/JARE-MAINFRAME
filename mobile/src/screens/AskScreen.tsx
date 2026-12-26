import React, { useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { askContext, runQuery } from '@jare/core/nlQuery.js'
import { formatNairaWhole } from '@jare/core/formatters.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Button } from '../components/ui/Button'
import { callAskQuestion } from '../lib/broker'

export function AskScreen() {
  const { palette } = useTheme()
  const { data, today } = useApp()
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const ctx = useMemo(
    () =>
      askContext({
        wallets: data.wallets,
        transactions: data.transactions,
        goals: data.goals,
        debts: data.debts,
        linkedRows: data.transactions.filter((t) => Boolean(t.debt_id)),
        budgetTarget: data.budgetTarget,
        today,
      }),
    [data.wallets, data.transactions, data.goals, data.debts, data.budgetTarget, today],
  )

  const runLocalChip = (fnName: string, label: string) => {
    const res = runQuery({ function: fnName, args: {} }, ctx)
    if (!res.ok) {
      setAnswer(res.reason || 'Query failed.')
      return
    }
    const r = (res.result || {}) as Record<string, any>
    if (fnName === 'spendThisMonth') setAnswer(`${label}: ${formatNairaWhole(r.spent)}`)
    else if (fnName === 'incomeThisMonth') setAnswer(`${label}: ${formatNairaWhole(r.income)}`)
    else if (fnName === 'safeToSpend') setAnswer(`${label}: ${formatNairaWhole(r.safeToSpend)} (Balance ${formatNairaWhole(r.liquidBalance)})`)
    else if (fnName === 'netWorth') setAnswer(`Net Worth: ${formatNairaWhole(r.netWorth)} · Net Position: ${formatNairaWhole(r.netPosition)}`)
    else if (fnName === 'debtsOutstanding') setAnswer(`I owe: ${formatNairaWhole(r.iOwe)} · Owed to me: ${formatNairaWhole(r.owedToMe)}`)
    else setAnswer(JSON.stringify(r))
  }

  const handleAsk = async () => {
    if (!question.trim()) return
    setBusy(true)
    const res = await callAskQuestion(question.trim(), { today })
    setBusy(false)
    if (res.ok && res.data) {
      setAnswer(String((res.data as any).answer || JSON.stringify(res.data)))
    } else {
      setAnswer(res.reason || 'Ask Edge Function unavailable — use the instant local queries above anytime, even offline.')
    }
  }

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel label="Instant Offline Money Queries" meta="runs on @jare/core">
        <View style={styles.chips}>
          <Button title="Safe to spend" variant="secondary" size="sm" onPress={() => runLocalChip('safeToSpend', 'Safe to spend')} />
          <Button title="Spend this month" variant="secondary" size="sm" onPress={() => runLocalChip('spendThisMonth', 'Spent this month')} />
          <Button title="Income this month" variant="secondary" size="sm" onPress={() => runLocalChip('incomeThisMonth', 'Earned this month')} />
          <Button title="Net worth" variant="secondary" size="sm" onPress={() => runLocalChip('netWorth', 'Net worth')} />
          <Button title="Debts outstanding" variant="secondary" size="sm" onPress={() => runLocalChip('debtsOutstanding', 'Debts')} />
        </View>
      </Panel>

      <Panel label="Ask Question (Edge Function)">
        <View style={styles.stack}>
          <TextInput
            value={question}
            onChangeText={setQuestion}
            placeholder="Ask about spending, savings, or budgets..."
            placeholderTextColor={palette.hint}
            style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
          />
          <Button title="Ask" onPress={handleAsk} loading={busy} />
        </View>
      </Panel>

      {answer ? (
        <Panel label="Answer">
          <Text style={[styles.answer, { color: palette.foreground }]}>{answer}</Text>
        </Panel>
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 10 },
  input: {
    ...TYPE_SCALE.body,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  answer: { ...TYPE_SCALE.body },
})
