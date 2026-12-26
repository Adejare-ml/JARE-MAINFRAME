import React, { useState } from 'react'
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { dayTotals, remaining, slotForHour, localHour, SLOT_LABELS } from '@jare/core/diet/totals.js'
import { mealVerdict } from '@jare/core/diet/verdict.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Segmented } from '../components/ui/Segmented'
import { ListRow } from '../components/ui/ListRow'
import { Button } from '../components/ui/Button'
import { Readout } from '../components/ui/Readout'
import { StatusDot } from '../components/ui/StatusDot'
import { callDietCoach, callDietParse } from '../lib/broker'

type DietTab = 'today' | 'sheet' | 'weight' | 'library' | 'settings'

export function DietScreen() {
  const { palette } = useTheme()
  const { data, today, queueSavedMealLog, queueWeightLog } = useApp()
  const [tab, setTab] = useState<DietTab>('today')
  const [describeText, setDescribeText] = useState('')
  const [coachReply, setCoachReply] = useState<string | null>(null)
  const [weightInput, setWeightInput] = useState('')
  const [cameraOpen, setCameraOpen] = useState(false)
  const [permission, requestPermission] = useCameraPermissions()
  const [busy, setBusy] = useState(false)

  const todayLogs = data.mealLogs.filter((m) => m.eaten_on === today)
  const totals = dayTotals(todayLogs)
  const left = remaining(totals, data.dietSettings)
  const currentSlot = slotForHour(localHour())

  const handleDescribe = async () => {
    if (!describeText.trim()) return
    setBusy(true)
    const res = await callDietParse(describeText.trim())
    setBusy(false)
    if (res.ok) {
      setDescribeText('')
      setCoachReply('Parsed meal sent to review.')
    } else {
      setCoachReply(res.reason || 'Could not parse note.')
    }
  }

  const handleCoachNext = async () => {
    setBusy(true)
    const res = await callDietCoach({ action: 'next', slot: currentSlot, totals, settings: data.dietSettings })
    setBusy(false)
    if (res.ok && res.data) {
      setCoachReply(String((res.data as any).recommendation || (res.data as any).reason || 'Check protein target for your next meal.'))
    } else {
      const localV = mealVerdict({ settings: data.dietSettings, slot: currentSlot, meal: { kcal: 0, protein_g: 0 }, earlier: todayLogs })
      setCoachReply(localV?.reason || res.reason || 'Offline: choose a high-protein meal for your remaining kcal.')
    }
  }

  const handleOpenCamera = async () => {
    if (!permission?.granted) {
      const granted = await requestPermission()
      if (!granted.granted) return
    }
    setCameraOpen((c) => !c)
  }

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'today', label: 'Today' },
          { value: 'sheet', label: 'Sheet' },
          { value: 'weight', label: 'Weight' },
          { value: 'library', label: 'Library' },
          { value: 'settings', label: 'Settings' },
        ]}
      />

      {tab === 'today' ? (
        <>
          <Panel
            label="Daily Intake"
            meta={SLOT_LABELS[currentSlot]}
            action={<Button title={cameraOpen ? 'Close Cam' : 'Photo'} variant="secondary" size="sm" onPress={handleOpenCamera} />}
          >
            <Readout
              value={Math.round(totals.kcal)}
              kind="number"
              unit="kcal"
              size="display"
              sub={
                left?.kcal_left != null
                  ? `${Math.round(left.kcal_left)} kcal remaining · ${Math.round(totals.protein_g)} g protein`
                  : `${Math.round(totals.protein_g)} g protein · ${Math.round(totals.carbs_g)} g carbs`
              }
            />
          </Panel>

          {cameraOpen ? (
            <Panel label="Meal Camera">
              <View style={styles.camBox}>
                <CameraView style={styles.cam} facing="back" />
              </View>
            </Panel>
          ) : null}

          <Panel label="Log by Voice or Text">
            <View style={styles.stack}>
              <TextInput
                value={describeText}
                onChangeText={setDescribeText}
                placeholder="e.g. 2 boiled eggs and 200g yam"
                placeholderTextColor={palette.hint}
                style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
              />
              <View style={styles.btnRow}>
                <Button title="Parse Meal" onPress={handleDescribe} loading={busy} style={{ flex: 1 }} />
                <Button title="What Next?" variant="secondary" onPress={handleCoachNext} style={{ flex: 1 }} />
              </View>
              {coachReply ? <Text style={[styles.note, { color: palette.accent }]}>{coachReply}</Text> : null}
            </View>
          </Panel>

          <Panel label="Meals Logged Today" meta={`${todayLogs.length}`} flush>
            {todayLogs.map((m, idx) => (
              <ListRow
                key={m.id || idx}
                title={m.label || m.slot}
                subtitle={`${Math.round(m.kcal || 0)} kcal · ${Math.round(m.protein_g || 0)} g protein`}
                trailing={<StatusDot status={m.source === 'photo' ? 'accent' : 'ok'} label={m.slot} />}
                last={idx === todayLogs.length - 1}
              />
            ))}
            {todayLogs.length === 0 ? (
              <Text style={[styles.empty, { color: palette.muted }]}>No meals logged yet today.</Text>
            ) : null}
          </Panel>
        </>
      ) : null}

      {tab === 'sheet' ? (
        <Panel label="Recent Meal Sheet" meta={`${data.mealLogs.length} entries`} flush>
          {data.mealLogs.slice(0, 30).map((m, idx) => (
            <ListRow
              key={m.id || idx}
              title={`${m.eaten_on} · ${m.label || m.slot}`}
              subtitle={`${Math.round(m.kcal || 0)} kcal · P ${Math.round(m.protein_g || 0)}g / C ${Math.round(m.carbs_g || 0)}g / F ${Math.round(m.fat_g || 0)}g`}
              last={idx === Math.min(data.mealLogs.length, 30) - 1}
            />
          ))}
        </Panel>
      ) : null}

      {tab === 'weight' ? (
        <>
          <Panel label="Log Today's Weight">
            <View style={styles.btnRow}>
              <TextInput
                value={weightInput}
                onChangeText={setWeightInput}
                placeholder="kg (e.g. 74.5)"
                placeholderTextColor={palette.hint}
                keyboardType="decimal-pad"
                style={[styles.input, { flex: 1, color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
              />
              <Button
                title="Save"
                onPress={async () => {
                  const kg = Number.parseFloat(weightInput)
                  if (Number.isFinite(kg) && kg > 20) {
                    await queueWeightLog(kg)
                    setWeightInput('')
                  }
                }}
              />
            </View>
          </Panel>
          <Panel label="Weight History" flush>
            {data.weightLogs.map((w, idx) => (
              <ListRow
                key={`${w.logged_at}-${idx}`}
                title={`${w.weight_kg} kg`}
                subtitle={w.logged_at}
                last={idx === data.weightLogs.length - 1}
              />
            ))}
          </Panel>
        </>
      ) : null}

      {tab === 'library' ? (
        <Panel label="Saved Meals (1-Tap Offline Log)" meta={`${data.savedMeals.length} saved`} flush>
          {data.savedMeals.map((s, idx) => (
            <ListRow
              key={s.id}
              title={s.name}
              subtitle={`${s.items?.length || 0} item(s)`}
              trailing={<Button title="Log" variant="secondary" size="sm" onPress={() => queueSavedMealLog(s, currentSlot)} />}
              last={idx === data.savedMeals.length - 1}
            />
          ))}
        </Panel>
      ) : null}

      {tab === 'settings' ? (
        <Panel label="Diet Targets">
          <Text style={[styles.note, { color: palette.muted }]}>
            Daily kcal target: {data.dietSettings?.kcal_target ?? 'Not set'} · Protein target: {data.dietSettings?.protein_target_g ?? 'Not set'} g
          </Text>
        </Panel>
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  stack: { gap: 10 },
  btnRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: {
    ...TYPE_SCALE.body,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  camBox: { height: 220, borderRadius: RADIUS.control, overflow: 'hidden' },
  cam: { flex: 1 },
  note: { ...TYPE_SCALE.bodySm },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
