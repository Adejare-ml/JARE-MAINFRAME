/**
 * Exact design tokens mirrored from ../src/index.css and ../docs/design-system.md.
 * Solid hex only (never alpha), zero shadows/gradients/blur, zero emoji.
 */

export type ThemeMode = 'dark' | 'light' | 'oled'

export interface PaletteTokens {
  mode: ThemeMode
  background: string
  card: string
  surface2: string
  foreground: string
  muted: string
  mutedDim: string
  hint: string
  border: string
  borderStrong: string
  accent: string
  onAccent: string
  warn: string
  danger: string
}

export const DARK_PALETTE: PaletteTokens = {
  mode: 'dark',
  background: '#0b0c0d',
  card: '#131517',
  surface2: '#1c1f22',
  foreground: '#ecece8',
  muted: '#a6aab0',
  mutedDim: '#93979d',
  hint: '#8b8f95',
  border: '#696e74',
  borderStrong: '#8b8f95',
  accent: '#22c55e',
  onAccent: '#05140b',
  warn: '#f0a93b',
  danger: '#f87171',
}

export const OLED_PALETTE: PaletteTokens = {
  ...DARK_PALETTE,
  mode: 'oled',
  background: '#000000',
}

export const LIGHT_PALETTE: PaletteTokens = {
  mode: 'light',
  background: '#f1f2f0',
  card: '#ffffff',
  surface2: '#e6e8e5',
  foreground: '#15171a',
  muted: '#474c53',
  mutedDim: '#51565d',
  hint: '#595e65',
  border: '#7f848b',
  borderStrong: '#595e65',
  accent: '#166534',
  onAccent: '#ffffff',
  warn: '#8a4700',
  danger: '#b42318',
}

export function getPalette(mode: ThemeMode): PaletteTokens {
  if (mode === 'light') return LIGHT_PALETTE
  if (mode === 'oled') return OLED_PALETTE
  return DARK_PALETTE
}

export const RADIUS = {
  panel: 6,
  control: 6,
  chip: 4,
  sheet: 10,
  full: 9999,
} as const

export const SPACING = {
  gutter: 16,
  gap: 12,
  panelPad: 12,
  rowMinHeight: 48,
  rowSubMinHeight: 56,
  targetSize: 48,
} as const

export const TYPE_SCALE = {
  display: { fontSize: 32, lineHeight: 36, fontWeight: '600' as const, letterSpacing: -0.6 },
  figure: { fontSize: 22, lineHeight: 28, fontWeight: '600' as const, letterSpacing: -0.2 },
  title: { fontSize: 18, lineHeight: 24, fontWeight: '600' as const, letterSpacing: -0.15 },
  heading: { fontSize: 15, lineHeight: 20, fontWeight: '600' as const },
  body: { fontSize: 15, lineHeight: 22, fontWeight: '400' as const },
  bodySm: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
  label: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500' as const,
    letterSpacing: 0.72,
    textTransform: 'uppercase' as const,
  },
  data: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
} as const
