import React from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, type ViewStyle } from 'react-native'
import { useTheme } from '../../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../../theme/tokens'

export function Button({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  style,
}: {
  title: string
  onPress: () => void
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'md' | 'sm'
  loading?: boolean
  disabled?: boolean
  style?: ViewStyle
}) {
  const { palette } = useTheme()

  const bg =
    variant === 'primary'
      ? palette.accent
      : variant === 'danger'
        ? palette.danger
        : variant === 'secondary'
          ? palette.surface2
          : 'transparent'

  const fg =
    variant === 'primary' || variant === 'danger'
      ? palette.onAccent
      : palette.foreground

  const borderColor = variant === 'secondary' ? palette.border : 'transparent'

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={title}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: bg,
          borderColor,
          borderWidth: variant === 'secondary' ? 1 : 0,
          minHeight: size === 'sm' ? SPACING.targetSize : SPACING.targetSize,
          opacity: disabled ? 0.45 : pressed ? 0.85 : 1,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} size="small" />
      ) : (
        <Text style={[styles.text, { color: fg }]}>{title}</Text>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  base: {
    borderRadius: RADIUS.control,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    ...TYPE_SCALE.heading,
  },
})
