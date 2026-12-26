import React, { useState } from 'react'
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import * as Notifications from 'expo-notifications'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Button } from '../components/ui/Button'
import { Segmented } from '../components/ui/Segmented'
import { ListRow } from '../components/ui/ListRow'
import { StatusDot } from '../components/ui/StatusDot'
import { dispatchGitHubWorkflow, fetchGitHubSystemStatus } from '../lib/broker'
import { getSupabase, isSupabaseConfigured } from '../lib/supabase'
import { prefSet } from '../lib/sqlite'

export function SettingsScreen() {
  const { palette, mode, setMode, zenMode, toggleZenMode } = useTheme()
  const {
    session,
    previewMode,
    biometricEnabled,
    setBiometricEnabled,
    outboxRows,
    flushOutbox,
    queueSmsAlert,
    schemaBanner,
    signOut,
  } = useApp()

  const [showAdvanced, setShowAdvanced] = useState(false)
  const [smsSample, setSmsSample] = useState('')
  const [smsStatus, setSmsStatus] = useState<string | null>(null)
  const [pushStatus, setPushStatus] = useState<string | null>(null)
  const [ghStatus, setGhStatus] = useState<string | null>(null)
  const [ghRuns, setGhRuns] = useState<any[]>([])
  const [busy, setBusy] = useState(false)

  const handleThemeChange = async (next: 'dark' | 'light' | 'oled') => {
    setMode(next)
    await prefSet('theme_mode', next)
  }

  const registerMobilePush = async () => {
    if (!isSupabaseConfigured || !session?.user?.id) {
      setPushStatus('Sign in first to register this device.')
      return
    }
    try {
      const { status } = await Notifications.requestPermissionsAsync()
      if (status !== 'granted') {
        setPushStatus('Notification permission denied.')
        return
      }
      const tokenObj = await Notifications.getDevicePushTokenAsync()
      const channel = Platform.OS === 'ios' ? 'apns' : 'fcm'
      const { error } = await getSupabase().from('push_subscriptions').upsert(
        {
          user_id: session.user.id,
          channel,
          device_token: String(tokenObj.data),
          platform: Platform.OS,
          app_version: '1.0.0',
        },
        { onConflict: 'user_id,channel,device_token' },
      )
      setPushStatus(error ? error.message : `Registered ${channel.toUpperCase()} device token.`)
    } catch (err) {
      setPushStatus((err as Error)?.message || 'Push registration failed on emulator/device.')
    }
  }

  const checkGitHub = async () => {
    setBusy(true)
    const res = await fetchGitHubSystemStatus()
    setBusy(false)
    if (res.ok) {
      setGhRuns(res.runs || [])
      setGhStatus(`Loaded ${(res.runs || []).length} workflow run(s).`)
    } else {
      setGhStatus(res.reason || 'Cloudflare Worker Broker unavailable.')
    }
  }

  const runDryReminder = async () => {
    setBusy(true)
    const res = await dispatchGitHubWorkflow('remind.yml', { dry_run: 'true' })
    setBusy(false)
    setGhStatus(res.ok ? 'Dispatched remind.yml (dry_run=true).' : res.reason || 'Dispatch blocked.')
  }

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel label="Appearance & Privacy">
        <View style={styles.stack}>
          <Segmented
            value={mode}
            onChange={handleThemeChange}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'oled', label: 'OLED' },
              { value: 'light', label: 'Light' },
            ]}
          />
          <View style={styles.btnRow}>
            <Button
              title={zenMode ? 'Privacy Mask: On' : 'Privacy Mask: Off'}
              variant="secondary"
              onPress={toggleZenMode}
              style={{ flex: 1 }}
            />
            <Button
              title={biometricEnabled ? 'Biometrics: On' : 'Biometrics: Off'}
              variant="secondary"
              onPress={() => setBiometricEnabled(!biometricEnabled)}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      </Panel>

      <Panel label="Bank Alert Parser">
        <View style={styles.stack}>
          <TextInput
            value={smsSample}
            onChangeText={setSmsSample}
            placeholder="Paste bank SMS or transfer alert to log..."
            placeholderTextColor={palette.hint}
            multiline
            style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
          />
          <Button
            title="Parse & Log Bank Alert"
            variant="secondary"
            onPress={async () => {
              if (!smsSample.trim()) return
              await queueSmsAlert(smsSample.trim(), 'mobile_manual')
              setSmsSample('')
              setSmsStatus(previewMode ? 'Demo mode: sign in to sync alerts.' : 'Queued alert for ingestion.')
            }}
          />
          {smsStatus ? <Text style={[styles.note, { color: palette.muted }]}>{smsStatus}</Text> : null}
        </View>
      </Panel>

      <Panel label="Account">
        <View style={styles.stack}>
          <Text style={[styles.note, { color: palette.muted }]}>
            {session?.user?.email || (previewMode ? 'Demo Mode (offline sample data)' : 'Not signed in')}
          </Text>
          <Button title={previewMode ? 'Exit Demo Mode' : 'Sign Out'} variant="danger" onPress={signOut} />
        </View>
      </Panel>

      <Panel
        label="Developer & Sync Tools"
        meta={`${outboxRows.length} queued`}
        action={
          <Button
            title={showAdvanced ? 'Hide' : 'Show'}
            variant="secondary"
            size="sm"
            onPress={() => setShowAdvanced((s) => !s)}
          />
        }
      >
        <Text style={[styles.note, { color: palette.muted }]}>
          Push tokens, offline sync queue inspection, and GitHub workflow controls.
        </Text>
      </Panel>

      {showAdvanced ? (
        <>
          <Panel label="Push Notifications">
            <View style={styles.stack}>
              <Button title="Register Device (FCM)" variant="secondary" onPress={registerMobilePush} />
              {pushStatus ? <Text style={[styles.note, { color: palette.muted }]}>{pushStatus}</Text> : null}
            </View>
          </Panel>

          <Panel
            label="Offline Sync Outbox"
            meta={`${outboxRows.length} item(s)`}
            action={<Button title="Flush" variant="secondary" size="sm" onPress={flushOutbox} />}
            flush
          >
            {outboxRows.slice(0, 10).map((row, idx) => (
              <ListRow
                key={row.id}
                title={row.op_type}
                subtitle={row.last_error || `Retries: ${row.retry_count}`}
                trailing={
                  <StatusDot
                    status={row.status === 'synced' ? 'ok' : row.status === 'failed_perm' ? 'danger' : 'warn'}
                    label={row.status}
                  />
                }
                last={idx === Math.min(outboxRows.length, 10) - 1}
              />
            ))}
            {outboxRows.length === 0 ? (
              <Text style={[styles.empty, { color: palette.muted }]}>Outbox queue is empty.</Text>
            ) : null}
          </Panel>

          <Panel label="System Health & GitHub Actions">
            <View style={styles.stack}>
              {schemaBanner ? <Text style={[styles.note, { color: palette.warn }]}>{schemaBanner}</Text> : null}
              <View style={styles.btnRow}>
                <Button title="Fetch CI Status" variant="secondary" onPress={checkGitHub} loading={busy} style={{ flex: 1 }} />
                <Button title="Test Remind" variant="secondary" onPress={runDryReminder} style={{ flex: 1 }} />
              </View>
              {ghStatus ? <Text style={[styles.note, { color: palette.muted }]}>{ghStatus}</Text> : null}
              {ghRuns.slice(0, 5).map((r, idx) => (
                <ListRow
                  key={r.id}
                  title={r.name}
                  subtitle={r.updated_at}
                  trailing={<StatusDot status={r.conclusion === 'success' ? 'ok' : 'warn'} label={r.conclusion || r.status} />}
                  last={idx === Math.min(ghRuns.length, 5) - 1}
                />
              ))}
            </View>
          </Panel>
        </>
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  stack: { gap: 10 },
  btnRow: { flexDirection: 'row', gap: 8 },
  input: {
    ...TYPE_SCALE.body,
    minHeight: 72,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
    textAlignVertical: 'top',
  },
  note: { ...TYPE_SCALE.bodySm },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
