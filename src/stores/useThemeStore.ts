import { create } from 'zustand'

type Theme = 'dark' | 'light'

type ThemeState = {
  theme: Theme
  toggleTheme: () => void
}

const STORAGE_KEY = 'supporduck-theme'

function initialTheme(): Theme {
  if (typeof window === 'undefined') return 'dark'
  return window.localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark'
}

function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
}

const startingTheme = initialTheme()
applyTheme(startingTheme)

export const useThemeStore = create<ThemeState>((set) => ({
  theme: startingTheme,
  toggleTheme: () => set((state) => {
    const theme: Theme = state.theme === 'dark' ? 'light' : 'dark'
    applyTheme(theme)
    window.localStorage.setItem(STORAGE_KEY, theme)
    return { theme }
  }),
}))
