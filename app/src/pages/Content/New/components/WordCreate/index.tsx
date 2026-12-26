import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, Sparkles, Trash2 } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, ApiError, contentsApi } from '@/api/client'
import { Button, Field, Input, Textarea } from '@dianwo.co/ui'
import type { BreadcrumbItem } from '@/components/Breadcrumbs'
import { CollectionMultiSelect } from '@/components/CollectionMultiSelect'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { TitleBar } from '@/components/TitleBar'
import { WordGenerateDialog } from '@/components/WordGenerateDialog'
import { useApp } from '@/context/AppContext'
import { useSettingsModal } from '@/context/SettingsModalContext'
import { useGoBack } from '@/hooks/useGoBack'
import type { CollectionDetailState } from '@/lib/navigation'
import { useTranslate } from '@/services/i18n'
import { generateWordDetails } from '@/services/llm'
import type {
  Collection,
  SentenceLLMConfig,
  WordCollocation,
  WordDetails,
  WordExample,
  WordGenerateOptions,
  WordInflection,
  WordKind,
  WordSense,
} from '@/types'
import { cx } from '@/utils'
import { formatUpos } from '@/utils/content'
import s from './index.module.less'

const MAX_WORD_LENGTH = 100

const DEFAULT_GENERATE_OPTIONS: WordGenerateOptions = {
  phonetic: true,
  meaning: true,
  inflections: true,
  collocations: true,
  collocationExamples: true,
  collocationLimit: 5,
  examplesPerCollocation: 1,
  examples: true,
  exampleLimit: 3,
  overwriteExamples: false,
  overwrite: true,
}

type DeleteTarget =
  | { type: 'inflection'; index: number; label: string; form: string }
  | { type: 'sense'; index: number; upos: string; phrases: number; examples: number }
  | { type: 'phrase'; senseIndex: number; phraseIndex: number; phrase: string; examples: number }
  | { type: 'collocation'; index: number; phrase: string; examples: number }

const mergeExamples = (existing: WordExample[], incoming: WordExample[]): WordExample[] => {
  const seen = new Set(existing.map((example) => example.sentence.trim().toLowerCase()))
  const next = [...existing]
  for (const example of incoming) {
    const key = example.sentence.trim().toLowerCase()
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    next.push(example)
  }
  return next
}

const mergePhrases = (
  existing: WordSense['phrases'],
  incoming: WordSense['phrases']
): WordSense['phrases'] => {
  const next = existing.map((phrase) => ({ ...phrase, examples: [...phrase.examples] }))
  for (const phrase of incoming) {
    const key = phrase.phrase.trim().toLowerCase()
    const match = next.find((item) => item.phrase.trim().toLowerCase() === key)
    if (match) {
      match.examples = mergeExamples(match.examples, phrase.examples)
    } else {
      next.push({ ...phrase, examples: [...phrase.examples] })
    }
  }
  return next
}

const mergeSenses = (existing: WordSense[], incoming: WordSense[]): WordSense[] => {
  const next = existing.map((sense) => ({
    ...sense,
    phrases: sense.phrases.map((phrase) => ({ ...phrase, examples: [...phrase.examples] })),
  }))
  for (const sense of incoming) {
    const match = next.find(
      (item) =>
        item.upos.trim().toLowerCase() === sense.upos.trim().toLowerCase() &&
        item.translation.trim().toLowerCase() === sense.translation.trim().toLowerCase()
    )
    if (match) {
      match.phrases = mergePhrases(match.phrases, sense.phrases)
    } else {
      next.push({
        ...sense,
        phrases: sense.phrases.map((phrase) => ({ ...phrase, examples: [...phrase.examples] })),
      })
    }
  }
  return next
}

