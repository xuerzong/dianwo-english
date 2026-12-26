import type React from 'react'
import { useEffect, useState } from 'react'
import { RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@dianwo.co/ui'
import { useAuth } from '@/context/AuthContext'
import { useSync } from '@/context/SyncContext'
import { formatDateTime } from '@/lib/date'
import {
  clearSyncLogs,
  listSyncLogs,
  subscribeSyncLogs,
} from '@/services/sync-log'
import { useTranslate } from '@/services/i18n'
import type { SyncLogEntry } from '@/types'
import { cx } from '@/utils'
import s from './index.module.less'

const formatDuration = (durationMs: number): string => {
  if (durationMs < 1000) {
    return `${durationMs}ms`
  }
  return `${(durationMs / 1000).toFixed(1)}s`
}

export const CloudSyncSettings: React.FC = () => {
  const t = useTranslate()
  const { isAuthenticated } = useAuth()
  const { syncing, progress, sync } = useSync()
  const [logs, setLogs] = useState<SyncLogEntry[]>(() => listSyncLogs())

  useEffect(() => {
    return subscribeSyncLogs(() => {
      setLogs(listSyncLogs())
    })
  }, [])

  const handleClear = () => {
    clearSyncLogs()
    toast.success(t('cloudSync.logsCleared'))
  }

  let syncDetail = t('cloudSync.autoSyncDesc')
  if (!isAuthenticated) {
    syncDetail = t('cloudSync.loginRequired')
  } else if (syncing) {
    syncDetail =
      progress?.stage === 'preparing'
        ? t('nav.syncPreparing')
        : t('nav.syncProgressDetail', {
            processed: progress?.processed ?? 0,
            total: progress?.total ?? 0,
          })
  }

  return (
    <section className={s.Section}>
      <div className={s.SectionHead}>
        <h3>{t('settings.tabCloudSync')}</h3>
        <p>{t('settings.cloudSyncDesc')}</p>
      </div>

      <div className={s.SyncCard}>
        <div className={s.SyncCardInfo}>
          <strong>{t('cloudSync.syncTitle')}</strong>
          <small>{syncDetail}</small>
        </div>
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={syncing}
          disabled={syncing || !isAuthenticated}
          onClick={() => sync('manual')}
        >
          {!syncing && <RefreshCw />}
          {syncing ? t('nav.syncing') : t('nav.sync')}
        </Button>
      </div>

      <div className={s.LogListHead}>
        <div>
          <strong>{t('cloudSync.logsTitle')}</strong>
          <small>{t('cloudSync.logsDesc')}</small>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={logs.length === 0}
          onClick={() => handleClear()}
        >
          <Trash2 />
          {t('cloudSync.clearLogs')}
        </Button>
      </div>

      {logs.length === 0 ? (
        <div className={s.Empty}>{t('cloudSync.logsEmpty')}</div>
      ) : (
        <div className={s.List}>
          {logs.map((entry, index) => {
            const report = entry.report
            const pushed = report
              ? report.pushedCollections + report.pushedContents
              : 0
            const pulled = report
              ? report.pulledCollections + report.pulledContents
              : 0
            const isError = entry.status === 'error'
            return (
              <article
                key={entry.id}
                className={cx(s.Item, isError && s.ItemError)}
              >
                <div className={s.ItemHead}>
                  <span
                    className={cx(
                      s.Status,
                      isError ? s.StatusError : s.StatusSuccess
                    )}
                  >
                    {isError
                      ? t('cloudSync.statusError')
                      : t('cloudSync.statusSuccess')}
                  </span>
                  {entry.trigger && (
                    <span className={s.Trigger}>
                      {entry.trigger === 'auto'
                        ? t('cloudSync.triggerAuto')
                        : t('cloudSync.triggerManual')}
                    </span>
                  )}
                  <span className={s.Time}>
                    {formatDateTime(entry.startedAt)}
                  </span>
                  <span className={s.Duration}>
                    {t('cloudSync.duration', {
                      duration: formatDuration(entry.durationMs),
                    })}
                  </span>
                </div>

                <div className={s.Meta}>
                  {report && (
                    <span>
                      {t('cloudSync.summary', {
                        pushed,
                        pulled,
                      })}
                    </span>
                  )}
                  <span className={s.Server} title={entry.baseUrl}>
                    {entry.baseUrl}
                  </span>
                </div>

                {entry.error && <p className={s.Error}>{entry.error}</p>}

                {entry.logs.length > 0 && (
                  <details
                    className={s.Details}
                    open={isError || index === 0}
                  >
                    <summary>
                      {t('cloudSync.details', {
                        count: entry.logs.length,
                      })}
                    </summary>
                    <pre className={s.LogContent}>
                      {entry.logs.join('\n')}
                    </pre>
                  </details>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
