import React, { createContext, useContext, useEffect, useState } from 'react';
import api from '../lib/api';
import type { Theme } from '../lib/types';

const defaultTheme: Theme = {
  primary: '#e60023',
  accent: '#ff6f00',
  headerFrom: '#1a0b2e',
  headerTo: '#2b1055',
  appName: 'UDP PLATFORM',
  tenant: 'airtel',
};

interface Ctx {
  theme: Theme;
  setTheme: (t: Theme) => Promise<void>;
  reload: () => Promise<void>;
}

const ThemeCtx = createContext<Ctx | undefined>(undefined);

function applyCssVars(theme: Theme) {
  const root = document.documentElement;
  root.style.setProperty('--brand-primary', theme.primary);
  root.style.setProperty('--brand-accent', theme.accent);
  root.style.setProperty('--brand-header-from', theme.headerFrom);
  root.style.setProperty('--brand-header-to', theme.headerTo);
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<Theme>(defaultTheme);

  const load = async () => {
    try {
      const r = await api.get('/settings/theme');
      const merged = { ...defaultTheme, ...(r.data || {}) };
      setThemeState(merged);
      applyCssVars(merged);
    } catch {
      applyCssVars(defaultTheme);
    }
  };

  useEffect(() => {
    if (localStorage.getItem('udp_token')) load();
    else applyCssVars(defaultTheme);
  }, []);

  const setTheme = async (t: Theme) => {
    const r = await api.put('/settings/theme', t);
    const merged = { ...defaultTheme, ...(r.data || t) };
    setThemeState(merged);
    applyCssVars(merged);
  };

  return <ThemeCtx.Provider value={{ theme, setTheme, reload: load }}>{children}</ThemeCtx.Provider>;
};

export function useTheme() {
  const ctx = useContext(ThemeCtx);
  if (!ctx) throw new Error('useTheme must be within ThemeProvider');
  return ctx;
}