const mergeInflections = (
  existing: WordInflection[],
  incoming: WordInflection[]
): WordInflection[] => {
  const seen = new Set(
    existing.map((item) => `${item.label.trim().toLowerCase()}|${item.form.trim().toLowerCase()}`)
  )
  const next = [...existing]
  for (const item of incoming) {
    const key = `${item.label.trim().toLowerCase()}|${item.form.trim().toLowerCase()}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    next.push(item)
  }
  return next
}

const mergeMeaning = (existing: string, incoming: string | null, overwrite: boolean): string => {
  const value = incoming?.trim()
  if (!value) {
    return existing
  }
  if (overwrite || !existing.trim()) {
    return value
  }
  const parts = existing
    .split('；')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.includes(value)) {
    return existing
  }
  return [...parts, value].join('；')
}

const looksLikePhrase = (value: string): boolean => {
  return /\s/.test(value.trim())
}

const normalizeCollocation = (collocation: WordCollocation): WordCollocation => ({
  ...collocation,
  examples:
    collocation.examples?.length > 0
      ? collocation.examples
      : collocation.example
        ? [{ sentence: collocation.example, translation: collocation.exampleTranslation }]
        : [],
})

const cleanInflections = (items: WordInflection[]): WordInflection[] => {
  return items
    .map((item) => ({ label: item.label.trim(), form: item.form.trim() }))
    .filter((item) => item.label && item.form)
}

const cleanExamples = (items: WordExample[]): WordExample[] => {
  return items
    .map((item) => ({
      sentence: item.sentence.trim(),
      translation: item.translation?.trim() || null,
    }))
    .filter((item) => item.sentence)
}

const cleanCollocations = (items: WordCollocation[]): WordCollocation[] => {
  return items
    .map((item) => {
      const itemExamples = cleanExamples(item.examples)
      const firstExample = itemExamples[0]
      return {
        phrase: item.phrase.trim(),
        meaning: item.meaning?.trim() || null,
        example: firstExample?.sentence ?? null,
        exampleTranslation: firstExample?.translation ?? null,
        examples: itemExamples,
      }
    })
    .filter((item) => item.phrase)
}

const cleanSenses = (items: WordSense[]): WordSense[] => {
  return items
    .map((sense) => ({
      upos: sense.upos.trim(),
      translation: sense.translation.trim(),
      phrases: sense.phrases
        .map((phrase) => ({
          phrase: phrase.phrase.trim(),
          translation: phrase.translation.trim(),
          examples: cleanExamples(phrase.examples),
        }))
        .filter((phrase) => phrase.phrase && phrase.translation),
    }))
    .filter((sense) => sense.upos && sense.translation)
}

interface CreateDraft {
  word?: string
  meaning?: string
  kind?: WordKind
  collectionIds?: string[]
}

interface CreatePayload {
  phonetic: string | null
  meaning: string | null
  senses: WordSense[]
  inflections: WordInflection[]
  collocations: WordCollocation[]
  examples: WordExample[]
}

const WordCreatePage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const draft = useRef(location.state as CreateDraft | null).current
  const collectionParam = searchParams.get('collection')
  const defaultCollectionIds = draft?.collectionIds ?? (collectionParam ? [collectionParam] : [])
  const initialKind: WordKind =
    draft?.kind === 'phrase' || searchParams.get('kind') === 'phrase' ? 'phrase' : 'word'
  const { settings } = useApp()
  const { openSettings } = useSettingsModal()
  const queryClient = useQueryClient()
  const wordInputRef = useRef<HTMLInputElement>(null)

  const [kind, setKind] = useState<WordKind>(initialKind)
  const [kindLocked, setKindLocked] = useState(Boolean(draft?.kind || searchParams.get('kind')))
  const [word, setWord] = useState(draft?.word ?? '')
  const [phonetic, setPhonetic] = useState('')
  const [meaning, setMeaning] = useState(draft?.meaning ?? '')
  const [senses, setSenses] = useState<WordSense[]>([])
  const [inflections, setInflections] = useState<WordInflection[]>([])
  const [collocations, setCollocations] = useState<WordCollocation[]>([])
  const [examples, setExamples] = useState<WordExample[]>([])
  const [collectionIds, setCollectionIds] = useState<string[]>(defaultCollectionIds)
  const [generatedFor, setGeneratedFor] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [continueAdding, setContinueAdding] = useState(false)
  const [generateOpen, setGenerateOpen] = useState(false)
  const [generateOptions, setGenerateOptions] =
    useState<WordGenerateOptions>(DEFAULT_GENERATE_OPTIONS)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)

  const collectionsQuery = useQuery({
    queryKey: ['collections'],
    queryFn: () => api.listCollections(),
  })
  const collections = collectionsQuery.data ?? []

  const llm = useMemo<SentenceLLMConfig | null>(() => {
    const baseUrl = settings.llmBaseUrl.trim()
    const apiKey = settings.llmApiKey.trim()
    const model = settings.llmModel.trim()
    return baseUrl && apiKey && model ? { baseUrl, apiKey, model } : null
  }, [settings.llmApiKey, settings.llmBaseUrl, settings.llmModel])
  const llmAvailable = llm !== null

  const selectedCollections = collectionIds
    .map((collectionId) => collections.find((collection) => collection.id === collectionId))
    .filter((collection): collection is Collection => Boolean(collection))
  const primaryCollection = selectedCollections[0] ?? null
  const backPath = collectionIds[0] ? `/collections/${collectionIds[0]}` : '/collections'
  const goBack = useGoBack(backPath)
  const pageTitle = kind === 'phrase' ? t('words.createPhraseTitle') : t('words.createTitle')
  const breadcrumbs: BreadcrumbItem[] = [{ label: t('collections.title'), to: '/collections' }]
  if (selectedCollections.length > 0) {
    breadcrumbs.push({
      label: selectedCollections.map((collection) => collection.name).join('、'),
      to: primaryCollection ? `/collections/${primaryCollection.id}` : undefined,
      state: primaryCollection
        ? ({ collection: primaryCollection } satisfies CollectionDetailState)
        : undefined,
    })
  } else if (!collectionsQuery.isLoading) {
    breadcrumbs.push({ label: t('collections.uncategorized') })
  }
  breadcrumbs.push({ label: pageTitle })

  const phraseCount = senses.reduce((total, sense) => total + sense.phrases.length, 0)
  const hasDetails =
    Boolean(phonetic.trim()) ||
    inflections.length > 0 ||
    senses.length > 0 ||
    collocations.length > 0 ||
    examples.length > 0
  const detailsSummary =
    kind === 'phrase'
      ? t('words.phraseDetailsSummary', { examples: examples.length })
      : t('words.detailsSummary', {
          inflections: inflections.length,
          senses: senses.length,
          phrases: phraseCount || collocations.length,
        })

  const resetDetails = () => {
    setPhonetic('')
    setSenses([])
    setInflections([])
    setCollocations([])
    setExamples([])
    setGeneratedFor(null)
    setDetailsOpen(false)
  }

  const applyDetails = (
    details: WordDetails,
    target: string,
    nextKind: WordKind,
    options: WordGenerateOptions
  ) => {
    const nextSenses = details.senses ?? []
    const nextCollocations = (details.collocations ?? []).map(normalizeCollocation)
    const overwrite = options.overwrite
    if (nextKind === 'word') {
      if (options.phonetic && details.phonetic) {
        setPhonetic((current) => (overwrite || !current.trim() ? details.phonetic ?? '' : current))
      }
      if (options.meaning) {
        const nextMeaning =
          details.meaning ?? nextSenses.map((sense) => sense.translation).join('；') ?? null
        setMeaning((current) => mergeMeaning(current, nextMeaning, overwrite))
      }
      if (options.inflections) {
        const incoming = details.inflections ?? []
        setInflections((current) =>
          overwrite ? incoming : mergeInflections(current, incoming)
        )
      }
      setSenses((current) => (overwrite ? nextSenses : mergeSenses(current, nextSenses)))
      setCollocations((current) => {
        if (nextSenses.length > 0) {
          return []
        }
        if (overwrite) {
          return nextCollocations
        }
        const next = [...current]
        for (const item of nextCollocations) {
          const match = next.find(
            (existing) =>
              existing.phrase.trim().toLowerCase() === item.phrase.trim().toLowerCase()
          )
          if (match) {
            match.examples = mergeExamples(match.examples, item.examples)
          } else {
            next.push(item)
          }
        }
        return next
      })
      setExamples([])
    } else {
      if (options.meaning) {
        setMeaning((current) => mergeMeaning(current, details.meaning ?? null, overwrite))
      }
      if (options.examples) {
        const incoming = details.examples ?? []
        setExamples((current) =>
          overwrite ? incoming : mergeExamples(current, incoming)
        )
      }
      setSenses([])
      setInflections([])
      setCollocations([])
    }
    setGeneratedFor(target)
    setDetailsOpen(true)
    setError(null)
  }

  const generateMutation = useMutation({
    mutationFn: async ({
      target,
      nextKind,
      options,
    }: {
      target: string
      nextKind: WordKind
      options: WordGenerateOptions
    }) => {
      if (!llmAvailable) {
        throw new Error(t('words.llmRequired'))
      }
      return generateWordDetails(target, llm, nextKind, options)
    },
    onSuccess: (details, variables) => {
      applyDetails(details, variables.target, variables.nextKind, variables.options)
    },
    onError: (nextError) => {
      setError(
        t('words.generateFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    },
  })
  const generating = generateMutation.isPending

  const openGenerate = () => {
    const target = word.trim()
    if (!target) {
      setError(t('words.needWord'))
      return
    }
    if (!llmAvailable) {
      setError(t('words.llmRequired'))
      return
    }
    setError(null)
    setGenerateOpen(true)
  }

  const generate = (options: WordGenerateOptions) => {
    const target = word.trim()
    if (!target) {
      return
    }
    setGenerateOptions(options)
    generateMutation.mutate({ target, nextKind: kind, options })
  }

  const buildPayload = (details?: WordDetails): CreatePayload => {
    if (details) {
      const nextSenses = cleanSenses(details.senses ?? [])
      return {
        phonetic: kind === 'word' ? details.phonetic?.trim() || null : null,
        meaning:
          details.meaning?.trim() ||
          nextSenses.map((sense) => sense.translation).join('；') ||
          null,
        senses: kind === 'word' ? nextSenses : [],
        inflections: kind === 'word' ? cleanInflections(details.inflections ?? []) : [],
        collocations:
          kind === 'word' && nextSenses.length === 0
            ? cleanCollocations((details.collocations ?? []).map(normalizeCollocation))
            : [],
        examples: kind === 'phrase' ? cleanExamples(details.examples ?? []) : [],
      }
    }
    return {
      phonetic: kind === 'word' ? phonetic.trim() || null : null,
      meaning: meaning.trim() || null,
      senses: kind === 'word' ? cleanSenses(senses) : [],
      inflections: kind === 'word' ? cleanInflections(inflections) : [],
      collocations: kind === 'word' ? cleanCollocations(collocations) : [],
      examples: kind === 'phrase' ? cleanExamples(examples) : [],
    }
  }

  const saveMutation = useMutation({
    mutationFn: async ({
      target,
      payload,
    }: {
      target: string
      payload: CreatePayload
      stay: boolean
    }) => {
      const created = await contentsApi.create({
        kind,
        text: target,
        translation: payload.meaning,
        phonetic: payload.phonetic,
        senses: payload.senses,
        inflections: payload.inflections,
        collocations: payload.collocations,
        examples: payload.examples,
        collectionIds: collectionIds,
      })
      return created.id
    },
    onSuccess: (id, variables) => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
      queryClient.invalidateQueries({ queryKey: ['content', id] })
      queryClient.invalidateQueries({ queryKey: ['collections'] })
      toast.success(t('words.added', { word: variables.target }))
      if (variables.stay) {
        setWord('')
        setMeaning('')
        resetDetails()
        setError(null)
        wordInputRef.current?.focus()
        return
      }
      if (collectionIds[0]) {
        navigate(`/collections/${collectionIds[0]}`)
      } else {
        navigate(`/contents/${id}`)
      }
    },
    onError: (nextError) => {
      if (nextError instanceof ApiError && nextError.code === 'duplicate_in_collection') {
        toast.error(nextError.message)
        return
      }
      setError(
        t('words.addFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    },
  })
  const saving = saveMutation.isPending
  const busy = generating || saving

  const save = async (stay: boolean) => {
    const target = word.trim()
    if (!target) {
      setError(t('words.needWord'))
      return
    }
    setContinueAdding(stay)
    setError(null)

    const alreadyGenerated = generatedFor === target
    if (llmAvailable && !alreadyGenerated) {
      try {
        const details = await generateMutation.mutateAsync({
          target,
          nextKind: kind,
          options: generateOptions,
        })
        const payload = buildPayload(details)
        if (meaning.trim()) {
          payload.meaning = meaning.trim()
        }
        if (kind === 'word' && phonetic.trim()) {
          payload.phonetic = phonetic.trim()
        }
        saveMutation.mutate({ target, payload, stay })
        return
      } catch {
        if (!meaning.trim()) {
          return
        }
      }
    }

    saveMutation.mutate({ target, payload: buildPayload(), stay })
  }

  const handleWordChange = (value: string) => {
    setWord(value)
    if (!kindLocked) {
      setKind(looksLikePhrase(value) ? 'phrase' : 'word')
    }
    if (generatedFor && generatedFor !== value.trim()) {
      resetDetails()
      if (!draft?.meaning) {
        setMeaning('')
      }
    }
  }

  const handleKindChange = (nextKind: WordKind) => {
    setKindLocked(true)
    if (nextKind === kind) {
      return
    }
    setKind(nextKind)
    resetDetails()
  }

  const requestDeleteInflection = (index: number) => {
    const item = inflections[index]
    if (!item) {
      return
    }
    setDeleteTarget({ type: 'inflection', index, label: item.label, form: item.form })
  }

  const requestDeleteSense = (index: number) => {
    const sense = senses[index]
    if (!sense) {
      return
    }
    const examples = sense.phrases.reduce(
      (total, phrase) => total + phrase.examples.length,
      0
    )
    setDeleteTarget({
      type: 'sense',
      index,
      upos: sense.upos,
      phrases: sense.phrases.length,
      examples,
    })
  }

  const requestDeletePhrase = (senseIndex: number, phraseIndex: number) => {
    const phrase = senses[senseIndex]?.phrases[phraseIndex]
    if (!phrase) {
      return
    }
    setDeleteTarget({
      type: 'phrase',
      senseIndex,
      phraseIndex,
      phrase: phrase.phrase,
      examples: phrase.examples.length,
    })
  }

  const requestDeleteCollocation = (index: number) => {
    const item = collocations[index]
    if (!item) {
      return
    }
    setDeleteTarget({
      type: 'collocation',
      index,
      phrase: item.phrase,
      examples: item.examples.length,
    })
  }

  const confirmDelete = () => {
    const target = deleteTarget
    if (!target) {
      return
    }
    if (target.type === 'inflection') {
      setInflections((items) => items.filter((_, index) => index !== target.index))
    } else if (target.type === 'sense') {
      setSenses((items) => items.filter((_, index) => index !== target.index))
    } else if (target.type === 'phrase') {
      setSenses((items) =>
        items.map((sense, index) =>
          index === target.senseIndex
            ? {
                ...sense,
                phrases: sense.phrases.filter(
                  (_, phraseIndex) => phraseIndex !== target.phraseIndex
                ),
              }
            : sense
        )
      )
    } else {
      setCollocations((items) => items.filter((_, index) => index !== target.index))
    }
    setDeleteTarget(null)
  }

  let deleteTitle = ''
  let deleteDescription = ''
  if (deleteTarget) {
    if (deleteTarget.type === 'inflection') {
      deleteTitle = t('words.deleteInflectionTitle')
      deleteDescription = t('words.deleteInflectionConfirm', {
        label: deleteTarget.label,
        form: deleteTarget.form,
      })
    } else if (deleteTarget.type === 'sense') {
      deleteTitle = t('words.deleteSenseTitle')
      const upos = formatUpos(deleteTarget.upos) || deleteTarget.upos
      if (deleteTarget.phrases > 0 || deleteTarget.examples > 0) {
        deleteDescription = t('words.deleteSenseConfirmCascade', {
          upos,
          phrases: deleteTarget.phrases,
          examples: deleteTarget.examples,
        })
      } else {
        deleteDescription = t('words.deleteSenseConfirm', { upos })
      }
    } else if (deleteTarget.type === 'phrase') {
      deleteTitle = t('words.deletePhraseTitle')
      if (deleteTarget.examples > 0) {
        deleteDescription = t('words.deletePhraseConfirmCascade', {
          phrase: deleteTarget.phrase,
          examples: deleteTarget.examples,
        })
      } else {
        deleteDescription = t('words.deletePhraseConfirm', {
          phrase: deleteTarget.phrase,
        })
      }
    } else {
      deleteTitle = t('words.deleteCollocationTitle')
      if (deleteTarget.examples > 0) {
        deleteDescription = t('words.deleteCollocationConfirmCascade', {
          phrase: deleteTarget.phrase,
          examples: deleteTarget.examples,
        })
      } else {
        deleteDescription = t('words.deleteCollocationConfirm', {
          phrase: deleteTarget.phrase,
        })
      }
    }
  }

  useEffect(() => {
    wordInputRef.current?.focus()
  }, [])

  return (
    <div className={s.Page}>
      <TitleBar breadcrumbs={breadcrumbs} title={pageTitle} onBack={() => goBack()} />

      <div className={s.Card}>
        <div className={s.Body}>
          <div className={s.KindGroup} role="tablist" aria-label={t('words.kindLabel')}>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'word'}
              className={cx(s.KindOption, kind === 'word' && s.KindOptionActive)}
              onClick={() => handleKindChange('word')}
            >
              {t('words.kindWord')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'phrase'}
              className={cx(s.KindOption, kind === 'phrase' && s.KindOptionActive)}
              onClick={() => handleKindChange('phrase')}
            >
              {t('words.kindPhrase')}
            </button>
          </div>

          <Field
            label={kind === 'phrase' ? t('words.phraseLabel') : t('words.wordLabel')}
            htmlFor="word-create-word"
            hint={
              llmAvailable
                ? t('words.lookupHint')
                : t(kind === 'phrase' ? 'words.phraseHint' : 'words.createManualHint')
            }
          >
            <div className={s.LookupRow}>
              <Input
                ref={wordInputRef}
                id="word-create-word"
                className={s.WordInput}
                value={word}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={MAX_WORD_LENGTH}
                placeholder={
                  kind === 'phrase' ? t('words.phrasePlaceholder') : t('words.addPlaceholder')
                }
                onChange={(event) => handleWordChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') {
                    return
                  }
                  event.preventDefault()
                  if (event.metaKey || event.ctrlKey) {
                    save(false)
                    return
                  }
                  if (llmAvailable && generatedFor !== word.trim()) {
                    openGenerate()
                    return
                  }
                  save(false)
                }}
              />
              {llmAvailable && (
                <Button
                  variant="soft"
                  size="sm"
                  className={s.LookupButton}
                  loading={generating && !saving}
                  disabled={!word.trim() || busy}
                  onClick={() => openGenerate()}
                >
                  {!(generating && !saving) && <Sparkles />}
                  {generating && !saving ? t('library.generating') : t('library.aiGenerate')}
                </Button>
              )}
            </div>
          </Field>

          {!llmAvailable && (
            <p className={s.Hint}>
              {t('words.llmRequired')}{' '}
              <button type="button" className={s.LinkButton} onClick={() => openSettings('models')}>
                {t('words.openSettings')}
              </button>
            </p>
          )}

          <Field label={t('words.meaning')} htmlFor="word-create-meaning">
            <Textarea
              id="word-create-meaning"
              value={meaning}
              rows={3}
              placeholder={
                kind === 'phrase'
                  ? t('words.phraseMeaningPlaceholder')
                  : t('words.meaningPlaceholder')
              }
              onChange={(event) => setMeaning(event.target.value)}
            />
          </Field>

          {kind === 'word' && (generatedFor === word.trim() || Boolean(phonetic.trim())) && (
            <Field
              label={t('words.phonetic')}
              htmlFor="word-create-phonetic"
              labelExtra={t('common.optional')}
            >
              <Input
                id="word-create-phonetic"
                value={phonetic}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={100}
                placeholder="/ˈæpəl/"
                onChange={(event) => setPhonetic(event.target.value)}
              />
            </Field>
          )}

          {hasDetails && (
            <div className={s.Details}>
              <button
                type="button"
                className={s.DetailsToggle}
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                <span>{detailsSummary}</span>
                <ChevronDown className={cx(s.DetailsIcon, detailsOpen && s.DetailsIconOpen)} />
              </button>
              {detailsOpen && (
                <div className={s.DetailsBody}>
                  {kind === 'word' && inflections.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.inflections')}</span>
                      <div className={s.ChipList}>
                        {inflections.map((item, index) => (
                          <span key={`${item.label}-${index}`} className={s.Chip}>
                            <span className={s.ChipLabel}>{item.label}</span>
                            <strong className={s.ChipValue}>{item.form}</strong>
                            <button
                              type="button"
                              className={s.ItemDelete}
                              title={t('common.delete')}
                              aria-label={t('common.delete')}
                              onClick={() => requestDeleteInflection(index)}
                            >
                              <Trash2 />
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {kind === 'word' && senses.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.senses')}</span>
                      <div className={s.SenseList}>
                        {senses.map((sense, index) => (
                          <div key={`${sense.upos}-${index}`} className={s.SenseItem}>
                            <div className={s.SenseHead}>
                              <span className={s.SenseUpos}>
                                {formatUpos(sense.upos) || sense.upos}
                              </span>
                              <span className={s.SenseTranslation}>{sense.translation}</span>
                              <button
                                type="button"
                                className={s.ItemDelete}
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
                                onClick={() => requestDeleteSense(index)}
                              >
                                <Trash2 />
                              </button>
                            </div>
                            {sense.phrases.length > 0 && (
                              <div className={s.PhraseList}>
                                {sense.phrases.map((phrase, phraseIndex) => (
                                  <div
                                    key={`${phrase.phrase}-${phraseIndex}`}
                                    className={s.PhraseItem}
                                  >
                                    <div className={s.PhraseHead}>
                                      <strong className={s.PhraseText}>{phrase.phrase}</strong>
                                      {phrase.translation && (
                                        <span className={s.PhraseTranslation}>
                                          {phrase.translation}
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        className={s.ItemDelete}
                                        title={t('common.delete')}
                                        aria-label={t('common.delete')}
                                        onClick={() => requestDeletePhrase(index, phraseIndex)}
                                      >
                                        <Trash2 />
                                      </button>
                                    </div>
                                    {phrase.examples.length > 0 && (
                                      <div className={s.ExampleList}>
                                        {phrase.examples.map((example, exampleIndex) => (
                                          <div
                                            key={`${example.sentence}-${exampleIndex}`}
                                            className={s.ExampleItem}
                                          >
                                            <p className={s.ExampleSentence}>
                                              {example.sentence}
                                            </p>
                                            {example.translation && (
                                              <span className={s.ExampleTranslation}>
                                                {example.translation}
                                              </span>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {kind === 'word' && senses.length === 0 && collocations.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.collocations')}</span>
                      <div className={s.PhraseList}>
                        {collocations.map((item, index) => (
                          <div key={`${item.phrase}-${index}`} className={s.PhraseItem}>
                            <div className={s.PhraseHead}>
                              <strong className={s.PhraseText}>{item.phrase}</strong>
                              {item.meaning && (
                                <span className={s.PhraseTranslation}>{item.meaning}</span>
                              )}
                              <button
                                type="button"
                                className={s.ItemDelete}
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
                                onClick={() => requestDeleteCollocation(index)}
                              >
                                <Trash2 />
                              </button>
                            </div>
                            {item.examples.length > 0 && (
                              <div className={s.ExampleList}>
                                {item.examples.map((example, exampleIndex) => (
                                  <div
                                    key={`${example.sentence}-${exampleIndex}`}
                                    className={s.ExampleItem}
                                  >
                                    <p className={s.ExampleSentence}>{example.sentence}</p>
                                    {example.translation && (
                                      <span className={s.ExampleTranslation}>
                                        {example.translation}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {kind === 'phrase' && examples.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.examples')}</span>
                      <div className={s.ExampleList}>
                        {examples.map((item, index) => (
                          <div
                            key={`${item.sentence}-${index}`}
                            className={s.ExampleItem}
                          >
                            <p className={s.ExampleSentence}>{item.sentence}</p>
                            {item.translation && (
                              <span className={s.ExampleTranslation}>{item.translation}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <Field label={t('library.collectionLabel')} htmlFor="word-create-collection">
            <CollectionMultiSelect
              id="word-create-collection"
              collections={collections}
              value={collectionIds}
              onChange={setCollectionIds}
              ariaLabel={t('library.collectionLabel')}
            />
          </Field>

          {error && (
            <div className={s.ErrorBanner}>
              <AlertCircle />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className={s.Footer}>
          <Button
            variant="secondary"
            disabled={!word.trim() || busy}
            loading={saving && continueAdding}
            onClick={() => save(true)}
          >
            {t('words.addAndContinue')}
          </Button>
          <Button
            variant="primary"
            disabled={!word.trim() || busy}
            loading={saving && !continueAdding}
            onClick={() => save(false)}
          >
            {saving && !continueAdding
              ? generating
                ? t('library.generating')
                : t('words.addingNow')
              : t('words.addToCollection')}
          </Button>
        </div>
      </div>

      <WordGenerateDialog
        open={generateOpen}
        onOpenChange={setGenerateOpen}
        kind={kind}
        scope="create"
        options={generateOptions}
        onConfirm={(options) => generate(options)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTitle}
        description={deleteDescription}
        confirmLabel={t('common.delete')}
        danger
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}

export default WordCreatePage
