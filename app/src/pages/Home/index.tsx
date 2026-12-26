import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckIcon, MinusIcon, ChevronRight } from 'lucide-react'
import NumberFlow from '@number-flow/react'
import { FaBook, FaFire, FaFolder } from 'react-icons/fa6'
import { useNavigate } from 'react-router-dom'
import { api } from '@/api/client'
import dayjs from '@/lib/dayjs'
import { WEEKDAY_LABELS, dateKey } from '@/lib/date'
import { Button, Spinner } from '@dianwo.co/ui'
import { ActivityCalendarDialog } from '@/components/ActivityCalendarDialog'
import { ReviewModeDialog } from '@/components/ReviewModeDialog'
import { useTranslate } from '@/services/i18n'
import type { ActivityDay, DashboardStats } from '@/types'
import { cx } from '@/utils'
import s from './index.module.less'

const buildWeekActivity = (
  activity: ActivityDay[]
): {
  days: Array<{ key: string; label: string; count: number; future: boolean }>
  streak: number
} => {
  const counts = new Map(activity.map((day) => [day.date, day.count]))
  const today = dayjs().startOf('day')
  const monday = today.startOf('isoWeek')

  const days = WEEKDAY_LABELS.map((label, index) => {
    const date = monday.add(index, 'day')
    const key = dateKey(date)
    return {
      key,
      label,
      count: counts.get(key) ?? 0,
      future: date.isAfter(today),
    }
  })

  let streak = 0
  let cursor = today
  if ((counts.get(dateKey(cursor)) ?? 0) === 0) {
    cursor = cursor.subtract(1, 'day')
  }
  while ((counts.get(dateKey(cursor)) ?? 0) > 0) {
    streak += 1
    cursor = cursor.subtract(1, 'day')
  }

  return { days, streak }
}

const HomePage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [calendarOpen, setCalendarOpen] = useState(false)

  const load = useCallback(async () => {
    try {
      setStats(await api.statsOverview())
      setError(null)
    } catch (nextError) {
      setError(
        t('home.loadFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    }
  }, [t])

  useEffect(() => {
    load()
  }, [load])

  const loading = stats === null && error === null
  const week = useMemo(() => buildWeekActivity(stats?.activity ?? []), [stats?.activity])
  const dueTotal = (stats?.dueWords ?? 0) + (stats?.dueSentences ?? 0)
  const newTotal = (stats?.newWords ?? 0) + (stats?.newSentences ?? 0)

  const cards = [
    {
      key: 'collections',
      label: t('home.collections'),
      value: stats?.collections ?? 0,
      icon: <FaFolder />,
      onClick: () => navigate('/collections'),
      color: 'green',
    },
    {
      key: 'reviews',
      label: t('home.reviewsToday'),
      value: stats?.reviewsToday ?? 0,
      icon: <FaBook />,
      hint: t('home.dueHint', { due: dueTotal, new: newTotal }),
      onClick: () => setReviewOpen(true),
      color: 'orange',
    },
  ]

  if (loading) {
    return (
      <div className={s.Page}>
        <div className={s.Loading}>
          <Spinner className={s.Spin} />
        </div>
      </div>
    )
  }

  return (
    <div className={s.Page}>
      {error && <p className={s.Error}>{error}</p>}

      <section className={s.Stats}>
        {cards.map((card) => (
          <button
            key={card.key}
            type="button"
            className={s.StatCard}
            onClick={card.onClick}
            data-color={card.color}
          >
            <span className={s.StatIcon}>{card.icon}</span>
            <div className={s.StatContent}>
              <NumberFlow className={s.StatValue} value={card.value} animated={true} willChange />
              <div className={s.StatCaption}>
                <span className={s.StatLabel}>{card.label}</span>
                {card.hint && <span className={s.StatHint}>{card.hint}</span>}
              </div>
            </div>
          </button>
        ))}
      </section>

      <section className={s.WinningStreak}>
        <div className={s.WinningStreakHeader}>
          <div className={s.WinningStreakTitleRow}>
            <FaFire color="rgb(var(--color-orange-500))" className={s.WinningStreakIcon} />
            <span className={s.WinningStreakTitle}>
              <NumberFlow value={week.streak} animated={true} willChange />
              <span>{t('home.streakUnit')}</span>
            </span>
          </div>
          <button
            type="button"
            className={s.WinningStreakArrow}
            aria-label={t('calendar.title')}
            onClick={() => setCalendarOpen(true)}
          >
            <ChevronRight />
          </button>
        </div>

        <div className={s.WinningStreakDates}>
          {week.days.map((day) => {
            const status = day.future ? 'pending' : day.count > 0 ? 'success' : 'none'
            return (
              <div key={day.key} className={s.WinningStreakDate}>
                <span>{day.label}</span>
                <div data-status={status} className={s.WinningStreakDateStatus}>
                  <CheckIcon
                    className={cx(
                      s.WinningStreakDateStatusIcon,
                      s.WinningStreakDateStatusCheckIcon
                    )}
                    strokeWidth={4}
                  />
                  <MinusIcon
                    className={cx(
                      s.WinningStreakDateStatusIcon,
                      s.WinningStreakDateStatusMinusIcon
                    )}
                    strokeWidth={4}
                  />
                </div>
              </div>
            )
          })}
        </div>

        <Button
          size="lg"
          block
          className={s.WinningStreakActionButton}
          onClick={() => setReviewOpen(true)}
        >
          {t('home.startLearning')}
        </Button>
      </section>

      <ReviewModeDialog open={reviewOpen} onOpenChange={setReviewOpen} />
      <ActivityCalendarDialog open={calendarOpen} onOpenChange={setCalendarOpen} />
    </div>
  )
}

export default HomePage
