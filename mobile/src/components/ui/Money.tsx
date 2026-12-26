import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { formatNairaSigned } from '@jare/core/formatters.js'
import { useTheme } from '../../theme/ThemeContext'
import { TYPE_SCALE } from '../../theme/tokens'

export function Money({
  amount,
  kobo = true,
  sign = false,
  tone = 'default',
  style,
}: {
  amount: number
  kobo?: boolean
  sign?: boolean
  tone?: 'default' | 'accent' | 'warn' | 'danger' | 'muted'
  style?: object
}) {
  const { palette, zenMode } = useTheme()
  const color =
    tone === 'accent'
      ? palette.accent
      : tone === 'warn'
        ? palette.warn
        : tone === 'danger'
          ? palette.danger
          : tone === 'muted'
            ? palette.muted
            : palette.foreground

  const formatted = zenMode ? '₦••••' : formatNairaSigned(amount, { kobo, sign })

  return (
    <Text numberOfLines={1} style={[styles.money, { color }, style]}>
      {formatted}
    </Text>
  )
}

const styles = StyleSheet.create({
  money: {
    ...TYPE_SCALE.body,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
})
