import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { FaFire } from 'react-icons/fa6'
import { api } from '@/api/client'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Spinner,
} from '@dianwo.co/ui'
import dayjs from '@/lib/dayjs'
import { WEEKDAY_LABELS, dateKey } from '@/lib/date'
import { useTranslate } from '@/services/i18n'
import { cx } from '@/utils'
import s from './index.module.less'

interface ActivityCalendarDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const ActivityCalendarDialog: React.FC<ActivityCalendarDialogProps> = ({
  open,
  onOpenChange,
}) => {
  const t = useTranslate()
  const [cursor, setCursor] = useState(() => {
    const today = dayjs()
    return { year: today.year(), month: today.month() }
  })

  useEffect(() => {
    if (!open) {
      return
    }
    const today = dayjs()
    setCursor({ year: today.year(), month: today.month() })
  }, [open])

  const activityQuery = useQuery({
    queryKey: ['activity', cursor.year],
    queryFn: () => api.activity(cursor.year),
    enabled: open,
  })

  const counts = useMemo(
    () => new Map((activityQuery.data ?? []).map((day) => [day.date, day.count])),
    [activityQuery.data]
  )

  const todayKey = dateKey()
  const monthStart = dayjs().year(cursor.year).month(cursor.month).date(1)
  const daysInMonth = monthStart.daysInMonth()
  const firstWeekday = (monthStart.day() + 6) % 7

  const cells: Array<number | null> = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ]

  const moveMonth = (delta: number) => {
    setCursor(({ year, month }) => {
      const next = dayjs().year(year).month(month).date(1).add(delta, 'month')
      return { year: next.year(), month: next.month() }
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('calendar.title')}</DialogTitle>
          <DialogClose aria-label={t('common.close')} />
        </DialogHeader>

        <div className={s.MonthBar}>
          <button
            type="button"
            className={s.MonthButton}
            aria-label={t('calendar.prevMonth')}
            onClick={() => moveMonth(-1)}
          >
            <ChevronLeft />
          </button>
          <span className={s.MonthLabel}>{monthStart.format('YYYY-MM')}</span>
          <button
            type="button"
            className={s.MonthButton}
            aria-label={t('calendar.nextMonth')}
            onClick={() => moveMonth(1)}
          >
            <ChevronRight />
          </button>
        </div>

        <div className={s.Weekdays}>
          {WEEKDAY_LABELS.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>

        {activityQuery.isPending ? (
          <div className={s.Loading}>
            <Spinner className={s.Spin} />
          </div>
        ) : (
          <div className={s.Grid}>
            {cells.map((day, index) => {
              if (day === null) {
                return <span key={`empty-${index}`} className={s.EmptyCell} />
              }
              const key = dateKey(dayjs().year(cursor.year).month(cursor.month).date(day))
              const count = counts.get(key) ?? 0
              const dateLabel = dayjs(key).format('YYYY-MM-DD')
              return (
                <span
                  key={key}
                  className={cx(s.Day, count > 0 && s.DayActive, key === todayKey && s.DayToday)}
                  title={count > 0 ? t('calendar.dayTip', { date: dateLabel, count }) : dateLabel}
                >
                  <span>{day}</span>
                  {count > 0 && <FaFire className={s.Fire} />}
                </span>
              )
            })}
          </div>
        )}

        {activityQuery.isError && (
          <div className={s.ErrorRow}>
            <p className={s.Error}>{t('calendar.loadFailed')}</p>
            <Button variant="secondary" size="sm" onClick={() => activityQuery.refetch()}>
              {t('common.retry')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
