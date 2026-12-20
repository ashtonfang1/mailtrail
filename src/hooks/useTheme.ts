import { useCallback, useEffect, useState } from 'react';

export type ThemeKey = 'dusk' | 'daylight' | 'orchard';

export interface ThemeOption {
  key: ThemeKey;
  label: string;
  swatch: [string, string, string];
}

export const THEMES: ThemeOption[] = [
  { key: 'dusk', label: 'Dusk', swatch: ['#17131f', '#f4eee6', '#ff8a3d'] },
  { key: 'daylight', label: 'Daylight', swatch: ['#f4f6fb', '#141a2b', '#2b52e8'] },
  { key: 'orchard', label: 'Orchard', swatch: ['#eef3e8', '#1c2a17', '#c63b1f'] }
];

const STORAGE_KEY = 'mailtrail-theme';

function readInitialTheme(): ThemeKey {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'dusk' || stored === 'daylight' || stored === 'orchard') return stored;
  } catch {
    // Local storage can be blocked. Fall back to the default theme.
  }
  return 'dusk';
}

export function useTheme() {
  const [theme, setTheme] = useState<ThemeKey>(readInitialTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures.
    }
  }, [theme]);

  const chooseTheme = useCallback((next: ThemeKey) => setTheme(next), []);

  return { theme, chooseTheme };
}
