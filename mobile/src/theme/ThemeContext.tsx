import React, { createContext, useContext, useState } from 'react'
import { useColorScheme } from 'react-native'
import { getPalette, type PaletteTokens, type ThemeMode } from './tokens'

interface ThemeContextValue {
  mode: ThemeMode
  palette: PaletteTokens
  zenMode: boolean
  setMode: (mode: ThemeMode) => void
  toggleZenMode: () => void
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'dark',
  palette: getPalette('dark'),
  zenMode: false,
  setMode: () => {},
  toggleZenMode: () => {},
})

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme()
  const [mode, setMode] = useState<ThemeMode>(systemScheme === 'light' ? 'light' : 'dark')
  const [zenMode, setZenMode] = useState(false)

  const palette = getPalette(mode)
  const toggleZenMode = () => setZenMode((z) => !z)

  return (
    <ThemeContext.Provider value={{ mode, palette, zenMode, setMode, toggleZenMode }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  return useContext(ThemeContext)
}
