import { deepCamelKeys } from 'string-ts'
import type { AuthAccessToken, AuthSession, AuthUser } from '@/types'
import { translate } from '@/services/i18n'
import { ApiError } from './error'

const AUTH_STORAGE_KEY = 'dianwo.auth.v1'
const REMOTE_BASE_URL_STORAGE_KEY = 'dianwo.remote.v1'

export const DEFAULT_REMOTE_BASE_URL = (() => {
  const configured = import.meta.env.VITE_REMOTE_API_BASE_URL
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim().replace(/\/+$/, '')
  }
  return import.meta.env.DEV ? 'http://localhost:9898' : 'https://api.dianwo.cc'
})()

export const normalizeRemoteBaseUrl = (value: string): string => {
  const trimmed = value.trim().replace(/\/+$/, '')
  return trimmed || DEFAULT_REMOTE_BASE_URL
}

export const isValidRemoteBaseUrl = (value: string): boolean => {
  try {
    const url = new URL(value.trim())
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
  } catch {
    return false
  }
}

export const getRemoteBaseUrl = (): string => {
  try {
    const stored = window.localStorage.getItem(REMOTE_BASE_URL_STORAGE_KEY)
    if (stored && stored.trim()) {
      return normalizeRemoteBaseUrl(stored)
    }
  } catch {
    // Ignore storage failures and fall back to the default server.
  }
  return DEFAULT_REMOTE_BASE_URL
}

const rewriteAndroidEmulatorLoopback = (url: string): string => {
  if (!import.meta.env.DEV || typeof navigator === 'undefined') {
    return url
  }
  if (!/Android/i.test(navigator.userAgent)) {
    return url
  }
  try {
    const parsed = new URL(url)
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      parsed.hostname = '10.0.2.2'
      return parsed.toString().replace(/\/+$/, '')
    }
  } catch {
    return url
  }
  return url
}

export const getRemoteRequestBaseUrl = (): string => {
  return rewriteAndroidEmulatorLoopback(getRemoteBaseUrl())
}

const deriveWebBaseUrl = (apiBaseUrl: string): string => {
  try {
    const url = new URL(apiBaseUrl)
    if (url.hostname.startsWith('api.')) {
      url.hostname = url.hostname.slice('api.'.length)
    }
    return url.origin
  } catch {
    return apiBaseUrl.replace(/\/+$/, '')
  }
}

export const getRemoteWebBaseUrl = (): string => {
  const configured = import.meta.env.VITE_WEB_BASE_URL
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim().replace(/\/+$/, '')
  }
  return deriveWebBaseUrl(getRemoteRequestBaseUrl())
}

export const setRemoteBaseUrl = (value: string): string => {
  const normalized = normalizeRemoteBaseUrl(value)
  try {
    if (normalized === DEFAULT_REMOTE_BASE_URL) {
      window.localStorage.removeItem(REMOTE_BASE_URL_STORAGE_KEY)
    } else {
      window.localStorage.setItem(REMOTE_BASE_URL_STORAGE_KEY, normalized)
    }
  } catch {
    // Ignore storage failures; the current run keeps using the previous value.
  }
  return normalized
}

let sessionLoaded = false
let session: AuthSession | null = null
const listeners = new Set<() => void>()

const emitAuthChange = () => {
  listeners.forEach((listener) => listener())
}

type RawAuthUser = Partial<AuthUser> & {
  nickname?: unknown
  phone?: unknown
  avatarUrl?: unknown
}

const readString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed ? value : null
}

const normalizeUser = (raw: unknown): AuthUser => {
  const user = raw && typeof raw === 'object' ? (raw as RawAuthUser) : {}
  const name = readString(user.name) ?? readString(user.nickname)
  return {
    id: typeof user.id === 'string' ? user.id : '',
    name: name ?? '',
    phoneNumber: readString(user.phoneNumber) ?? readString(user.phone),
    email: readString(user.email),
    avatar: readString(user.avatar) ?? readString(user.avatarUrl),
  }
}

