import dayjs from '@/lib/dayjs'

export const CONTENT_KIND_LABELS = {
  word: '单词',
  phrase: '短语',
  sentence: '句子',
} as const

const formatDateTimeValue = (
  value: string | Date | null | undefined,
  format: string,
  fallback: string
): string => {
  if (!value) {
    return fallback
  }
  const date = dayjs(value)
  if (!date.isValid()) {
    return fallback
  }
  return date.format(format)
}

export const formatDateTime = (
  value: string | Date | null | undefined,
  fallback = '-'
): string => formatDateTimeValue(value, 'YYYY-MM-DD HH:mm:ss', fallback)

export const formatDateTimeMinute = (
  value: string | Date | null | undefined,
  fallback = ''
): string => formatDateTimeValue(value, 'YYYY-MM-DD HH:mm', fallback)

export const formatCount = (value: number): string => {
  if (value >= 10000) {
    return `${(value / 10000).toFixed(1)} 万`
  }
  return String(value)
}

export const formatDisplayUserName = (
  name: string | null | undefined,
  id: string,
  fallbackName?: string | null
): string => {
  return name || fallbackName || `用户${id.slice(-4)}`
}

export const displayEmail = (email: string | null | undefined): string | null => {
  if (!email || email.endsWith('@phone.local')) {
    return null
  }
  return email
}
