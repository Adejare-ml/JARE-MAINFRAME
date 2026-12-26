import React, { useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Button } from '../components/ui/Button'
import { Panel } from '../components/ui/Panel'
import { promptBiometricUnlock } from '../lib/biometrics'

export function LoginScreen() {
  const { palette } = useTheme()
  const { signIn, enterPreviewMode, biometricLocked, setBiometricLocked, data } = useApp()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const handleSignIn = async () => {
    if (!email.trim() || !password) {
      setError('Enter your email and password.')
      return
    }
    setBusy(true)
    setError(null)
    const res = await signIn(email, password)
    setBusy(false)
    if (!res.ok) setError(res.error || 'Could not sign in.')
  }

  const handleBiometricUnlock = async () => {
    const ok = await promptBiometricUnlock('Unlock cached Jare Mainframe snapshot')
    if (ok) {
      setBiometricLocked(false)
    } else {
      setError('Biometric authentication failed or is unavailable on this device. Sign in with password instead.')
    }
  }

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.background }]}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
          <View style={styles.brand}>
            <Text style={[styles.brandLabel, { color: palette.accent }]}>JARE MAINFRAME</Text>
            <Text style={[styles.brandTitle, { color: palette.foreground }]}>
              {biometricLocked ? 'App Locked' : 'Sign in to Mainframe'}
            </Text>
            <Text style={[styles.brandSub, { color: palette.muted }]}>
              Personal finance and meal tracker with instant offline entry.
            </Text>
          </View>

          {biometricLocked && data.wallets.length > 0 ? (
            <Panel label="Quick Unlock">
              <View style={styles.stack}>
                <Text style={[styles.note, { color: palette.muted }]}>
                  Saved account snapshot ready ({data.wallets.length} wallets).
                </Text>
                <Button title="Unlock with Biometrics" onPress={handleBiometricUnlock} />
              </View>
            </Panel>
          ) : null}

          <Panel label="Account Sign In">
            <View style={styles.stack}>
              <Text style={[styles.label, { color: palette.muted }]}>Email</Text>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="owner@domain.com"
                placeholderTextColor={palette.hint}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
              />
              <Text style={[styles.label, { color: palette.muted }]}>Password</Text>
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder="Password"
                placeholderTextColor={palette.hint}
                secureTextEntry
                style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
              />
              {error ? <Text style={[styles.error, { color: palette.danger }]}>{error}</Text> : null}
              <Button title="Sign In" onPress={handleSignIn} loading={busy} />
              <Button title="Try Demo Mode (Offline)" variant="secondary" onPress={enterPreviewMode} />
            </View>
          </Panel>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  inner: { flexGrow: 1, justifyContent: 'center', padding: SPACING.gutter, gap: 16 },
  brand: { gap: 4 },
  brandLabel: { ...TYPE_SCALE.label },
  brandTitle: { ...TYPE_SCALE.display, fontSize: 26, lineHeight: 32 },
  brandSub: { ...TYPE_SCALE.bodySm },
  stack: { gap: 10 },
  label: { ...TYPE_SCALE.label },
  note: { ...TYPE_SCALE.bodySm },
  input: {
    ...TYPE_SCALE.body,
    minHeight: SPACING.targetSize,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  error: { ...TYPE_SCALE.bodySm, fontWeight: '600' },
})
