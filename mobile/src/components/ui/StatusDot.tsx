import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../../theme/ThemeContext'
import { TYPE_SCALE } from '../../theme/tokens'

export function StatusDot({
  status,
  label,
}: {
  status: 'ok' | 'attention' | 'failing' | 'stale' | 'offline' | 'accent' | 'warn' | 'danger' | 'muted'
  label: string
}) {
  const { palette } = useTheme()
  const color =
    status === 'ok' || status === 'accent'
      ? palette.accent
      : status === 'attention' || status === 'warn' || status === 'stale'
        ? palette.warn
        : status === 'failing' || status === 'danger'
          ? palette.danger
          : palette.muted

  return (
    <View style={styles.wrap}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.label, { color: palette.muted }]}>{label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 9999,
  },
  label: {
    ...TYPE_SCALE.data,
  },
})
