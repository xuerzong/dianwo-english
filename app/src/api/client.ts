import { Channel, invoke } from '@tauri-apps/api/core'
import { deepCamelKeys, deepSnakeKeys } from 'string-ts'
import { translate } from '@/services/i18n'
import type { MessageKey } from '@/services/i18n'
import type {
  ActivityDay,
  BackendInfo,
  Chunk,
  ChunkResponse,
  Collection,
  Content,
  ContentKind,
  ContentPayload,
  ContentStats,
  CreateContentPayload,
  DashboardStats,
  DownloadStatus,
  ExportedCollection,
  HealthResponse,
  McpStdioConfig,
  ModelStatus,
  PracticePayload,
  SyncReport,
  Unit,
  VoicesResponse,
} from '@/types'
import { isTauri } from '@/utils'
import { ApiError } from './error'
import { getAuthSession, getRemoteRequestBaseUrl } from './remote'

export { ApiError }

type BackendUnreachableHandler = () => void

let backendUnreachableHandler: BackendUnreachableHandler | null = null

export const setBackendUnreachableHandler = (handler: BackendUnreachableHandler | null): void => {
  backendUnreachableHandler = handler
}

interface CommandErrorPayload {
  status?: number
  detail?: string
  code?: string
}

const isCommandError = (error: unknown): error is CommandErrorPayload => {
  return typeof error === 'object' && error !== null && 'detail' in error
}

const mapInvokeError = (error: unknown, networkKey: MessageKey = 'error.network'): ApiError => {
  if (isCommandError(error)) {
    const status = typeof error.status === 'number' ? error.status : 0
    const detail = error.detail || translate('error.http', { status })
    return new ApiError(detail, status, error.code)
  }
  backendUnreachableHandler?.()
  return new ApiError(translate(networkKey), 0, 'network_error')
}

const call = async <T>(name: string, args?: Record<string, unknown>): Promise<T> => {
  try {
    const result = await invoke<unknown>(name, args)
    return deepCamelKeys(result) as T
  } catch (error) {
    throw mapInvokeError(error)
  }
}

const notifyLocalMutation = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('dianwo:local-mutation'))
  }
}

let backendInfoPromise: Promise<BackendInfo | null> | null = null

export const getBackendInfo = async (): Promise<BackendInfo | null> => {
  if (!backendInfoPromise) {
    backendInfoPromise = (async () => {
      try {
        const info = await invoke<BackendInfo>('backend_info')
        return deepCamelKeys(info) as BackendInfo
      } catch {
        // Running in a plain browser (`npm run dev`), not inside Tauri.
        return null
      }
    })()
  }
  return backendInfoPromise
}

const toLocalId = (id: string): number => {
  const value = Number(id)
  if (!Number.isFinite(value)) {
    throw new ApiError(translate('error.invalidResource'), 404, 'NOT_FOUND')
  }
  return value
}

const toLocalPayload = (payload: object): Record<string, unknown> => {
  const source = payload as Record<string, unknown>
  const next: Record<string, unknown> = { ...source }
  if ('collectionIds' in source && Array.isArray(source.collectionIds)) {
    next.collectionIds = source.collectionIds.map((id) => toLocalId(String(id)))
  }
  return deepSnakeKeys(next) as Record<string, unknown>
}

const normalizeLocalCollection = (collection: Collection): Collection => {
  return {
    ...collection,
    id: String(collection.id),
  }
}

const normalizeLocalContent = (content: Content): Content => {
  return {
    ...content,
    id: String(content.id),
    collections: (content.collections ?? []).map((collection) => {
      return {
        ...collection,
        id: String(collection.id),
      }
    }),
  }
}

const normalizeWhitespace = (text: string): string => {
  return text.trim().split(/\s+/).join(' ')
}

const buildFallbackUnits = (sentenceText: string, chunks: Chunk[]): Unit[] => {
  if (chunks.length === 0) {
    return []
  }
  if (chunks.length === 1) {
    return [
      {
        index: 0,
        text: sentenceText,
        kind: 'full',
        sentenceIndex: 0,
        chunkIndexes: [0],
      },
    ]
  }
  const units: Unit[] = []
  chunks.forEach((chunk, localIndex) => {
    units.push({
      index: units.length,
      text: chunk.text,
      kind: 'chunk',
      sentenceIndex: 0,
      chunkIndexes: [localIndex],
    })
    if (localIndex === 0) {
      return
    }
    const isFull = localIndex === chunks.length - 1
    const text = isFull
      ? sentenceText
      : chunks
          .slice(0, localIndex + 1)
          .map((item) => item.text)
          .join(' ')
    units.push({
      index: units.length,
      text,
      kind: isFull ? 'full' : 'cumulative',
      sentenceIndex: 0,
      chunkIndexes: Array.from({ length: localIndex + 1 }, (_, index) => index),
    })
  })
  const seen = new Set<string>()
  const deduped: Unit[] = []
  units.forEach((unit) => {
    const key = `${unit.text}|${unit.kind}`
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    deduped.push({ ...unit, index: deduped.length })
  })
  return deduped
}

