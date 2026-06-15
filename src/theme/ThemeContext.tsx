import React, { createContext, useContext, useState, useEffect } from 'react';
import { Appearance, useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DarkThemeColors, LightThemeColors, ThemeColorsType, Theme } from './colors';

type ThemeMode = 'light' | 'dark' | 'system';

interface ThemeContextProps {
  colors: ThemeColorsType;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => Promise<void>;
  isDark: boolean;
  typography: typeof Theme.typography;
  glassmorphism: (isDark: boolean) => any;
  glowShadow: (color: string) => any;
}

const ThemeContext = createContext<ThemeContextProps | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [themeMode, setThemeModeState] = useState<ThemeMode>('system');
  const systemColorScheme = useColorScheme(); // 'light' or 'dark'

  // Load saved theme on mount
  useEffect(() => {
    AsyncStorage.getItem('naptrip_theme_mode')
      .then((savedMode) => {
        if (savedMode === 'light' || savedMode === 'dark' || savedMode === 'system') {
          setThemeModeState(savedMode);
        }
      })
      .catch((e) => console.warn('Failed to load theme preference:', e));
  }, []);

  const setThemeMode = async (mode: ThemeMode) => {
    setThemeModeState(mode);
    try {
      await AsyncStorage.setItem('naptrip_theme_mode', mode);
    } catch (e) {
      console.warn('Failed to save theme preference:', e);
    }
  };

  // Determine active color scheme
  const isDark = themeMode === 'system' 
    ? systemColorScheme === 'dark' 
    : themeMode === 'dark';

  const colors = isDark ? DarkThemeColors : LightThemeColors;

  return (
    <ThemeContext.Provider value={{
      colors,
      themeMode,
      setThemeMode,
      isDark,
      typography: Theme.typography,
      glassmorphism: Theme.glassmorphism,
      glowShadow: Theme.glowShadow,
    }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
