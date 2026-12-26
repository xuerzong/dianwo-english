import dayjs from '@/lib/dayjs'

export const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']

/** Local calendar date key in YYYY-MM-DD format. */
export const dateKey = (value?: dayjs.ConfigType): string => dayjs(value).format('YYYY-MM-DD')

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
  fallback = ''
): string => formatDateTimeValue(value, 'YYYY-MM-DD HH:mm:ss', fallback)

export const formatDateTimeMinute = (
  value: string | Date | null | undefined,
  fallback = ''
): string => formatDateTimeValue(value, 'YYYY-MM-DD HH:mm', fallback)
