import dayjs from '@/lib/dayjs'
import { hasMessage, translate, type MessageKey } from '@/services/i18n'

export const cx = (...values: Array<string | false | null | undefined>): string =>
  values.filter(Boolean).join(' ')

export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export const isMobile = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false
  }
  if (/iPad|iPhone|iPod|Android/i.test(navigator.userAgent)) {
    return true
  }
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

export type PlatformClassName = 'iphone' | 'ipad' | 'android' | 'pad'

const PLATFORM_CLASS_NAMES: PlatformClassName[] = ['iphone', 'ipad', 'android', 'pad']

export const getPlatformClassName = (): PlatformClassName | null => {
  if (typeof navigator === 'undefined') {
    return null
  }
  const userAgent = navigator.userAgent
  if (/iPad/i.test(userAgent)) {
    return 'ipad'
  }
  if (/iPhone|iPod/i.test(userAgent)) {
    return 'iphone'
  }
  if (/Android/i.test(userAgent)) {
    if (/Tablet|Pad/i.test(userAgent) || !/Mobile/i.test(userAgent)) {
      return 'pad'
    }
    return 'android'
  }
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) {
    return 'ipad'
  }
  return null
}

export const applyPlatformClassName = (): void => {
  const platform = getPlatformClassName()
  if (!platform || typeof document === 'undefined') {
    return
  }
  const root = document.documentElement
  PLATFORM_CLASS_NAMES.forEach((className) => {
    root.classList.remove(className)
  })
  root.classList.add(platform)
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => window.setTimeout(resolve, ms))

export interface PracticeWord {
  target: string
  display: string
  leading: string
  trailing: string
}

/**
 * Turn a sentence/chunk into the words the typing component asks for.
 * Leading/trailing punctuation is kept for display but not required to type.
 */
export const prepareWords = (text: string): PracticeWord[] => {
  const rawWords = text.trim().split(/\s+/).filter(Boolean)
  const words: PracticeWord[] = []
  for (const raw of rawWords) {
    const match = raw.match(/^([^A-Za-z0-9]*)([A-Za-z0-9][A-Za-z0-9'’\-]*)([^A-Za-z0-9]*)$/)
    if (!match) {
      continue
    }
    const [, leading, target, trailing] = match
    const normalized = target.replace(/’/g, "'")
    if (!normalized) {
      continue
    }
    words.push({
      target: normalized.toLowerCase(),
      display: normalized,
      leading,
      trailing,
    })
  }
  return words
}

export const countWords = (text: string): number => prepareWords(text).length

export const formatPercent = (value: number | null | undefined): string => {
  if (value === null || value === undefined) {
    return '—'
  }
  return `${Math.round(value * 100)}%`
}

export const formatDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return translate('time.zeroSeconds')
  }
  if (seconds < 60) {
    return translate('time.seconds', { value: Math.round(seconds) })
  }
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return translate('time.minutesSeconds', { minutes, seconds: rest })
}

export const formatBytes = (bytes: number | null | undefined): string => {
  if (!bytes) {
    return '0 B'
  }
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

export const formatDate = (value: string | null | undefined): string => {
  if (!value) {
    return translate('library.neverPracticed')
  }
  const date = dayjs(value)
  if (!date.isValid()) {
    return value
  }
  return date.format('M/D HH:mm')
}

export const toDpkgFileName = (name: string): string => {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/\.+$/g, '')
  const base = cleaned || 'collection'
  return base.toLowerCase().endsWith('.dpkg') ? base : `${base}.dpkg`
}

export const unitKindLabel = (kind: string): string => {
  const key = `practice.kind.${kind}`
  return hasMessage(key) ? translate(key as MessageKey) : kind
}

export const unitKindHint = (kind: string): string => {
  const key = `practice.hint.${kind}`
  return hasMessage(key) ? translate(key as MessageKey) : ''
}
