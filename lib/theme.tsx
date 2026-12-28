import { createContext, useContext, useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import { getSetting, setSetting } from './db';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const colors = {
  light: {
    background: '#FFFFFF',
    surface: '#F8F9FA',
    card: '#FFFFFF',
    text: '#212529',
    muted: '#6C757D',
    border: '#E9ECEF',
    primary: '#E63946',
    primaryText: '#FFFFFF',
    primarySoft: '#FCE9EB',
    destructive: '#DC2626',
    success: '#1B7A3D',
    gainSoft: '#E8F5EC',
    premium: '#B45309',
    premiumSoft: '#FEF3C7',
    premiumBorder: '#E7B94C',
  },
  dark: {
    background: '#0F172A',
    surface: '#192134',
    card: '#1E293B',
    text: '#F1F5F9',
    muted: '#94A3B8',
    border: 'rgba(255,255,255,0.08)',
    primary: '#E63946',
    primaryText: '#FFFFFF',
    primarySoft: 'rgba(230,57,70,0.18)',
    destructive: '#DC2626',
    success: '#4ADE80',
    gainSoft: 'rgba(74,222,128,0.12)',
    premium: '#F6C453',
    premiumSoft: 'rgba(246,196,83,0.13)',
    premiumBorder: 'rgba(246,196,83,0.38)',
  },
};

type ThemeContextValue = {
  preference: ThemePreference;
  theme: ResolvedTheme;
  colors: typeof colors.light;
  setPreference: (p: ThemePreference) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const system = useColorScheme();
  const [preference, setPreferenceState] = useState<ThemePreference>('system');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    getSetting('theme')
      .then((v) => {
        if (v === 'light' || v === 'dark' || v === 'system') setPreferenceState(v);
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  const theme: ResolvedTheme =
    preference === 'system' ? (system === 'dark' ? 'dark' : 'light') : preference;

  const setPreference = (p: ThemePreference) => {
    setPreferenceState(p);
    setSetting('theme', p).catch(() => {});
  };

  const value: ThemeContextValue = {
    preference,
    theme,
    colors: colors[theme],
    setPreference,
  };

  if (!loaded) return null;
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}