const buildFallbackChunkResponse = (inputText: string, parts?: string[] | null): ChunkResponse => {
  const text = normalizeWhitespace(inputText)
  const isManual = Boolean(parts && parts.length > 0)
  const cleaned = (parts && parts.length > 0 ? parts : [text])
    .map((part) => normalizeWhitespace(part))
    .filter(Boolean)
  if (cleaned.length === 0) {
    throw new ApiError(translate('error.manualChunkEmpty'), 422)
  }
  if (cleaned.length > 100) {
    throw new ApiError(translate('error.manualChunkTooMany'), 422)
  }
  const chunks: Chunk[] = []
  let cursor = 0
  cleaned.forEach((part, index) => {
    const relative = text.indexOf(part, cursor)
    if (relative < 0) {
      throw new ApiError(translate('error.manualChunkInvalid', { part }), 422)
    }
    const startChar = Array.from(text.slice(0, relative)).length
    chunks.push({
      index,
      text: part,
      translation: null,
      role: isManual ? 'manual' : 'main',
      roleLabel: isManual ? '手动' : '主干',
      startChar: startChar,
      endChar: startChar + Array.from(part).length,
    })
    cursor = relative + part.length
  })
  return {
    text,
    chunks,
    units: buildFallbackUnits(text, chunks),
    sentenceCount: 1,
  }
}

const previewChunksInternal = async (
  text: string,
  chunks?: string[] | null
): Promise<ChunkResponse> => {
  if (isTauri()) {
    return call<ChunkResponse>('preview_chunks', { text, chunks: chunks ?? null })
  }
  return buildFallbackChunkResponse(text, chunks)
}

export const switchStorageAccount = async (accountId: string | null): Promise<void> => {
  if (!isTauri()) {
    return
  }
  await call<unknown>('switch_storage_account', { accountId })
}

export const syncNow = async (options?: {
  token?: string
  baseUrl?: string
}): Promise<SyncReport | null> => {
  const token = options?.token ?? getAuthSession()?.token
  if (!token || !isTauri()) {
    return null
  }
  const baseUrl = options?.baseUrl ?? getRemoteRequestBaseUrl()
  return call<SyncReport>('sync_now', { baseUrl, token })
}

export interface SynthesizePayload {
  text: string
  voice?: string | null
  speed?: number | null
}

const normalizeStreamChunk = (message: unknown): ArrayBuffer | null => {
  if (message instanceof ArrayBuffer) {
    return message
  }
  if (ArrayBuffer.isView(message)) {
    return message.buffer.slice(
      message.byteOffset,
      message.byteOffset + message.byteLength
    ) as ArrayBuffer
  }
  return null
}

export const synthesizeStream = async (
  payload: SynthesizePayload,
  onChunk: (chunk: ArrayBuffer) => void
): Promise<void> => {
  const channel = new Channel<ArrayBuffer>()
  let resolveDone: (() => void) | null = null
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  channel.onmessage = (message) => {
    const chunk = normalizeStreamChunk(message)
    if (!chunk) {
      return
    }
    if (chunk.byteLength === 0) {
      resolveDone?.()
      return
    }
    onChunk(chunk)
  }
  try {
    await invoke<void>('synthesize_stream', {
      payload,
      onChunk: channel,
    })
    await done
  } catch (error) {
    throw mapInvokeError(error, 'error.speechNetwork')
  }
}

