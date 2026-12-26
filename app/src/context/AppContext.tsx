import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api } from '@/api/client'
import { DEFAULT_KEYBOARD_COLORS } from '@/components/MechanicalKeyboard/constants'
import {
  KEYBOARD_SWITCH_TYPES,
  KEYBOARD_THEME_NAMES,
  type KeyboardColors,
  type KeyboardSwitchType,
  type KeyboardThemeName,
  type KeyboardThemeSelection,
} from '@/lib/keyboard-types'
import { applyDesktopWindowTheme } from '@/lib/window'
import { translate } from '@/services/i18n'
import { resolveFontStack } from '@/services/fonts'
import { isTauri } from '@/utils'
import type { AppSettings, BackendInfo, ModelStatus, ThemeMode, VoicesResponse } from '@/types'

const SETTINGS_KEY = 'dianwo.settings.v1'

const DEFAULT_SETTINGS: AppSettings = {
  voice: 'af_heart',
  speed: 1,
  theme: 'system',
  soundEnabled: true,
  keyboardTheme: 'ocean',
  keyboardColors: DEFAULT_KEYBOARD_COLORS,
  keyboardSwitch: 'linear',
  keyboardVolume: 0.5,
  successVolume: 0.8,
  failureVolume: 0.8,
  completeVolume: 1,
  fontFamily: '',
  llmBaseUrl: '',
  llmApiKey: '',
  llmModel: '',
  autoCheckUpdates: true,
}

const isThemeMode = (value: unknown): value is ThemeMode =>
  value === 'light' || value === 'dark' || value === 'system'

const isKeyboardThemeSelection = (value: unknown): value is KeyboardThemeSelection =>
  value === 'custom' || KEYBOARD_THEME_NAMES.includes(value as KeyboardThemeName)

const isKeyboardSwitchType = (value: unknown): value is KeyboardSwitchType =>
  KEYBOARD_SWITCH_TYPES.includes(value as KeyboardSwitchType)

const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

const normalizeVolume = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback

const normalizeKeyboardColors = (value: unknown): KeyboardColors => {
  const colors = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return {
    case: isHexColor(colors.case) ? colors.case : DEFAULT_KEYBOARD_COLORS.case,
    accent: isHexColor(colors.accent) ? colors.accent : DEFAULT_KEYBOARD_COLORS.accent,
    modifier: isHexColor(colors.modifier) ? colors.modifier : DEFAULT_KEYBOARD_COLORS.modifier,
    keycap: isHexColor(colors.keycap) ? colors.keycap : DEFAULT_KEYBOARD_COLORS.keycap,
    led: isHexColor(colors.led) ? colors.led : DEFAULT_KEYBOARD_COLORS.led,
  }
}

