import React, { useEffect, useState } from 'react'
import { AccessibilityInfo, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { allCategories } from '@jare/core/categories.js'
import { validateTransfer } from '@jare/core/transfers.js'
import { useApp } from '../../context/AppContext'
import { useTheme } from '../../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../../theme/tokens'
import { Button } from './Button'
import { Segmented } from './Segmented'
import { ListRow } from './ListRow'
import { Money } from './Money'

export function QuickLogSheet() {
  const { palette } = useTheme()
  const insets = useSafeAreaInsets()
  const { data, quickLogOpen, quickLogPreset, closeQuickLog, queueManualTransaction, queueWalletTransfer } = useApp()
  const [reduceMotion, setReduceMotion] = useState(false)

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion).catch(() => {})
  }, [])

  const [mode, setMode] = useState<'debit' | 'credit' | 'transfer'>('debit')
  const [amount, setAmount] = useState('')
  const [walletId, setWalletId] = useState('')
  const [toWalletId, setToWalletId] = useState('')
  const [category, setCategory] = useState('Feeding / Groceries')
  const [wantOrNeed, setWantOrNeed] = useState<'need' | 'want'>('need')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!quickLogOpen) return
    const first = data.wallets[0]?.id || ''
    const second = data.wallets[1]?.id || first
    setWalletId(first)
    setToWalletId(second)
    if (quickLogPreset?.debt) {
      setMode('debit')
      setCategory('Loan Repayment')
      setNote(`Payment: ${quickLogPreset.debt.name}`)
    } else {
      setNote('')
    }
    setAmount('')
    setError(null)
  }, [quickLogOpen, quickLogPreset, data.wallets])

  const categories = allCategories()

  const submit = async () => {
    const num = Number.parseFloat(amount.replace(/,/g, ''))
    if (!Number.isFinite(num) || num <= 0) {
      setError('Enter an amount greater than 0.')
      return
    }
    if (!walletId) {
      setError('Choose a wallet first.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (mode === 'transfer') {
        const fromWallet = data.wallets.find((w) => w.id === walletId)
        const toWallet = data.wallets.find((w) => w.id === toWalletId)
        const check = validateTransfer({ from: fromWallet, to: toWallet, amount: num })
        if (!check.ok) {
          setError(check.error || 'Choose two different wallets.')
          setSaving(false)
          return
        }
        await queueWalletTransfer({ fromWalletId: walletId, toWalletId, amount: num, note })
      } else {
        await queueManualTransaction({
          walletId,
          type: mode,
          amount: num,
          category,
          note,
          wantOrNeed: mode === 'debit' ? wantOrNeed : null,
          debtId: quickLogPreset?.debt?.id ?? null,
        })
      }
      closeQuickLog()
    } catch (err) {
      setError((err as Error)?.message || 'Could not queue entry.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal visible={quickLogOpen} animationType={reduceMotion ? 'fade' : 'slide'} transparent onRequestClose={closeQuickLog}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable style={StyleSheet.absoluteFill} onPress={closeQuickLog} accessibilityLabel="Dismiss Quick Log" />
        <View style={[styles.sheet, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View style={styles.handle} />
          <View style={[styles.head, { borderBottomColor: palette.border }]}>
            <Text style={[styles.title, { color: palette.foreground }]}>Quick Log</Text>
            <Button title="Close" variant="ghost" size="sm" onPress={closeQuickLog} />
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.body, { paddingBottom: Math.max(28, insets.bottom + 16) }]}>
            <Segmented
              value={mode}
              onChange={setMode}
              options={[
                { value: 'debit', label: 'Expense' },
                { value: 'credit', label: 'Income' },
                { value: 'transfer', label: 'Transfer' },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: palette.muted }]}>Amount (NGN)</Text>
            <TextInput
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              placeholderTextColor={palette.hint}
              keyboardType="decimal-pad"
              style={[
                styles.amountInput,
                { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.borderStrong },
              ]}
            />

            <Text style={[styles.fieldLabel, { color: palette.muted }]}>
              {mode === 'transfer' ? 'From Wallet' : 'Wallet'}
            </Text>
            <View style={[styles.box, { borderColor: palette.border }]}>
              {data.wallets.map((w, idx) => (
                <ListRow
                  key={w.id}
                  title={w.name}
                  subtitle={w.id === walletId ? 'Selected' : w.type}
                  trailing={<Money amount={Number(w.balance || 0)} />}
                  onPress={() => setWalletId(w.id)}
                  last={idx === data.wallets.length - 1}
                />
              ))}
              {data.wallets.length === 0 ? (
                <Text style={[styles.empty, { color: palette.muted }]}>No wallets cached yet.</Text>
              ) : null}
            </View>

            {mode === 'transfer' ? (
              <>
                <Text style={[styles.fieldLabel, { color: palette.muted }]}>To Wallet</Text>
                <View style={[styles.box, { borderColor: palette.border }]}>
                  {data.wallets.map((w, idx) => (
                    <ListRow
                      key={w.id}
                      title={w.name}
                      subtitle={w.id === toWalletId ? 'Selected destination' : w.type}
                      trailing={<Money amount={Number(w.balance || 0)} />}
                      onPress={() => setToWalletId(w.id)}
                      last={idx === data.wallets.length - 1}
                    />
                  ))}
                </View>
              </>
            ) : (
              <>
                <Text style={[styles.fieldLabel, { color: palette.muted }]}>Category</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  {categories.slice(0, 14).map((c: string) => {
                    const active = c === category
                    return (
                      <Button
                        key={c}
                        title={c}
                        variant={active ? 'primary' : 'secondary'}
                        size="sm"
                        onPress={() => setCategory(c)}
                      />
                    )
                  })}
                </ScrollView>
              </>
            )}

            {mode === 'debit' ? (
              <>
                <Text style={[styles.fieldLabel, { color: palette.muted }]}>Priority</Text>
                <Segmented
                  value={wantOrNeed}
                  onChange={setWantOrNeed}
                  options={[
                    { value: 'need', label: 'Need' },
                    { value: 'want', label: 'Want' },
                  ]}
                />
              </>
            ) : null}

            <Text style={[styles.fieldLabel, { color: palette.muted }]}>Note</Text>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Payee or short memo"
              placeholderTextColor={palette.hint}
              style={[
                styles.input,
                { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border },
              ]}
            />

            {error ? <Text style={[styles.error, { color: palette.danger }]}>{error}</Text> : null}

            <Button
              title={mode === 'transfer' ? 'Save Transfer' : 'Save Entry'}
              onPress={submit}
              loading={saving}
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  sheet: {
    maxHeight: '90%',
    borderTopLeftRadius: RADIUS.sheet,
    borderTopRightRadius: RADIUS.sheet,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 9999,
    backgroundColor: '#696e74',
    alignSelf: 'center',
    marginTop: 10,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.gutter,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  title: {
    ...TYPE_SCALE.title,
  },
  body: {
    padding: SPACING.gutter,
    gap: 12,
    paddingBottom: 36,
  },
  fieldLabel: {
    ...TYPE_SCALE.label,
    marginTop: 4,
  },
  amountInput: {
    ...TYPE_SCALE.display,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: RADIUS.control,
    borderWidth: 1,
  },
  input: {
    ...TYPE_SCALE.body,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: RADIUS.control,
    borderWidth: 1,
  },
  box: {
    borderWidth: 1,
    borderRadius: RADIUS.panel,
    overflow: 'hidden',
  },
  chips: {
    gap: 8,
  },
  empty: {
    ...TYPE_SCALE.bodySm,
    padding: 12,
  },
  error: {
    ...TYPE_SCALE.bodySm,
    fontWeight: '600',
  },
})
