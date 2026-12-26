import type {
  Chunk,
  Content,
  ContentReview,
  Unit,
  WordCollocation,
  WordExample,
  WordInflection,
  WordPhrase,
  WordSense,
  WordState,
} from '@/types'

export interface ParsedContentCard {
  state: WordState
  due: string | null
  reps: number
  lapses: number
  lastReview: string | null
}

export interface ParsedContentMeta {
  language: string | null
  phonetic: string | null
  upos: string[] | null
  senses: WordSense[]
  generatedAt: string | null
  inflections: WordInflection[]
  collocations: WordCollocation[]
  examples: WordExample[]
  chunks: Chunk[]
  units: Unit[]
}

export interface ParsedContent extends Omit<Content, 'meta' | 'card' | 'reviews'> {
  meta: ParsedContentMeta
  card: ParsedContentCard
  reviews: ContentReview[]
}

const parseUpos = (value: string | string[] | null | undefined): string[] | null => {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  const result: string[] = []
  for (const item of list) {
    const trimmed = item.trim()
    if (trimmed && !result.includes(trimmed)) {
      result.push(trimmed)
    }
  }
  return result.length > 0 ? result : null
}

const parseWordExamples = (value: unknown): WordExample[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const examples: WordExample[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    const sentence = typeof record.sentence === 'string' ? record.sentence.trim() : ''
    if (!sentence) {
      continue
    }
    examples.push({
      sentence,
      translation: typeof record.translation === 'string' ? record.translation : null,
    })
  }
  return examples
}

const parseWordPhrases = (value: unknown): WordPhrase[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const phrases: WordPhrase[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    const phrase = typeof record.phrase === 'string' ? record.phrase.trim() : ''
    if (!phrase) {
      continue
    }
    phrases.push({
      phrase,
      translation: typeof record.translation === 'string' ? record.translation : '',
      examples: parseWordExamples(record.examples),
    })
  }
  return phrases
}

const parseWordSenses = (value: unknown): WordSense[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const senses: WordSense[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    const upos = typeof record.upos === 'string' ? record.upos.trim() : ''
    const translation = typeof record.translation === 'string' ? record.translation : ''
    if (!upos || !translation) {
      continue
    }
    senses.push({
      upos,
      translation,
      phrases: parseWordPhrases(record.phrases),
    })
  }
  return senses
}

const UPOS_LABELS: Record<string, string> = {
  noun: '名词(n.)',
  n: '名词(n.)',
  'n.': '名词(n.)',
  verb: '动词(v.)',
  v: '动词(v.)',
  'v.': '动词(v.)',
  adjective: '形容词(adj.)',
  adj: '形容词(adj.)',
  'adj.': '形容词(adj.)',
  adverb: '副词(adv.)',
  adv: '副词(adv.)',
  'adv.': '副词(adv.)',
  pronoun: '代词(pron.)',
  pron: '代词(pron.)',
  'pron.': '代词(pron.)',
  preposition: '介词(prep.)',
  prep: '介词(prep.)',
  'prep.': '介词(prep.)',
  conjunction: '连词(conj.)',
  conj: '连词(conj.)',
  'conj.': '连词(conj.)',
  interjection: '感叹词(int.)',
  int: '感叹词(int.)',
  'int.': '感叹词(int.)',
  numeral: '数词(num.)',
  num: '数词(num.)',
  'num.': '数词(num.)',
  article: '冠词(art.)',
  art: '冠词(art.)',
  'art.': '冠词(art.)',
  determiner: '限定词(det.)',
  det: '限定词(det.)',
  'det.': '限定词(det.)',
  auxiliary: '助动词(aux.)',
  aux: '助动词(aux.)',
  'aux.': '助动词(aux.)',
  'auxiliary verb': '助动词(aux.)',
  'modal verb': '情态动词(modal v.)',
  particle: '小品词(part.)',
  part: '小品词(part.)',
  'part.': '小品词(part.)',
}

export const formatUpos = (value: string): string => {
  const trimmed = value.trim()
  if (!trimmed) {
    return ''
  }
  return UPOS_LABELS[trimmed.toLowerCase()] ?? trimmed
}

export const parseContent = (content: Content): ParsedContent => {
  return {
    ...content,
    collections: content.collections ?? [],
    meta: {
      language: content.meta.language ?? null,
      phonetic: content.meta.phonetic ?? null,
      upos: parseUpos(content.meta.upos),
      senses: parseWordSenses(content.meta.senses),
      generatedAt: content.meta.generatedAt ?? null,
      inflections: content.meta.inflections ?? [],
      collocations: content.meta.collocations ?? [],
      examples: content.meta.examples ?? [],
      chunks: content.meta.chunks ?? [],
      units: content.meta.units ?? [],
    },
    card: content.card
      ? {
          state: content.card.state,
          due: content.card.due,
          reps: content.card.reps,
          lapses: content.card.lapses,
          lastReview: content.card.lastReview,
        }
      : {
          state: 'unadded',
          due: null,
          reps: 0,
          lapses: 0,
          lastReview: null,
        },
    reviews: content.reviews ?? [],
  }
}