const loadSettings = (): AppSettings => {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    if (!raw) {
      return DEFAULT_SETTINGS
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    return {
      voice: DEFAULT_SETTINGS.voice,
      speed:
        typeof parsed.speed === 'number' && parsed.speed >= 0.5 && parsed.speed <= 2
          ? parsed.speed
          : DEFAULT_SETTINGS.speed,
      theme: isThemeMode(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_SETTINGS.soundEnabled,
      keyboardTheme: isKeyboardThemeSelection(parsed.keyboardTheme)
        ? parsed.keyboardTheme
        : DEFAULT_SETTINGS.keyboardTheme,
      keyboardColors: normalizeKeyboardColors(parsed.keyboardColors),
      keyboardSwitch: isKeyboardSwitchType(parsed.keyboardSwitch)
        ? parsed.keyboardSwitch
        : DEFAULT_SETTINGS.keyboardSwitch,
      keyboardVolume: normalizeVolume(parsed.keyboardVolume, DEFAULT_SETTINGS.keyboardVolume),
      successVolume: normalizeVolume(parsed.successVolume, DEFAULT_SETTINGS.successVolume),
      failureVolume: normalizeVolume(parsed.failureVolume, DEFAULT_SETTINGS.failureVolume),
      completeVolume: normalizeVolume(parsed.completeVolume, DEFAULT_SETTINGS.completeVolume),
      fontFamily: typeof parsed.fontFamily === 'string' ? parsed.fontFamily : '',
      llmBaseUrl: typeof parsed.llmBaseUrl === 'string' ? parsed.llmBaseUrl : '',
      llmApiKey: typeof parsed.llmApiKey === 'string' ? parsed.llmApiKey : '',
      llmModel: typeof parsed.llmModel === 'string' ? parsed.llmModel : '',
      autoCheckUpdates:
        typeof parsed.autoCheckUpdates === 'boolean'
          ? parsed.autoCheckUpdates
          : DEFAULT_SETTINGS.autoCheckUpdates,
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

interface AppContextValue {
  backendInfo: BackendInfo | null
  models: ModelStatus | null
  voices: VoicesResponse | null
  settings: AppSettings
  updateSettings: (patch: Partial<AppSettings>) => void
  refreshModels: () => Promise<void>
  refreshVoices: () => Promise<void>
  refreshAll: () => Promise<void>
  modelsLoading: boolean
  modelsError: string | null
}

const AppContext = createContext<AppContextValue | null>(null)

interface AppProviderProps {
  backendInfo: BackendInfo | null
}

export const AppProvider: React.FC<React.PropsWithChildren<AppProviderProps>> = ({
  backendInfo,
  children,
}) => {
  const [models, setModels] = useState<ModelStatus | null>(null)
  const [voices, setVoices] = useState<VoicesResponse | null>(null)
  const [settings, setSettings] = useState<AppSettings>(loadSettings)
  const [modelsLoading, setModelsLoading] = useState(true)
  const [modelsError, setModelsError] = useState<string | null>(null)

  useEffect(() => {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  }, [settings])

  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const apply = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && media.matches)
      root.classList.toggle('dark', dark)
      root.dataset.theme = settings.theme
      root.style.colorScheme = dark ? 'dark' : 'light'
      applyDesktopWindowTheme(dark)
    }

    apply()
    if (settings.theme !== 'system') {
      return
    }

    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [settings.theme])

  useEffect(() => {
    let cancelled = false

    const applyFont = async () => {
      if (!settings.fontFamily) {
        document.documentElement.style.setProperty('--font-app', 'var(--font-app-default)')
        return
      }

      try {
        const stack = await resolveFontStack(settings.fontFamily)
        if (!cancelled) {
          document.documentElement.style.setProperty('--font-app', stack)
        }
      } catch {
        if (!cancelled) {
          document.documentElement.style.setProperty(
            '--font-app',
            JSON.stringify(settings.fontFamily)
          )
        }
      }
    }

    applyFont()

    return () => {
      cancelled = true
    }
  }, [settings.fontFamily])

  const refreshModels = useCallback(async () => {
    if (!isTauri()) {
      setModels(null)
      setModelsError(null)
      setModelsLoading(false)
      return
    }
    setModelsLoading(true)
    try {
      const next = await api.modelsStatus()
      setModels(next)
      setModelsError(null)
    } catch (error) {
      setModelsError(error instanceof Error ? error.message : translate('error.modelsStatus'))
    } finally {
      setModelsLoading(false)
    }
  }, [])

  const refreshVoices = useCallback(async () => {
    if (!isTauri()) {
      setVoices(null)
      return
    }
    try {
      const next = await api.voices()
      setVoices(next)
      setSettings((previous) => {
        if (!next.voices.length || next.voices.includes(previous.voice)) {
          return previous
        }
        return { ...previous, voice: next.defaultVoice }
      })
    } catch (error) {
      setModelsError(error instanceof Error ? error.message : translate('error.voices'))
    }
  }, [])

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshModels(), refreshVoices()])
  }, [refreshModels, refreshVoices])

  useEffect(() => {
    refreshAll()
  }, [refreshAll])

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch }
      if (next.speed < 0.5) {
        next.speed = 0.5
      }
      if (next.speed > 2) {
        next.speed = 2
      }
      if (next.keyboardVolume < 0) {
        next.keyboardVolume = 0
      }
      if (next.keyboardVolume > 1) {
        next.keyboardVolume = 1
      }
      return next
    })
  }, [])

  const value = useMemo<AppContextValue>(
    () => ({
      backendInfo,
      models,
      voices,
      settings,
      updateSettings,
      refreshModels,
      refreshVoices,
      refreshAll,
      modelsLoading,
      modelsError,
    }),
    [
      backendInfo,
      models,
      modelsError,
      modelsLoading,
      refreshAll,
      refreshModels,
      refreshVoices,
      settings,
      updateSettings,
      voices,
    ]
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export const useApp = (): AppContextValue => {
  const value = useContext(AppContext)
  if (!value) {
    throw new Error('useApp must be used inside <AppProvider>')
  }
  return value
}
