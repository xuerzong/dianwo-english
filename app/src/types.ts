import type {
  KeyboardColors,
  KeyboardSwitchType,
  KeyboardThemeSelection,
} from '@/lib/keyboard-types'

export interface SystemFont {
  name: string
  aliases: string[]
}

export interface SystemFonts {
  all: SystemFont[]
}

export interface Chunk {
  index: number
  text: string
  translation: string | null
  role: string
  role_label: string
  start_char: number | null
  end_char: number | null
}

export type UnitKind = 'chunk' | 'cumulative' | 'full'

export interface Unit {
  index: number
  text: string
  kind: UnitKind
  sentence_index: number
  chunk_indexes: number[]
}

export interface Collection {
  id: string
  name: string
  color: string
  source_collection_id?: string
  source_revision?: number
  fork_mode?: 'copy' | 'snapshot' | 'reference'
  sync_enabled?: boolean
  sentence_count: number
  word_count: number
  created_at: string
  updated_at: string
}

export interface ChunkResponse {
  text: string
  chunks: Chunk[]
  units: Unit[]
  sentence_count: number
}

export interface SpacyStatus {
  available: boolean
  loaded: boolean
  language: string
  model_dir: string
}

export interface KokoroStatus {
  available: boolean
  loaded: boolean
  model_path: string
  voices_path: string
  model_size: number
  voices_size: number
  precision: string
  voices: string[]
  default_voice: string
  default_speed: number
}

export interface ModelStatus {
  data_dir: string
  model_dir: string
  spacy: SpacyStatus
  kokoro: KokoroStatus
}

export interface DownloadStatus {
  status: 'idle' | 'running' | 'done' | 'error'
  kind: string | null
  stage: string
  downloaded: number
  total: number | null
  percent: number | null
  error: string | null
  started_at: string | null
  finished_at: string | null
}

export interface VoicesResponse {
  voices: string[]
  default_voice: string
  default_speed: number
}

export interface HealthResponse {
  status: string
  version: string
  backend: string
  spacy_available: boolean
  spacy_loaded: boolean
  tts_available: boolean
  tts_loaded: boolean
}

export interface BackendInfo {
  dataDir: string
  modelDir: string
  logPath: string
  mode: string
  error: string | null
}

export interface McpStdioConfig {
  command: string
  args: string[]
}

export interface ExportedCollection {
  fileName: string
}

export interface SyncReport {
  cursor: number
  pushedCollections: number
  pushedContents: number
  pulledCollections: number
  pulledContents: number
  logs?: string[]
}

export interface SyncLogEntry {
  id: string
  trigger?: 'manual' | 'auto'
  status: 'success' | 'error'
  startedAt: string
  finishedAt: string
  durationMs: number
  baseUrl: string
  report?: SyncReport
  error?: string
  logs: string[]
}

export interface SyncProgressPayload {
  stage: string
  processed: number
  total: number
  percent: number
}

export type ThemeMode = 'light' | 'dark' | 'system'

export type SettingsTab =
  | 'appearance'
  | 'sound'
  | 'models'
  | 'keyboard'
  | 'updates'
  | 'account'
  | 'cloudSync'

export interface AppSettings {
  voice: string
  speed: number
  theme: ThemeMode
  soundEnabled: boolean
  keyboardTheme: KeyboardThemeSelection
  keyboardColors: KeyboardColors
  keyboardSwitch: KeyboardSwitchType
  keyboardVolume: number
  successVolume: number
  failureVolume: number
  completeVolume: number
  fontFamily: string
  llmBaseUrl: string
  llmApiKey: string
  llmModel: string
  autoCheckUpdates: boolean
}

export interface SentenceLLMConfig {
  base_url: string
  api_key: string
  model: string
}

export type ContentKind = 'word' | 'phrase' | 'sentence'

export interface ContentPayload {
  text: string
  translation?: string | null
  collection_ids?: string[] | null
  chunks?: string[] | null
  chunk_translations?: Array<string | null> | null
  phonetic?: string | null
  upos?: string | string[] | null
  senses?: WordSense[] | null
  language?: string | null
  inflections?: WordInflection[] | null
  collocations?: WordCollocation[] | null
  examples?: WordExample[] | null
}

export interface CreateContentPayload extends ContentPayload {
  kind: ContentKind
}

export interface SentenceTranslation {
  translation: string
  chunk_translations: Array<string | null>
}

export interface PracticePayload {
  accuracy?: number
  duration_seconds?: number
}

export type WordState = 'unadded' | 'learning' | 'review' | 'relearning'
export type WordKind = 'word' | 'phrase'

export interface WordInflection {
  label: string
  form: string
}

export interface WordCollocation {
  phrase: string
  meaning: string | null
  example: string | null
  example_translation: string | null
  examples: WordExample[]
}

export interface WordPhrase {
  phrase: string
  translation: string
  examples: WordExample[]
}

export interface WordSense {
  upos: string
  translation: string
  phrases: WordPhrase[]
}

export interface WordExample {
  sentence: string
  translation: string | null
}

export interface WordGenerateOptions {
  phonetic: boolean
  meaning: boolean
  inflections: boolean
  collocations: boolean
  collocation_examples: boolean
  collocation_limit: number
  examples_per_collocation: number
  examples: boolean
  example_limit: number
  overwrite_examples: boolean
}

export interface WordDetails {
  phonetic: string | null
  meaning: string | null
  senses: WordSense[]
  inflections: WordInflection[]
  collocations: WordCollocation[]
  examples: WordExample[]
}

export interface ContentMeta {
  language?: string | null
  phonetic?: string | null
  upos?: string | string[] | null
  senses?: WordSense[]
  generated_at?: string | null
  inflections?: WordInflection[]
  collocations?: WordCollocation[]
  examples?: WordExample[]
  chunks?: Chunk[]
  units?: Unit[]
}

export interface ContentReview {
  rating: number
  reviewed_at: string
}

export interface ContentCollection {
  id: string
  name: string
  color: string
}

export interface ContentCard {
  state: 'learning' | 'review' | 'relearning'
  due: string
  reps: number
  lapses: number
  last_review: string | null
}

export interface Content {
  id: string
  kind: ContentKind
  collections: ContentCollection[]
  text: string
  lemma: string | null
  text_hash: string | null
  translation: string | null
  practice_count: number
  last_practiced_at: string | null
  best_accuracy: number | null
  meta: ContentMeta
  card: ContentCard | null
  created_at: string
  updated_at: string
  reviews?: ContentReview[]
}

export interface ContentStats {
  total: number
  unadded: number
  due: number
  learning: number
  review: number
}

export interface ActivityDay {
  date: string
  count: number
}

export interface DashboardStats {
  words: number
  sentences: number
  collections: number
  due_words: number
  due_sentences: number
  new_words: number
  new_sentences: number
  reviews_today: number
  activity: ActivityDay[]
}

export interface AuthUser {
  id: string
  name: string
  phoneNumber: string | null
  email: string | null
  avatar: string | null
}

export interface AuthSession {
  token: string
  user: AuthUser
}

export interface AuthAccessToken {
  id: string
  name: string
  token: string
  createdAt: string
  lastUsedAt: string | null
}
