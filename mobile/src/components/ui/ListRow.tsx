import React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../../theme/ThemeContext'
import { SPACING, TYPE_SCALE } from '../../theme/tokens'

export function ListRow({
  leading,
  title,
  subtitle,
  meta,
  trailing,
  onPress,
  last = false,
}: {
  leading?: React.ReactNode
  title: string
  subtitle?: string
  meta?: string
  trailing?: React.ReactNode
  onPress?: () => void
  last?: boolean
}) {
  const { palette } = useTheme()
  const content = (
    <View
      style={[
        styles.row,
        {
          minHeight: subtitle ? SPACING.rowSubMinHeight : SPACING.rowMinHeight,
          borderBottomColor: palette.border,
          borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
        },
      ]}
    >
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.center}>
        <Text numberOfLines={2} style={[styles.title, { color: palette.foreground }]}>
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={2} style={[styles.subtitle, { color: palette.muted }]}>
            {subtitle}
          </Text>
        ) : null}
        {meta ? (
          <Text numberOfLines={1} style={[styles.meta, { color: palette.mutedDim }]}>
            {meta}
          </Text>
        ) : null}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  )

  if (!onPress) return content

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        pressed && { backgroundColor: palette.surface2, transform: [{ scale: 0.99 }] },
      ]}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.panelPad,
    paddingVertical: 10,
    gap: 10,
  },
  leading: {
    flexShrink: 0,
  },
  center: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    ...TYPE_SCALE.body,
  },
  subtitle: {
    ...TYPE_SCALE.bodySm,
    marginTop: 2,
  },
  meta: {
    ...TYPE_SCALE.data,
    marginTop: 2,
  },
  trailing: {
    flexShrink: 0,
    alignItems: 'flex-end',
  },
})