const isAuthUser = (value: unknown): value is AuthUser => {
  if (!value || typeof value !== 'object') {
    return false
  }
  const user = value as Partial<AuthUser>
  return typeof user.id === 'string' && typeof user.name === 'string'
}

const loadAuthSession = (): AuthSession | null => {
  if (sessionLoaded) {
    return session
  }
  sessionLoaded = true
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
    if (!raw) {
      session = null
      return session
    }
    const parsed = JSON.parse(raw) as Partial<AuthSession>
    if (typeof parsed.token !== 'string' || !parsed.token || !isAuthUser(parsed.user)) {
      session = null
      return session
    }
    session = {
      token: parsed.token,
      user: normalizeUser(parsed.user),
    }
  } catch {
    session = null
  }
  return session
}

export const getAuthSession = (): AuthSession | null => {
  return loadAuthSession()
}

export const subscribeAuthSession = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const setAuthSession = (next: AuthSession): void => {
  session = next
  sessionLoaded = true
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage failures; the in-memory session still works for this run.
  }
  emitAuthChange()
}

export const clearAuthSession = (): void => {
  session = null
  sessionLoaded = true
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY)
  } catch {
    // Ignore storage failures.
  }
  emitAuthChange()
}

export const isRemoteMode = (): boolean => {
  return Boolean(getAuthSession()?.token)
}

type QueryValue = string | number | boolean | null | undefined

interface RemoteRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  query?: Record<string, QueryValue>
  body?: unknown
  auth?: boolean
  token?: string | null
}

const buildUrl = (path: string, query?: Record<string, QueryValue>): string => {
  const url = new URL(`${getRemoteRequestBaseUrl()}/api/v1${path}`)
  if (query) {
    Object.entries(query).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') {
        return
      }
      url.searchParams.set(key, String(value))
    })
  }
  return url.toString()
}

const readErrorPayload = async (
  response: Response
): Promise<{ code?: string; message?: string }> => {
  const text = await response.text().catch(() => '')
  if (!text) {
    return {}
  }
  try {
    const data = JSON.parse(text) as { code?: unknown; message?: unknown; detail?: unknown }
    return {
      code: typeof data.code === 'string' ? data.code : undefined,
      message:
        typeof data.message === 'string'
          ? data.message
          : typeof data.detail === 'string'
            ? data.detail
            : undefined,
    }
  } catch {
    return { message: text.slice(0, 300) }
  }
}

export const remoteRequest = async <T>(
  path: string,
  options: RemoteRequestOptions = {}
): Promise<T> => {
  const currentToken = getAuthSession()?.token ?? null
  const token =
    options.token !== undefined ? options.token : options.auth === false ? null : currentToken
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await fetch(buildUrl(path, options.query), {
      method: options.method ?? 'GET',
      headers,
      body,
    })
  } catch {
    throw new ApiError(translate('error.remoteNetwork'), 0, 'network_error')
  }

  if (!response.ok) {
    const payload = await readErrorPayload(response)
    if (
      response.status === 401 &&
      options.auth !== false &&
      options.token === undefined &&
      currentToken
    ) {
      clearAuthSession()
    }
    throw new ApiError(
      payload.message || translate('error.http', { status: response.status }),
      response.status,
      payload.code
    )
  }

  if (response.status === 204) {
    return undefined as T
  }
  const text = await response.text()
  if (!text) {
    return undefined as T
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new ApiError(translate('error.remoteFormat'), response.status)
  }
  if (data && typeof data === 'object' && 'code' in data && 'message' in data) {
    const envelope = data as { code?: unknown; message?: unknown; data?: unknown }
    if (typeof envelope.code === 'number') {
      if (envelope.code !== 0) {
        const message =
          typeof envelope.message === 'string'
            ? envelope.message
            : translate('error.http', { status: response.status })
        throw new ApiError(message, response.status, String(envelope.code))
      }
      return deepCamelKeys(envelope.data) as T
    }
  }
  return deepCamelKeys(data) as T
}

const buildBetterAuthUrl = (path: string): string => {
  return `${getRemoteRequestBaseUrl()}/api/auth${path}`
}

