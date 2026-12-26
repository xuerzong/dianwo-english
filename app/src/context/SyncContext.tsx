import type React from 'react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { listen } from '@tauri-apps/api/event'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { syncNow as requestSyncNow } from '@/api/client'
import { getRemoteRequestBaseUrl } from '@/api/remote'
import { useAuth } from '@/context/AuthContext'
import { useTranslate } from '@/services/i18n'
import { addSyncLog } from '@/services/sync-log'
import type { SyncProgressPayload, SyncReport } from '@/types'
import { isTauri } from '@/utils'

export type SyncTrigger = 'manual' | 'auto'

interface SyncContextValue {
  syncing: boolean
  showProgress: boolean
  progress: SyncProgressPayload | null
  sync: (trigger?: SyncTrigger) => Promise<SyncReport | null>
}

const SyncContext = createContext<SyncContextValue | null>(null)

const AUTO_SYNC_DEBOUNCE_MS = 1500
const PERIODIC_SYNC_MS = 5 * 60 * 1000
const FOCUS_SYNC_INTERVAL_MS = 10 * 1000

export const SyncProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const t = useTranslate()
  const queryClient = useQueryClient()
  const { isAuthenticated, session } = useAuth()
  const [syncing, setSyncing] = useState(false)
  const [showProgress, setShowProgress] = useState(false)
  const [progress, setProgress] = useState<SyncProgressPayload | null>(null)
  const syncingRef = useRef(false)
  const queuedAutoRef = useRef(false)
  const autoTimerRef = useRef<number | null>(null)
  const lastAutoTriggerRef = useRef(0)
  const runSyncRef = useRef<(trigger?: SyncTrigger) => Promise<SyncReport | null>>(
    async () => null
  )

  useEffect(() => {
    if (!isTauri()) {
      return
    }
    let disposed = false
    let unlisten: (() => void) | undefined
    const setup = async () => {
      try {
        const dispose = await listen<SyncProgressPayload>('sync-progress', (event) => {
          if (!disposed) {
            setProgress(event.payload)
          }
        })
        if (disposed) {
          dispose()
        } else {
          unlisten = dispose
        }
      } catch {
        // Progress events are unavailable outside the Tauri runtime.
      }
    }
    setup()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const scheduleAutoSync = useCallback(
    (delay: number) => {
      if (!isAuthenticated || !isTauri()) {
        return
      }
      if (autoTimerRef.current !== null) {
        window.clearTimeout(autoTimerRef.current)
      }
      autoTimerRef.current = window.setTimeout(() => {
        autoTimerRef.current = null
        runSyncRef.current('auto')
      }, delay)
    },
    [isAuthenticated]
  )

  const runSync = useCallback(
    async (trigger: SyncTrigger = 'manual'): Promise<SyncReport | null> => {
      if (!isAuthenticated) {
        return null
      }
      if (syncingRef.current) {
        if (trigger === 'auto') {
          queuedAutoRef.current = true
        }
        return null
      }
      syncingRef.current = true
      setSyncing(true)
      setShowProgress(trigger === 'manual')
      setProgress({
        stage: 'preparing',
        processed: 0,
        total: 1,
        percent: 0,
      })
      const startedAt = Date.now()
      const baseUrl = getRemoteRequestBaseUrl()
      try {
        const report = await requestSyncNow()
        if (!report) {
          return null
        }
        const finishedAt = Date.now()
        const fallbackLog = `[sync] complete cursor=${report.cursor} pushed_collections=${report.pushedCollections} pushed_contents=${report.pushedContents} pulled_collections=${report.pulledCollections} pulled_contents=${report.pulledContents}`
        addSyncLog({
          id: `${finishedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          trigger,
          status: 'success',
          startedAt: new Date(startedAt).toISOString(),
          finishedAt: new Date(finishedAt).toISOString(),
          durationMs: finishedAt - startedAt,
          baseUrl,
          report,
          logs: report.logs && report.logs.length > 0 ? report.logs : [fallbackLog],
        })
        queryClient.invalidateQueries()
        window.dispatchEvent(new CustomEvent('dianwo:sync', { detail: report }))
        if (trigger === 'manual') {
          toast.success(t('nav.syncSuccess'), {
            description: t('nav.syncSummary', {
              pushed: report.pushedCollections + report.pushedContents,
              pulled: report.pulledCollections + report.pulledContents,
            }),
          })
        }
        return report
      } catch (error) {
        const finishedAt = Date.now()
        const message = error instanceof Error ? error.message : t('common.unknown')
        addSyncLog({
          id: `${finishedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          trigger,
          status: 'error',
          startedAt: new Date(startedAt).toISOString(),
          finishedAt: new Date(finishedAt).toISOString(),
          durationMs: finishedAt - startedAt,
          baseUrl,
          error: message,
          logs: [
            `[sync] start baseUrl=${baseUrl}`,
            `[sync] failed error=${message}`,
          ],
        })
        if (trigger === 'manual') {
          toast.error(t('nav.syncFailed', { message }))
        }
        return null
      } finally {
        syncingRef.current = false
        setSyncing(false)
        setShowProgress(false)
        setProgress(null)
        if (queuedAutoRef.current) {
          queuedAutoRef.current = false
          scheduleAutoSync(300)
        }
      }
    },
    [isAuthenticated, queryClient, scheduleAutoSync, t]
  )

  useEffect(() => {
    runSyncRef.current = runSync
  }, [runSync])

  useEffect(() => {
    if (!isAuthenticated || !isTauri()) {
      return
    }
    scheduleAutoSync(600)
    return () => {
      if (autoTimerRef.current !== null) {
        window.clearTimeout(autoTimerRef.current)
        autoTimerRef.current = null
      }
    }
  }, [isAuthenticated, scheduleAutoSync, session?.token])

  useEffect(() => {
    if (!isAuthenticated || !isTauri()) {
      return
    }
    const triggerDelayed = (delay: number, minInterval: number) => {
      const now = Date.now()
      if (minInterval > 0 && now - lastAutoTriggerRef.current < minInterval) {
        return
      }
      lastAutoTriggerRef.current = now
      scheduleAutoSync(delay)
    }
    const handleFocus = () => {
      triggerDelayed(800, FOCUS_SYNC_INTERVAL_MS)
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerDelayed(800, FOCUS_SYNC_INTERVAL_MS)
      }
    }
    const handleOnline = () => {
      triggerDelayed(800, 5000)
    }
    const handleLocalMutation = () => {
      lastAutoTriggerRef.current = Date.now()
      scheduleAutoSync(AUTO_SYNC_DEBOUNCE_MS)
    }
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('online', handleOnline)
    window.addEventListener('dianwo:local-mutation', handleLocalMutation)
    const interval = window.setInterval(() => {
      triggerDelayed(0, 60000)
    }, PERIODIC_SYNC_MS)
    return () => {
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('dianwo:local-mutation', handleLocalMutation)
      window.clearInterval(interval)
    }
  }, [isAuthenticated, scheduleAutoSync])

  const value = useMemo<SyncContextValue>(
    () => ({
      syncing,
      showProgress,
      progress,
      sync: runSync,
    }),
    [progress, runSync, showProgress, syncing]
  )

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>
}

export const useSync = (): SyncContextValue => {
  const value = useContext(SyncContext)
  if (!value) {
    throw new Error('useSync must be used inside <SyncProvider>')
  }
  return value
}