export const api = {
  health: () => call<HealthResponse>('health'),

  mcpConfig: () => call<McpStdioConfig>('mcp_config'),

  modelsStatus: () => call<ModelStatus>('models_status'),

  downloadStatus: () => call<DownloadStatus>('download_status'),

  startDownload: (payload: {
    kind: 'kokoro' | 'spacy' | 'all'
    precision?: 'int8' | 'full' | 'fp16'
  }) =>
    call<DownloadStatus>('start_download', {
      kind: payload.kind,
      precision: payload.precision ?? null,
    }),

  voices: () => call<VoicesResponse>('voices'),

  syncNow: (): Promise<SyncReport | null> => syncNow(),

  statsOverview: (): Promise<DashboardStats> => call<DashboardStats>('dashboard_stats'),

  activity: (year?: number): Promise<ActivityDay[]> =>
    call<ActivityDay[]>('activity_for_year', { year: year ?? null }),

  previewChunks: (text: string, chunks?: string[] | null) =>
    previewChunksInternal(text, chunks),

  listCollections: async (): Promise<Collection[]> => {
    const collections = await call<Collection[]>('list_collections')
    return collections.map(normalizeLocalCollection)
  },

  getCollection: async (id: string): Promise<Collection> => {
    const collection = await call<Collection>('get_collection', {
      collectionId: toLocalId(id),
    })
    return normalizeLocalCollection(collection)
  },

  createCollection: async (name: string, color?: string): Promise<Collection> => {
    const collection = await call<Collection>('create_collection', {
      payload: { name, color },
    })
    notifyLocalMutation()
    return normalizeLocalCollection(collection)
  },

  updateCollection: async (
    id: string,
    payload: { name: string; color?: string }
  ): Promise<Collection> => {
    const collection = await call<Collection>('update_collection', {
      collectionId: toLocalId(id),
      payload,
    })
    notifyLocalMutation()
    return normalizeLocalCollection(collection)
  },

  deleteCollection: async (id: string): Promise<void> => {
    await call<void>('delete_collection', { collectionId: toLocalId(id) })
    notifyLocalMutation()
  },

  importCollection: async (content: string): Promise<Collection> => {
    const collection = await call<Collection>('import_collection', { content })
    notifyLocalMutation()
    return normalizeLocalCollection(collection)
  },

  copyCollection: async (id: string): Promise<Collection> => {
    const collection = await call<Collection>('copy_collection', {
      collectionId: toLocalId(id),
    })
    notifyLocalMutation()
    return normalizeLocalCollection(collection)
  },

  enableCollectionSync: async (id: string): Promise<Collection> => {
    const collection = await call<Collection>('enable_collection_sync', {
      collectionId: toLocalId(id),
    })
    notifyLocalMutation()
    return normalizeLocalCollection(collection)
  },

  exportCollection: (id: string, path: string): Promise<ExportedCollection> => {
    return call<ExportedCollection>('export_collection', {
      collectionId: toLocalId(id),
      path,
    })
  },

  synthesize: async (payload: {
    text: string
    voice?: string | null
    speed?: number | null
  }): Promise<Blob> => {
    try {
      const bytes = await invoke<ArrayBuffer>('synthesize', { payload })
      return new Blob([bytes], { type: 'audio/wav' })
    } catch (error) {
      throw mapInvokeError(error, 'error.speechNetwork')
    }
  },
}

export const contentsApi = {
  list: async (params?: {
    query?: string
    collectionId?: string | null
    kind?: ContentKind
  }): Promise<Content[]> => {
    const contents = await call<Content[]>('list_contents', {
      query: params?.query ?? null,
      collectionId: params?.collectionId ? toLocalId(params.collectionId) : null,
      kind: params?.kind ?? null,
    })
    return contents.map(normalizeLocalContent)
  },

  stats: (kind?: ContentKind): Promise<ContentStats> =>
    call<ContentStats>('content_stats', {
      kind: kind ?? null,
    }),

  queue: async (params?: {
    collectionId?: string | null
    limit?: number
  }): Promise<Content[]> => {
    const contents = await call<Content[]>('review_queue', {
      collectionId: params?.collectionId ? toLocalId(params.collectionId) : null,
      limit: params?.limit ?? 20,
    })
    return contents.map(normalizeLocalContent)
  },

  get: async (id: string): Promise<Content> => {
    const content = await call<Content>('get_content', { contentId: toLocalId(id) })
    return normalizeLocalContent(content)
  },

  create: async (payload: CreateContentPayload): Promise<Content> => {
    const content = await call<Content>('create_content', {
      payload: toLocalPayload(payload),
    })
    notifyLocalMutation()
    return normalizeLocalContent(content)
  },

  update: async (id: string, payload: Partial<ContentPayload>): Promise<Content> => {
    const content = await call<Content>('update_content', {
      contentId: toLocalId(id),
      payload: toLocalPayload(payload),
    })
    notifyLocalMutation()
    return normalizeLocalContent(content)
  },

  remove: async (id: string): Promise<void> => {
    await call<void>('delete_content', { contentId: toLocalId(id) })
    notifyLocalMutation()
  },

  putCard: async (id: string): Promise<Content> => {
    const content = await call<Content>('put_content_card', { contentId: toLocalId(id) })
    notifyLocalMutation()
    return normalizeLocalContent(content)
  },

  deleteCard: async (id: string): Promise<void> => {
    await call<void>('delete_content_card', { contentId: toLocalId(id) })
    notifyLocalMutation()
  },

  createReview: async (id: string, rating: 1 | 2 | 3 | 4): Promise<Content> => {
    const content = await call<Content>('create_content_review', {
      contentId: toLocalId(id),
      rating,
    })
    notifyLocalMutation()
    return normalizeLocalContent(content)
  },

  recordPractice: async (id: string, payload: PracticePayload): Promise<Content> => {
    const content = await call<Content>('record_content_practice', {
      contentId: toLocalId(id),
      payload: deepSnakeKeys(payload),
    })
    notifyLocalMutation()
    return normalizeLocalContent(content)
  },
}
