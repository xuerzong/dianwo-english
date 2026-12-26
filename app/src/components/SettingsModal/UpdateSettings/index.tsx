import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { ArrowUpCircle, Download, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button, Checkbox } from '@dianwo.co/ui'
import { useApp } from '@/context/AppContext'
import { useTranslate } from '@/services/i18n'
import { formatDateTimeMinute } from '@/lib/date'
import { formatPercent } from '@/utils'
import s from './index.module.less'

export const UpdateSettings: React.FC = () => {
  const t = useTranslate()
  const { settings, updateSettings } = useApp()
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<Update | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const installingRef = useRef(false)

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {
        // Running outside Tauri (plain browser).
      })
  }, [])

  useEffect(() => {
    installingRef.current = installing
  }, [installing])

  useEffect(() => {
    return () => {
      if (!installingRef.current) {
        update?.close().catch(() => {})
      }
    }
  }, [update])

  const checkForUpdates = useCallback(async () => {
    setChecking(true)
    setError(null)
    try {
      const result = await check({ timeout: 30000 })
      setUpdate(result)
      if (!result) {
        toast.success(t('updates.latest'), { id: 'updates-latest' })
      }
    } catch (nextError) {
      const message = nextError instanceof Error ? nextError.message : String(nextError)
      setError(t('updates.failed', { message }))
    } finally {
      setChecking(false)
    }
  }, [t])

  const install = useCallback(async () => {
    if (!update) {
      return
    }
    setInstalling(true)
    setError(null)
    setProgress(null)

    let total = 0
    let downloaded = 0
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
          setProgress(total > 0 ? 0 : null)
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          setProgress(total > 0 ? Math.min(1, downloaded / total) : null)
        } else {
          setProgress(1)
        }
      })
      setProgress(1)
      toast.success(t('updates.restarting'), { id: 'updates-restarting' })
      await relaunch()
    } catch (nextError) {
      const message = nextError instanceof Error ? nextError.message : String(nextError)
      setError(t('updates.installFailed', { message }))
    } finally {
      setInstalling(false)
    }
  }, [relaunch, t, update])

  return (
    <section className={s.Section}>
      <div className={s.SectionHead}>
        <h3>{t('updates.title')}</h3>
        <p>{t('updates.desc')}</p>
      </div>

      <div className={s.VersionCard}>
        <div className={s.VersionText}>
          <span>{t('updates.currentVersion')}</span>
          <strong>{version || '—'}</strong>
        </div>
        <Button
          variant="secondary"
          loading={checking}
          disabled={installing}
          onClick={() => checkForUpdates()}
        >
          {!checking && <RefreshCw />}
          {checking ? t('updates.checking') : t('updates.check')}
        </Button>
      </div>

      <Checkbox
        className={s.ToggleRow}
        checked={settings.autoCheckUpdates}
        onCheckedChange={(checked) => updateSettings({ autoCheckUpdates: checked })}
      >
        <span>
          <strong>{t('updates.autoCheck')}</strong>
          <small>{t('updates.autoCheckDesc')}</small>
        </span>
      </Checkbox>

      {error && <p className={s.Error}>{error}</p>}

      {update && (
        <div className={s.UpdateCard}>
          <div className={s.UpdateHead}>
            <span className={s.UpdateIcon}>
              <ArrowUpCircle />
            </span>
            <div className={s.UpdateText}>
              <strong>{t('updates.available', { version: update.version })}</strong>
              <small>
                {t('updates.availableDesc', {
                  current: update.currentVersion,
                  version: update.version,
                })}
              </small>
            </div>
          </div>

          {update.date && (
            <p className={s.Meta}>
              {t('updates.releasedAt')} · {formatDateTimeMinute(update.date)}
            </p>
          )}

          {update.body && (
            <div className={s.Notes}>
              <strong>{t('updates.notes')}</strong>
              <p>{update.body}</p>
            </div>
          )}

          {installing && (
            <div className={s.Progress} aria-label={t('updates.progress')}>
              <div className={s.ProgressTrack}>
                <span
                  className={s.ProgressBar}
                  style={{ width: `${Math.round((progress ?? 0) * 100)}%` }}
                />
              </div>
              <span className={s.ProgressValue}>
                {progress === null ? t('updates.installing') : formatPercent(progress)}
              </span>
            </div>
          )}

          <Button variant="primary" loading={installing} onClick={() => install()}>
            {!installing && <Download />}
            {installing ? t('updates.installing') : t('updates.download')}
          </Button>
        </div>
      )}
    </section>
  )
}
