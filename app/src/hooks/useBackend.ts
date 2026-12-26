import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import { deepCamelKeys } from 'string-ts'
import { listen } from '@tauri-apps/api/event'
import type { UnlistenFn } from '@tauri-apps/api/event'
import {
  ApiError,
  getBackendInfo,
  setBackendUnreachableHandler,
  switchStorageAccount,
} from '@/api/client'
import { getAuthSession } from '@/api/remote'
import { translate } from '@/services/i18n'
import type { BackendInfo, HealthResponse } from '@/types'
import dayjs from '@/lib/dayjs'
import { isMobile, isTauri, sleep } from '@/utils'

export type BackendConnectionStatus = 'connecting' | 'ready' | 'error'

export interface BackendRuntimeState {
  status: BackendConnectionStatus
  info: BackendInfo | null
  error: string | null
}

const INITIAL_STATE: BackendRuntimeState = {
  status: 'connecting',
  info: null,
  error: null,
}

const OUTSIDE_TAURI_STATE: BackendRuntimeState = {
  status: 'ready',
  info: null,
  error: null,
}

const HEALTH_POLL_INTERVAL = 5000
const HEALTH_RESTART_COOLDOWN = 10_000
const HEALTH_FAILURES_BEFORE_RESTART = 2

const probeHealth = async (): Promise<boolean> => {
  try {
    await invoke<HealthResponse>('health')
    return true
  } catch {
    return false
  }
}

const usesNativeBackend = (): boolean => {
  return isTauri() && !isMobile()
}

export const useBackend = () => {
  const [state, setState] = useState<BackendRuntimeState>(
    usesNativeBackend() ? INITIAL_STATE : OUTSIDE_TAURI_STATE
  )
  const stateRef = useRef(state)
  const connectId = useRef(0)
  const restarting = useRef(false)
  const lastRestartAt = useRef(0)

  useEffect(() => {
    stateRef.current = state
  }, [state])

  const connect = useCallback(async (silent = false) => {
    const id = ++connectId.current
    if (!silent) {
      setState((previous) => ({ ...previous, status: 'connecting', error: null }))
    }
    if (!usesNativeBackend()) {
      setState(OUTSIDE_TAURI_STATE)
      return
    }

    let info: BackendInfo | null = null
    try {
      info = await getBackendInfo()
    } catch {
      // Ignore: connect will report a useful error below.
    }
    if (id !== connectId.current) {
      return
    }
    if (info?.error) {
      setState({ status: 'error', info, error: info.error })
      return
    }
    setState((previous) =>
      silent ? { ...previous, info } : { ...previous, status: 'connecting', info, error: null }
    )

    for (let attempt = 0; attempt < 90; attempt += 1) {
      if (id !== connectId.current) {
        return
      }
      if (await probeHealth()) {
        if (id !== connectId.current) {
          return
        }
        try {
          await switchStorageAccount(getAuthSession()?.user.id ?? null)
        } catch (error) {
          if (id !== connectId.current) {
            return
          }
          setState({
            status: 'error',
            info,
            error: error instanceof Error ? error.message : translate('error.backendStart'),
          })
          return
        }
        if (id !== connectId.current) {
          return
        }
        setState({ status: 'ready', info, error: null })
        return
      }
      await sleep(400)
    }

    if (id !== connectId.current) {
      return
    }
    setState({
      status: 'error',
      info,
      error: translate('error.backendNoResponse', { url: '本地服务' }),
    })
  }, [])

  const requestRestart = useCallback(
    async (force = false) => {
      if (!usesNativeBackend() || restarting.current) {
        return
      }
      if (dayjs().valueOf() - lastRestartAt.current < HEALTH_RESTART_COOLDOWN) {
        return
      }
      if (!force && (await probeHealth())) {
        return
      }

      restarting.current = true
      lastRestartAt.current = dayjs().valueOf()
      try {
        await invoke('restart_backend')
      } catch {
        // The command is unavailable outside the desktop shell.
      } finally {
        await connect(true)
        restarting.current = false
      }
    },
    [connect]
  )

  const healthQuery = useQuery({
    queryKey: ['backend-health'],
    queryFn: async () => {
      try {
        const response = await invoke<HealthResponse>('health')
        return deepCamelKeys(response) as HealthResponse
      } catch (error) {
        if (error && typeof error === 'object') {
          throw new ApiError(translate('error.network'))
        }
        throw error
      }
    },
    enabled: usesNativeBackend() && state.status === 'ready',
    refetchInterval: HEALTH_POLL_INTERVAL,
    refetchIntervalInBackground: true,
    retry: false,
    staleTime: 0,
  })

  useEffect(() => {
    if (healthQuery.isError && healthQuery.failureCount >= HEALTH_FAILURES_BEFORE_RESTART) {
      requestRestart(true)
    }
  }, [healthQuery.failureCount, healthQuery.isError, requestRestart])

  useEffect(() => {
    setBackendUnreachableHandler(() => {
      requestRestart()
    })
    return () => setBackendUnreachableHandler(null)
  }, [requestRestart])

  const retry = useCallback(async () => {
    if (usesNativeBackend()) {
      try {
        await invoke('restart_backend')
      } catch {
        // Not running inside Tauri (for example `npm run dev` in a browser).
      }
    }
    await connect()
  }, [connect])

  useEffect(() => {
    if (!usesNativeBackend()) {
      return
    }
    connect()
  }, [connect])

  useEffect(() => {
    if (!usesNativeBackend()) {
      return
    }
    let disposed = false
    let unlisten: UnlistenFn | undefined

    listen<BackendInfo>('backend-restarted', () => {
      connect(stateRef.current.status === 'ready')
    })
      .then((dispose) => {
        if (disposed) {
          dispose()
        } else {
          unlisten = dispose
        }
      })
      .catch(() => {
        // The event API is unavailable outside Tauri.
      })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [connect])

  return { state, retry }
}
