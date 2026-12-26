import { getCurrentWindow } from '@tauri-apps/api/window'
import { isMobile, isTauri } from '@/utils'

type WindowColor = [number, number, number, number]

const WINDOW_BACKGROUNDS: Record<'light' | 'dark', WindowColor> = {
  light: [250, 250, 250, 255],
  dark: [0, 0, 0, 255],
}

export const applyDesktopWindowTheme = async (dark: boolean): Promise<void> => {
  if (!isTauri() || isMobile()) {
    return
  }

  const theme = dark ? 'dark' : 'light'
  const window = getCurrentWindow()

  try {
    await window.setTheme(theme)
    await window.setBackgroundColor(WINDOW_BACKGROUNDS[theme])
  } catch {
    // Ignore unsupported window appearance APIs.
  }
}
