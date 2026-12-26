import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { formatNairaWhole, formatNairaCompact, formatNairaSigned } from '@jare/core/formatters.js'
import { useTheme } from '../../theme/ThemeContext'
import { TYPE_SCALE } from '../../theme/tokens'

/**
 * Hero readout enforcing the Naira overflow rule from docs/design-system.md:
 * never wraps, truncates, or scrolls; steps down font size or compacts at >= ₦1B.
 */
export function Readout({
  value,
  kind = 'naira',
  label,
  unit = '',
  size = 'display',
  tone = 'default',
  sub,
  whole = false,
}: {
  value: number
  kind?: 'naira' | 'number' | 'percent'
  label?: string
  unit?: string
  size?: 'display' | 'figure'
  tone?: 'default' | 'accent' | 'warn' | 'danger'
  sub?: string
  whole?: boolean
}) {
  const { palette, zenMode } = useTheme()
  const n = Number(value) || 0

  let displayStr = ''
  if (kind === 'naira') {
    if (zenMode) {
      displayStr = '₦••••••'
    } else if (Math.abs(n) >= 1_000_000_000) {
      displayStr = formatNairaCompact(n)
    } else if (size === 'display' || whole || Math.abs(n) >= 100_000) {
      displayStr = formatNairaWhole(n)
    } else {
      displayStr = formatNairaSigned(n, { kobo: true })
    }
  } else if (kind === 'percent') {
    displayStr = `${Math.round(n)}%`
  } else {
    displayStr = `${n.toLocaleString('en-NG')}${unit ? ` ${unit}` : ''}`
  }

  let fontSize = size === 'display' ? 32 : 22
  if (size === 'display') {
    if (displayStr.length >= 15) fontSize = 22
    else if (displayStr.length >= 12) fontSize = 26
  } else if (displayStr.length > 10) {
    fontSize = 18
  }

  const color =
    tone === 'accent'
      ? palette.accent
      : tone === 'warn'
        ? palette.warn
        : tone === 'danger'
          ? palette.danger
          : palette.foreground

  return (
    <View>
      {label ? <Text style={[styles.label, { color: palette.muted }]}>{label}</Text> : null}
      <Text
        style={[
          styles.figure,
          {
            fontSize,
            lineHeight: Math.round(fontSize * 1.18),
            color,
          },
        ]}
      >
        {displayStr}
      </Text>
      {sub ? <Text style={[styles.sub, { color: palette.muted }]}>{sub}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  label: {
    ...TYPE_SCALE.label,
    marginBottom: 4,
  },
  figure: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.4,
  },
  sub: {
    ...TYPE_SCALE.bodySm,
    marginTop: 4,
  },
})
