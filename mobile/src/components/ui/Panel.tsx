import React from 'react'
import { StyleSheet, Text, View, type ViewStyle } from 'react-native'
import { useTheme } from '../../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../../theme/tokens'

export function Panel({
  label,
  meta,
  action,
  tone,
  flush = false,
  children,
  style,
}: {
  label?: string
  meta?: string
  action?: React.ReactNode
  tone?: 'warn' | 'danger'
  flush?: boolean
  children: React.ReactNode
  style?: ViewStyle
}) {
  const { palette } = useTheme()
  const borderLeftColor = tone === 'danger' ? palette.danger : tone === 'warn' ? palette.warn : palette.border

  return (
    <View
      style={[
        styles.panel,
        {
          backgroundColor: palette.card,
          borderColor: palette.border,
          borderLeftColor,
          borderLeftWidth: tone ? 2 : 1,
        },
        style,
      ]}
    >
      {(label || meta || action) && (
        <View style={[styles.header, { borderBottomColor: palette.border }]}>
          <View style={styles.headerLeft}>
            {label ? <Text style={[styles.label, { color: palette.muted }]}>{label}</Text> : null}
            {meta ? <Text style={[styles.meta, { color: palette.mutedDim }]}>{meta}</Text> : null}
          </View>
          {action ? <View>{action}</View> : null}
        </View>
      )}
      <View style={flush ? undefined : styles.body}>{children}</View>
    </View>
  )
}

const styles = StyleSheet.create({
  panel: {
    borderWidth: 1,
    borderRadius: RADIUS.panel,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.panelPad,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  label: {
    ...TYPE_SCALE.label,
  },
  meta: {
    ...TYPE_SCALE.data,
  },
  body: {
    padding: SPACING.panelPad,
  },
})