const requestBetterAuth = async <T>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {}
): Promise<T> => {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await fetch(buildBetterAuthUrl(path), {
      method: options.method ?? 'GET',
      headers,
      body,
    })
  } catch {
    throw new ApiError(translate('error.remoteNetwork'), 0, 'network_error')
  }

  if (!response.ok) {
    const payload = await readErrorPayload(response)
    throw new ApiError(
      payload.message || translate('error.http', { status: response.status }),
      response.status,
      payload.code
    )
  }

  if (response.status === 204) {
    return undefined as T
  }
  const text = await response.text()
  if (!text) {
    return undefined as T
  }
  try {
    return deepCamelKeys(JSON.parse(text)) as T
  } catch {
    throw new ApiError(translate('error.remoteFormat'), response.status)
  }
}

const readAuthToken = (data: unknown): string => {
  const token = data && typeof data === 'object' ? (data as { token?: unknown }).token : undefined
  if (typeof token !== 'string' || !token.trim()) {
    throw new ApiError(translate('account.loginMissingToken'), 0, 'missing_token')
  }
  return token.trim()
}

const normalizeAccessToken = (raw: unknown): AuthAccessToken | null => {
  const data = raw && typeof raw === 'object' ? (raw as Partial<AuthAccessToken>) : {}
  const id = readString(data.id)
  const token = readString(data.token)
  if (!id || !token) {
    return null
  }
  return {
    id,
    name: readString(data.name) ?? 'Access Token',
    token,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    lastUsedAt: typeof data.lastUsedAt === 'string' ? data.lastUsedAt : null,
  }
}

export const remoteAuth = {
  me: async (token?: string): Promise<AuthUser> => {
    const user = await remoteRequest<RawAuthUser>('/auth/me', {
      token: token ?? undefined,
    })
    return normalizeUser(user)
  },
  listAccessTokens: async (): Promise<AuthAccessToken[]> => {
    const data = await remoteRequest<{ tokens?: unknown }>('/auth/tokens')
    const tokens = Array.isArray(data?.tokens) ? data.tokens : []
    return tokens.flatMap((item) => {
      const token = normalizeAccessToken(item)
      return token ? [token] : []
    })
  },
  createAccessToken: async (name?: string): Promise<AuthAccessToken> => {
    const trimmed = name?.trim()
    const data = await remoteRequest<{ token?: unknown }>('/auth/tokens', {
      method: 'POST',
      body: trimmed ? { name: trimmed } : {},
    })
    const token = normalizeAccessToken(data?.token)
    if (!token) {
      throw new ApiError(translate('account.accessTokenInvalid'), 0, 'invalid_access_token')
    }
    return token
  },
  deleteAccessToken: async (id: string): Promise<void> => {
    await remoteRequest<{ ok?: boolean }>(`/auth/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
  sendPhoneOtp: async (phoneNumber: string): Promise<void> => {
    await requestBetterAuth('/phone-number/send-otp', {
      method: 'POST',
      body: { phoneNumber },
    })
  },
  sendEmailOtp: async (email: string): Promise<void> => {
    await requestBetterAuth('/email-otp/send-verification-otp', {
      method: 'POST',
      body: { email, type: 'sign-in' },
    })
  },
  signInWithEmailOtp: async (email: string, code: string): Promise<string> => {
    const data = await requestBetterAuth('/sign-in/email-otp', {
      method: 'POST',
      body: {
        email,
        otp: code,
        name: email.split('@')[0] || '用户',
      },
    })
    return readAuthToken(data)
  },
  signInWithPhoneOtp: async (phoneNumber: string, code: string): Promise<string> => {
    const data = await requestBetterAuth('/phone-number/verify', {
      method: 'POST',
      body: { phoneNumber, code },
    })
    return readAuthToken(data)
  },
  signInWithPassword: async (account: string, password: string): Promise<string> => {
    const isEmail = account.includes('@')
    const data = isEmail
      ? await requestBetterAuth('/sign-in/email', {
          method: 'POST',
          body: { email: account, password },
        })
      : await requestBetterAuth('/sign-in/phone-number', {
          method: 'POST',
          body: { phoneNumber: account, password },
        })
    return readAuthToken(data)
  },
}
