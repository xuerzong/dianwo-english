import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Ellipsis, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, ApiError, contentsApi } from '@/api/client'
import {
  Button,
  CommandSelect,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  Input,
  Spinner,
  Textarea,
} from '@dianwo.co/ui'
import type { BreadcrumbItem } from '@/components/Breadcrumbs'
import { CollectionMultiSelect } from '@/components/CollectionMultiSelect'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { EditorSectionTabs } from '@/components/EditorSectionTabs'
import { TitleBar } from '@/components/TitleBar'
import {
  WordCollocationDialog,
  WordExampleDialog,
  WordInflectionDialog,
  WordPhraseDialog,
  WordSenseDialog,
  type WordCollocationDialogValue,
  type WordPhraseDialogValue,
  type WordSenseDialogValue,
} from '@/components/WordEntryDialogs'
import { WordGenerateDialog, type WordGenerateScope } from '@/components/WordGenerateDialog'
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
  WordExample,
  WordGenerateOptions,
  WordInflection,
  WordKind,
  WordSense,
} from '@/types'
import { formatUpos, parseContent } from '@/utils/content'
import s from './index.module.less'

const normalizeCollocation = (collocation: WordCollocation): WordCollocation => ({
  ...collocation,
  examples:
    collocation.examples?.length > 0
      ? collocation.examples
      : collocation.example
        ? [{ sentence: collocation.example, translation: collocation.exampleTranslation }]
        : [],
})

const mergeExamples = (
  existing: WordExample[],
  incoming: WordExample[],
  overwrite: boolean
): WordExample[] => {
  if (overwrite) {
    return incoming
  }
  const seen = new Set(existing.map((example) => example.sentence.trim().toLowerCase()))
  return [
    ...existing,
    ...incoming.filter((example) => {
      const key = example.sentence.trim().toLowerCase()
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    }),
  ]
}

type EditorSectionKey = 'basic' | 'inflections' | 'senses' | 'collocations' | 'examples'

type ExampleTarget =
  | { type: 'sensePhrase'; senseIndex: number; phraseIndex: number }
  | { type: 'collocation'; collocationIndex: number }
  | { type: 'content' }

interface InflectionDialogState {
  index: number | null
  value: WordInflection
}

interface SenseDialogState {
  index: number | null
  value: WordSenseDialogValue
}

interface PhraseDialogState {
  senseIndex: number
  phraseIndex: number | null
  value: WordPhraseDialogValue
}

interface CollocationDialogState {
  index: number | null
  value: WordCollocationDialogValue
}

interface ExampleDialogState {
  target: ExampleTarget
  index: number | null
  value: WordExample
}

type DeleteConfirmState =
  | { type: 'inflection'; index: number; label: string; form: string }
  | { type: 'sense'; index: number; upos: string; phrases: number; examples: number }
  | { type: 'phrase'; senseIndex: number; phraseIndex: number; phrase: string; examples: number }
  | { type: 'collocation'; index: number; phrase: string; examples: number }
  | { type: 'example'; target: ExampleTarget; index: number; sentence: string }

const EMPTY_INFLECTION: WordInflection = { label: '', form: '' }
const EMPTY_SENSE: WordSenseDialogValue = { upos: '', translation: '' }
const EMPTY_PHRASE: WordPhraseDialogValue = { phrase: '', translation: '' }
const EMPTY_COLLOCATION: WordCollocationDialogValue = { phrase: '', meaning: null }
const EMPTY_EXAMPLE: WordExample = { sentence: '', translation: null }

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

const optionsForScope = (
  scope: WordGenerateScope,
  source: WordGenerateOptions,
  kind: WordKind
): WordGenerateOptions => {
  if (scope === 'basic') {
    return {
      ...source,
      phonetic: kind === 'word' && source.phonetic,
      meaning: source.meaning,
      inflections: false,
      collocations: false,
      examples: false,
    }
  }
  if (scope === 'inflections') {
    return {
      ...source,
      phonetic: false,
      meaning: false,
      inflections: true,
      collocations: false,
      examples: false,
    }
  }
  if (scope === 'senses' || scope === 'collocations') {
    return {
      ...source,
      phonetic: false,
      meaning: false,
      inflections: false,
      examples: false,
    }
  }
  return {
    ...source,
    phonetic: false,
    meaning: false,
    inflections: false,
    collocations: false,
    examples: source.examples,
  }
}

const WordEditorPage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const isEditing = id !== undefined
  const wordId = id ?? ''
  const draft = useRef(
    location.state as {
      word?: string
      meaning?: string
      kind?: WordKind
      collectionIds?: string[]
    } | null
  ).current
  const createDraft = !isEditing ? draft : null
  const collectionParam = searchParams.get('collection')
  const defaultCollectionIds =
    createDraft?.collectionIds ?? (collectionParam ? [collectionParam] : [])
  const kindParam: WordKind =
    createDraft?.kind === 'phrase' || searchParams.get('kind') === 'phrase' ? 'phrase' : 'word'
  const { settings } = useApp()
  const { openSettings } = useSettingsModal()

  const [word, setWord] = useState(createDraft?.word ?? '')
  const [phonetic, setPhonetic] = useState('')
  const [meaning, setMeaning] = useState(createDraft?.meaning ?? '')
  const [kind, setKind] = useState<WordKind>(kindParam)
  const [senses, setSenses] = useState<WordSense[]>([])
  const [activeSenseIndex, setActiveSenseIndex] = useState(0)
  const [inflections, setInflections] = useState<WordInflection[]>([])
  const [collocations, setCollocations] = useState<WordCollocation[]>([])
  const [examples, setExamples] = useState<WordExample[]>([])
  const [generateOptions, setGenerateOptions] =
    useState<WordGenerateOptions>(DEFAULT_GENERATE_OPTIONS)
  const [generateOpen, setGenerateOpen] = useState(false)
  const [generateScope, setGenerateScope] = useState<WordGenerateScope>('basic')
  const [collectionIds, setCollectionIds] = useState<string[]>(defaultCollectionIds)
  const [error, setError] = useState<string | null>(null)
  const [inflectionDialog, setInflectionDialog] = useState<InflectionDialogState | null>(null)
  const [senseDialog, setSenseDialog] = useState<SenseDialogState | null>(null)
  const [phraseDialog, setPhraseDialog] = useState<PhraseDialogState | null>(null)
  const [collocationDialog, setCollocationDialog] = useState<CollocationDialogState | null>(null)
  const [exampleDialog, setExampleDialog] = useState<ExampleDialogState | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null)
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false)
  const [activeSection, setActiveSection] = useState<EditorSectionKey>('basic')
  const [baseline, setBaseline] = useState<string | null>(() =>
    isEditing
      ? null
      : JSON.stringify({
          kind: kindParam,
          word: createDraft?.word ?? '',
          phonetic: '',
          meaning: createDraft?.meaning ?? '',
          collectionIds: defaultCollectionIds,
          inflections: [],
          senses: [],
          collocations: [],
          examples: [],
        })
  )
  const queryClient = useQueryClient()

  const wordQuery = useQuery({
    queryKey: ['content', wordId],
    queryFn: () => contentsApi.get(wordId),
    enabled: isEditing && Boolean(wordId),
    retry: false,
  })
  const collectionsQuery = useQuery({
    queryKey: ['collections'],
    queryFn: () => api.listCollections(),
  })
  const collections = collectionsQuery.data ?? []
  const loading = Boolean(isEditing && wordQuery.isLoading)
  let loadError: string | null = null
  if (isEditing) {
    if (!wordId) {
      loadError = t('words.loadFailed', { message: t('common.unknown') })
    } else if (wordQuery.isError) {
      loadError = t('words.loadFailed', {
        message: wordQuery.error instanceof Error ? wordQuery.error.message : t('common.unknown'),
      })
    }
  }

  const llm = useMemo<SentenceLLMConfig | null>(() => {
    const baseUrl = settings.llmBaseUrl.trim()
    const apiKey = settings.llmApiKey.trim()
    const model = settings.llmModel.trim()
    return baseUrl && apiKey && model ? { baseUrl, apiKey, model } : null
  }, [settings.llmApiKey, settings.llmBaseUrl, settings.llmModel])
  const llmAvailable = llm !== null

  useEffect(() => {
    const next = wordQuery.data
    if (!next) {
      return
    }
    const parsed = parseContent(next)
    const nextCollocations = parsed.meta.collocations.map(normalizeCollocation)
    setWord(parsed.text)
    setPhonetic(parsed.meta.phonetic ?? '')
    setMeaning(parsed.translation ?? '')
    setKind(parsed.kind === 'phrase' ? 'phrase' : 'word')
    setSenses(parsed.meta.senses)
    setActiveSenseIndex(0)
    setInflections(parsed.meta.inflections)
    setCollocations(nextCollocations)
    setExamples(parsed.meta.examples)
    setCollectionIds(parsed.collections.map((collection) => collection.id))
    setBaseline(
      JSON.stringify({
        kind: parsed.kind === 'phrase' ? 'phrase' : 'word',
        word: parsed.text,
        phonetic: parsed.meta.phonetic ?? '',
        meaning: parsed.translation ?? '',
        collectionIds: parsed.collections.map((collection) => collection.id),
        inflections: parsed.meta.inflections,
        senses: parsed.meta.senses,
        collocations: nextCollocations,
        examples: parsed.meta.examples,
      })
    )
  }, [wordQuery.data])

  const backPath =
    isEditing && wordId
      ? `/contents/${wordId}`
      : collectionIds[0]
        ? `/collections/${collectionIds[0]}`
        : '/collections'
  const goBack = useGoBack(backPath)

  const generateMutation = useMutation({
    mutationFn: async ({ options }: { options: WordGenerateOptions; scope: WordGenerateScope }) => {
      if (!llmAvailable) {
        throw new Error(t('words.llmRequired'))
      }
      return generateWordDetails(word.trim(), llm, kind, options)
    },
    onSuccess: (details, { options, scope }) => {
      if (options.phonetic) {
        setPhonetic(details.phonetic ?? '')
      }
      if (options.inflections) {
        setInflections(details.inflections)
      }
      if (kind === 'word') {
        const generatedSenses = details.senses ?? []
        const shouldUpdateSenses = scope === 'senses' || scope === 'collocations'
        if (shouldUpdateSenses && generatedSenses.length > 0) {
          setSenses(generatedSenses)
          setCollocations([])
          setActiveSenseIndex(0)
          setActiveSection('senses')
          setMeaning((current) =>
            current.trim() ? current : generatedSenses.map((sense) => sense.translation).join('；')
          )
        }
        if (options.meaning) {
          setMeaning(
            details.meaning ?? generatedSenses.map((sense) => sense.translation).join('；')
          )
        }
        if (shouldUpdateSenses && options.collocations && generatedSenses.length === 0) {
          const generated = details.collocations.map(normalizeCollocation)
          setCollocations((previous) => {
            const next = previous.map((collocation) => ({
              ...collocation,
              examples: options.overwriteExamples ? [] : collocation.examples,
            }))
            for (const item of generated) {
              const existing = next.find(
                (collocation) =>
                  collocation.phrase.trim().toLowerCase() === item.phrase.trim().toLowerCase()
              )
              if (existing) {
                existing.examples = mergeExamples(existing.examples, item.examples, false)
                if (!existing.meaning && item.meaning) {
                  existing.meaning = item.meaning
                }
              } else {
                next.push(item)
              }
            }
            return next
          })
        }
      } else {
        if (options.meaning) {
          setMeaning(details.meaning ?? '')
        }
        if (options.examples) {
          setExamples((previous) =>
            mergeExamples(previous, details.examples ?? [], options.overwriteExamples)
          )
        }
      }
      setError(null)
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

  const generate = (options: WordGenerateOptions, scope: WordGenerateScope) => {
    if (!word.trim()) {
      setError(t('words.needWord'))
      return
    }
    if (!llmAvailable) {
      setError(t('words.llmRequired'))
      return
    }
    generateMutation.mutate({ options: optionsForScope(scope, options, kind), scope })
  }

  const openGenerate = (scope: WordGenerateScope) => {
    if (scope === 'inflections') {
      generate(generateOptions, scope)
      return
    }
    setGenerateScope(scope)
    setGenerateOpen(true)
  }

  const saveMutation = useMutation({
    mutationFn: async ({
      target,
      payload,
    }: {
      target: string
      payload: {
        phonetic: string | null
        meaning: string | null
        senses: WordSense[]
        inflections: WordInflection[]
        collocations: WordCollocation[]
        examples: WordExample[]
        collectionIds: string[]
      }
    }) => {
      if (isEditing) {
        const updated = await contentsApi.update(wordId, {
          translation: payload.meaning,
          phonetic: payload.phonetic,
          senses: payload.senses,
          inflections: payload.inflections,
          collocations: payload.collocations,
          examples: payload.examples,
          collectionIds: payload.collectionIds,
        })
        return updated.id
      }
      const created = await contentsApi.create({
        kind,
        text: target,
        translation: payload.meaning,
        phonetic: payload.phonetic,
        senses: payload.senses,
        inflections: payload.inflections,
        collocations: payload.collocations,
        examples: payload.examples,
        collectionIds: payload.collectionIds,
      })
      return created.id
    },
    onSuccess: (id) => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
      queryClient.invalidateQueries({ queryKey: ['content', id] })
      queryClient.invalidateQueries({ queryKey: ['collections'] })
      if (isEditing) {
        toast.success(t('common.saveSuccess'))
        if (id !== wordId) {
          navigate(`/contents/${id}`, { replace: true })
        } else {
          goBack()
        }
      } else if (collectionIds[0]) {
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
        t(isEditing ? 'words.saveFailed' : 'words.addFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    },
  })
  const saving = saveMutation.isPending

  const save = () => {
    const target = word.trim()
    if (!target) {
      setError(t('words.needWord'))
      return
    }
    const cleanedInflections = inflections
      .map((item) => ({ label: item.label.trim(), form: item.form.trim() }))
      .filter((item) => item.label && item.form)
    const cleanedCollocations = collocations
      .map((item) => {
        const itemExamples = item.examples
          .map((example) => ({
            sentence: example.sentence.trim(),
            translation: example.translation?.trim() || null,
          }))
          .filter((example) => example.sentence)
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
    const cleanedExamples = examples
      .map((item) => ({
        sentence: item.sentence.trim(),
        translation: item.translation?.trim() || null,
      }))
      .filter((item) => item.sentence)
    const cleanedSenses = senses
      .map((sense) => ({
        upos: sense.upos.trim(),
        translation: sense.translation.trim(),
        phrases: sense.phrases
          .map((phrase) => ({
            phrase: phrase.phrase.trim(),
            translation: phrase.translation.trim(),
            examples: phrase.examples
              .map((example) => ({
                sentence: example.sentence.trim(),
                translation: example.translation?.trim() || null,
              }))
              .filter((example) => example.sentence),
          }))
          .filter((phrase) => phrase.phrase && phrase.translation),
      }))
      .filter((sense) => sense.upos && sense.translation)

    setError(null)
    saveMutation.mutate({
      target,
      payload: {
        phonetic: phonetic.trim() || null,
        meaning: meaning.trim() || null,
        senses: cleanedSenses,
        inflections: cleanedInflections,
        collocations: cleanedCollocations,
        examples: cleanedExamples,
        collectionIds: collectionIds,
      },
    })
  }

  const handleSaveInflection = (value: WordInflection) => {
    const targetIndex = inflectionDialog?.index ?? null
    setInflections((items) =>
      targetIndex === null
        ? [value, ...items]
        : items.map((item, itemIndex) => (itemIndex === targetIndex ? value : item))
    )
    setInflectionDialog(null)
  }

  const handleSaveSense = (value: WordSenseDialogValue) => {
    const targetIndex = senseDialog?.index ?? null
    if (targetIndex === null) {
      setSenses((items) => [{ ...value, phrases: [] }, ...items])
      setActiveSenseIndex(0)
    } else {
      setSenses((items) =>
        items.map((item, itemIndex) => (itemIndex === targetIndex ? { ...item, ...value } : item))
      )
    }
    setSenseDialog(null)
  }

  const handleSavePhrase = (value: WordPhraseDialogValue) => {
    if (!phraseDialog) {
      return
    }
    const { senseIndex, phraseIndex } = phraseDialog
    setSenses((items) =>
      items.map((sense, itemIndex) => {
        if (itemIndex !== senseIndex) {
          return sense
        }
        if (phraseIndex === null) {
          return { ...sense, phrases: [{ ...value, examples: [] }, ...sense.phrases] }
        }
        return {
          ...sense,
          phrases: sense.phrases.map((phrase, index) =>
            index === phraseIndex ? { ...phrase, ...value } : phrase
          ),
        }
      })
    )
    setPhraseDialog(null)
  }

  const handleSaveCollocation = (value: WordCollocationDialogValue) => {
    const targetIndex = collocationDialog?.index ?? null
    if (targetIndex === null) {
      setCollocations((items) => [
        ...items,
        {
          phrase: value.phrase,
          meaning: value.meaning,
          example: null,
          exampleTranslation: null,
          examples: [],
        },
      ])
    } else {
      setCollocations((items) =>
        items.map((item, itemIndex) => (itemIndex === targetIndex ? { ...item, ...value } : item))
      )
    }
    setCollocationDialog(null)
  }

  const handleSaveExample = (value: WordExample) => {
    if (!exampleDialog) {
      return
    }
    const { target, index: targetIndex } = exampleDialog
    if (target.type === 'sensePhrase') {
      setSenses((items) =>
        items.map((sense, senseIndex) => {
          if (senseIndex !== target.senseIndex) {
            return sense
          }
          return {
            ...sense,
            phrases: sense.phrases.map((phrase, phraseIndex) => {
              if (phraseIndex !== target.phraseIndex) {
                return phrase
              }
              return {
                ...phrase,
                examples:
                  targetIndex === null
                    ? [value, ...phrase.examples]
                    : phrase.examples.map((example, exampleIndex) =>
                        exampleIndex === targetIndex ? value : example
                      ),
              }
            }),
          }
        })
      )
    } else if (target.type === 'collocation') {
      setCollocations((items) =>
        items.map((item, itemIndex) => {
          if (itemIndex !== target.collocationIndex) {
            return item
          }
          return {
            ...item,
            examples:
              targetIndex === null
                ? [...item.examples, value]
                : item.examples.map((example, exampleIndex) =>
                    exampleIndex === targetIndex ? value : example
                  ),
          }
        })
      )
    } else {
      setExamples((items) =>
        targetIndex === null
          ? [...items, value]
          : items.map((example, exampleIndex) => (exampleIndex === targetIndex ? value : example))
      )
    }
    setExampleDialog(null)
  }

  const performDeleteExample = (target: ExampleTarget, exampleIndex: number) => {
    if (target.type === 'sensePhrase') {
      setSenses((items) =>
        items.map((sense, senseIndex) => {
          if (senseIndex !== target.senseIndex) {
            return sense
          }
          return {
            ...sense,
            phrases: sense.phrases.map((phrase, phraseIndex) => {
              if (phraseIndex !== target.phraseIndex) {
                return phrase
              }
              return {
                ...phrase,
                examples: phrase.examples.filter((_, index) => index !== exampleIndex),
              }
            }),
          }
        })
      )
      return
    }
    if (target.type === 'collocation') {
      setCollocations((items) =>
        items.map((item, itemIndex) => {
          if (itemIndex !== target.collocationIndex) {
            return item
          }
          return {
            ...item,
            examples: item.examples.filter((_, index) => index !== exampleIndex),
          }
        })
      )
      return
    }
    setExamples((items) => items.filter((_, index) => index !== exampleIndex))
  }

  const requestDeleteInflection = (targetIndex: number) => {
    const inflection = inflections[targetIndex]
    if (!inflection) {
      return
    }
    setDeleteConfirm({
      type: 'inflection',
      index: targetIndex,
      label: inflection.label,
      form: inflection.form,
    })
  }

  const requestDeleteExample = (target: ExampleTarget, exampleIndex: number) => {
    let example: WordExample | undefined
    if (target.type === 'sensePhrase') {
      example = senses[target.senseIndex]?.phrases[target.phraseIndex]?.examples[exampleIndex]
    } else if (target.type === 'collocation') {
      example = collocations[target.collocationIndex]?.examples[exampleIndex]
    } else {
      example = examples[exampleIndex]
    }
    if (!example) {
      return
    }
    setDeleteConfirm({
      type: 'example',
      target,
      index: exampleIndex,
      sentence: example.sentence,
    })
  }

  const performDeleteSense = (targetIndex: number) => {
    const next = senses.filter((_, index) => index !== targetIndex)
    setSenses(next)
    setActiveSenseIndex(Math.max(0, Math.min(targetIndex, next.length - 1)))
  }

  const requestDeleteSense = (targetIndex: number) => {
    const sense = senses[targetIndex]
    if (!sense) {
      return
    }
    const examples = sense.phrases.reduce((total, phrase) => total + phrase.examples.length, 0)
    setDeleteConfirm({
      type: 'sense',
      index: targetIndex,
      upos: sense.upos,
      phrases: sense.phrases.length,
      examples,
    })
  }

  const performDeletePhrase = (senseIndex: number, phraseIndex: number) => {
    setSenses((items) =>
      items.map((sense, itemIndex) => {
        if (itemIndex !== senseIndex) {
          return sense
        }
        return {
          ...sense,
          phrases: sense.phrases.filter((_, index) => index !== phraseIndex),
        }
      })
    )
  }

  const requestDeletePhrase = (senseIndex: number, phraseIndex: number) => {
    const phrase = senses[senseIndex]?.phrases[phraseIndex]
    if (!phrase) {
      return
    }
    setDeleteConfirm({
      type: 'phrase',
      senseIndex,
      phraseIndex,
      phrase: phrase.phrase,
      examples: phrase.examples.length,
    })
  }

  const performDeleteCollocation = (targetIndex: number) => {
    setCollocations((items) => items.filter((_, index) => index !== targetIndex))
  }

  const requestDeleteCollocation = (targetIndex: number) => {
    const collocation = collocations[targetIndex]
    if (!collocation) {
      return
    }
    setDeleteConfirm({
      type: 'collocation',
      index: targetIndex,
      phrase: collocation.phrase,
      examples: collocation.examples.length,
    })
  }

  const handleConfirmDelete = () => {
    const target = deleteConfirm
    if (!target) {
      return
    }
    if (target.type === 'inflection') {
      setInflections((items) => items.filter((_, itemIndex) => itemIndex !== target.index))
    } else if (target.type === 'sense') {
      performDeleteSense(target.index)
    } else if (target.type === 'phrase') {
      performDeletePhrase(target.senseIndex, target.phraseIndex)
    } else if (target.type === 'collocation') {
      performDeleteCollocation(target.index)
    } else {
      performDeleteExample(target.target, target.index)
    }
    setDeleteConfirm(null)
  }

  const handleDeleteCollocationFromDialog = () => {
    if (!collocationDialog || collocationDialog.index === null) {
      return
    }
    const targetIndex = collocationDialog.index
    setCollocationDialog(null)
    requestDeleteCollocation(targetIndex)
  }

  const currentSenseIndex = Math.min(activeSenseIndex, Math.max(senses.length - 1, 0))
  const activeSense = senses[currentSenseIndex] ?? null
  const editorSections = useMemo<Array<{ key: EditorSectionKey; label: string }>>(() => {
    if (kind === 'phrase') {
      return [
        { key: 'basic', label: t('words.sectionBasic') },
        { key: 'examples', label: t('words.examples') },
      ]
    }
    const items: Array<{ key: EditorSectionKey; label: string }> = [
      { key: 'basic', label: t('words.sectionBasic') },
      { key: 'inflections', label: t('words.inflections') },
      { key: 'senses', label: t('words.senses') },
    ]
    if (senses.length === 0) {
      items.push({ key: 'collocations', label: t('words.collocations') })
    }
    return items
  }, [kind, senses.length, t])

  useEffect(() => {
    if (!editorSections.some((section) => section.key === activeSection)) {
      setActiveSection('basic')
    }
  }, [activeSection, editorSections])

  const selectedCollections = collectionIds
    .map((collectionId) => collections.find((collection) => collection.id === collectionId))
    .filter((collection): collection is Collection => Boolean(collection))
  const primaryCollection = selectedCollections[0] ?? null
  const editorTitle = isEditing
    ? kind === 'phrase'
      ? t('words.editPhraseTitle')
      : t('words.editTitle')
    : kind === 'phrase'
      ? t('words.newPhraseTitle')
      : t('words.newTitle')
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
  breadcrumbs.push({ label: editorTitle })

  const currentSnapshot = JSON.stringify({
    kind,
    word,
    phonetic,
    meaning,
    collectionIds,
    inflections,
    senses,
    collocations,
    examples,
  })
  const isDirty = baseline !== null && currentSnapshot !== baseline

  let deleteConfirmTitle = ''
  let deleteConfirmDescription = ''
  if (deleteConfirm) {
    if (deleteConfirm.type === 'inflection') {
      deleteConfirmTitle = t('words.deleteInflectionTitle')
      deleteConfirmDescription = t('words.deleteInflectionConfirm', {
        label: deleteConfirm.label,
        form: deleteConfirm.form,
      })
    } else if (deleteConfirm.type === 'sense') {
      deleteConfirmTitle = t('words.deleteSenseTitle')
      const upos = formatUpos(deleteConfirm.upos) || deleteConfirm.upos
      if (deleteConfirm.phrases > 0 || deleteConfirm.examples > 0) {
        deleteConfirmDescription = t('words.deleteSenseConfirmCascade', {
          upos,
          phrases: deleteConfirm.phrases,
          examples: deleteConfirm.examples,
        })
      } else {
        deleteConfirmDescription = t('words.deleteSenseConfirm', { upos })
      }
    } else if (deleteConfirm.type === 'phrase') {
      deleteConfirmTitle = t('words.deletePhraseTitle')
      if (deleteConfirm.examples > 0) {
        deleteConfirmDescription = t('words.deletePhraseConfirmCascade', {
          phrase: deleteConfirm.phrase,
          examples: deleteConfirm.examples,
        })
      } else {
        deleteConfirmDescription = t('words.deletePhraseConfirm', {
          phrase: deleteConfirm.phrase,
        })
      }
    } else if (deleteConfirm.type === 'collocation') {
      deleteConfirmTitle = t('words.deleteCollocationTitle')
      if (deleteConfirm.examples > 0) {
        deleteConfirmDescription = t('words.deleteCollocationConfirmCascade', {
          phrase: deleteConfirm.phrase,
          examples: deleteConfirm.examples,
        })
      } else {
        deleteConfirmDescription = t('words.deleteCollocationConfirm', {
          phrase: deleteConfirm.phrase,
        })
      }
    } else {
      deleteConfirmTitle = t('words.deleteExampleTitle')
      deleteConfirmDescription = t('words.deleteExampleConfirm', {
        sentence: deleteConfirm.sentence,
      })
    }
  }

  const handleBack = () => {
    if (isDirty) {
      setLeaveConfirmOpen(true)
      return
    }
    goBack()
  }

  let sectionAction: React.ReactNode = null
  if (activeSection === 'inflections') {
    sectionAction = (
      <Button
        variant="primary"
        size="sm"
        className={s.HeaderAction}
        onClick={() => setInflectionDialog({ index: null, value: { ...EMPTY_INFLECTION } })}
      >
        <Plus />
        {t('words.addInflection')}
      </Button>
    )
  } else if (activeSection === 'senses') {
    sectionAction = (
      <Button
        variant="primary"
        size="sm"
        className={s.HeaderAction}
        onClick={() => setSenseDialog({ index: null, value: { ...EMPTY_SENSE } })}
      >
        <Plus />
        {t('words.addSense')}
      </Button>
    )
  } else if (activeSection === 'collocations') {
    sectionAction = (
      <Button
        variant="ghost"
        size="sm"
        className={s.HeaderAction}
        onClick={() => setCollocationDialog({ index: null, value: { ...EMPTY_COLLOCATION } })}
      >
        <Plus />
        {t('words.addCollocation')}
      </Button>
    )
  } else if (activeSection === 'examples') {
    sectionAction = (
      <Button
        variant="soft"
        size="sm"
        className={s.HeaderAction}
        onClick={() =>
          setExampleDialog({
            target: { type: 'content' },
            index: null,
            value: { ...EMPTY_EXAMPLE },
          })
        }
      >
        <Plus />
        {t('words.addExample')}
      </Button>
    )
  }

  return (
    <div className={s.Page}>
      <TitleBar
        breadcrumbs={breadcrumbs}
        title={editorTitle}
        onBack={() => handleBack()}
        actions={
          !loading && !loadError ? (
            <>
              {isDirty && <span className={s.Unsaved}>{t('words.unsavedIndicator')}</span>}
              <Button
                variant="primary"
                size="sm"
                loading={saving}
                disabled={!word.trim() || (isEditing && !isDirty)}
                onClick={() => save()}
              >
                {saving ? t('words.saving') : t('common.save')}
              </Button>
            </>
          ) : undefined
        }
      />

      <div className={s.Card}>
        {loading && (
          <div className={s.Loading}>
            <Spinner className={s.Spin} />
            <span>{t('common.loading')}</span>
          </div>
        )}

        {!loading && loadError && (
          <div className={s.LoadError}>
            <AlertCircle />
            <p>{loadError}</p>
            <Button variant="ghost" onClick={goBack}>
              {t('common.back')}
            </Button>
          </div>
        )}

        {!loading && !loadError && (
          <>
            <EditorSectionTabs
              items={editorSections}
              active={activeSection}
              onChange={(key) => setActiveSection(key as EditorSectionKey)}
              actions={sectionAction}
            />
            <div className={s.Body}>
              {activeSection === 'basic' && (
                <>
                  <Field label={t('words.kindLabel')} htmlFor="word-editor-kind">
                    <CommandSelect
                      id="word-editor-kind"
                      value={kind}
                      options={[
                        { value: 'word', label: t('words.kindWord') },
                        { value: 'phrase', label: t('words.kindPhrase') },
                      ]}
                      onValueChange={(value) => setKind(value === 'phrase' ? 'phrase' : 'word')}
                      ariaLabel={t('words.kindLabel')}
                      disabled={isEditing}
                    />
                  </Field>

                  <Field
                    label={kind === 'phrase' ? t('words.phraseLabel') : t('words.wordLabel')}
                    htmlFor="word-editor-word"
                    hint={kind === 'phrase' ? t('words.phraseHint') : t('words.wordHint')}
                  >
                    <Input
                      id="word-editor-word"
                      value={word}
                      autoFocus={!isEditing}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={isEditing}
                      maxLength={100}
                      placeholder={
                        kind === 'phrase' ? t('words.phrasePlaceholder') : t('words.addPlaceholder')
                      }
                      onChange={(event) => setWord(event.target.value)}
                    />
                  </Field>

                  <div className={s.GenerateRow}>
                    <Button
                      variant="soft"
                      size="sm"
                      loading={generating}
                      disabled={!llmAvailable || !word.trim()}
                      onClick={() => openGenerate('basic')}
                    >
                      {!generating && <Sparkles />}
                      {generating
                        ? t('words.generating')
                        : isEditing
                          ? t('words.generate')
                          : t('words.generateNew')}
                    </Button>
                    {!llmAvailable && (
                      <p className={s.Hint}>
                        {t('words.llmRequired')}{' '}
                        <button
                          type="button"
                          className={s.LinkButton}
                          onClick={() => openSettings('models')}
                        >
                          {t('words.openSettings')}
                        </button>
                      </p>
                    )}
                  </div>

                  {kind === 'word' && (
                    <Field label={t('words.phonetic')} htmlFor="word-editor-phonetic">
                      <Input
                        id="word-editor-phonetic"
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

                  <Field label={t('words.meaning')} htmlFor="word-editor-meaning">
                    <Textarea
                      id="word-editor-meaning"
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

                  <Field label={t('library.collectionLabel')} htmlFor="word-editor-collection">
                    <CollectionMultiSelect
                      id="word-editor-collection"
                      collections={collections}
                      value={collectionIds}
                      onChange={setCollectionIds}
                      ariaLabel={t('library.collectionLabel')}
                    />
                  </Field>
                </>
              )}

              {kind === 'word' && (
                <>
                  {activeSection === 'inflections' && (
                    <section className={s.Section}>
                      <div className={s.GenerateRow}>
                        <Button
                          variant="soft"
                          size="sm"
                          loading={generating}
                          disabled={!llmAvailable || !word.trim()}
                          onClick={() => openGenerate('inflections')}
                        >
                          {!generating && <Sparkles />}
                          {generating
                            ? t('words.generating')
                            : isEditing
                              ? t('words.generate')
                              : t('words.generateNew')}
                        </Button>
                        {!llmAvailable && (
                          <p className={s.Hint}>
                            {t('words.llmRequired')}{' '}
                            <button
                              type="button"
                              className={s.LinkButton}
                              onClick={() => openSettings('models')}
                            >
                              {t('words.openSettings')}
                            </button>
                          </p>
                        )}
                      </div>
                      {inflections.length === 0 ? (
                        <p className={s.Muted}>{t('words.noInflections')}</p>
                      ) : (
                        <div className={s.InflectionList}>
                          {inflections.map((inflection, index) => (
                            <div key={index} className={s.InflectionItem}>
                              <div className={s.InflectionText}>
                                <strong className={s.InflectionLabel}>{inflection.label}</strong>
                                <span className={s.InflectionForm}>{inflection.form}</span>
                              </div>
                              <div className={s.InflectionActions}>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      icon
                                      size="sm"
                                      title={t('common.more')}
                                      aria-label={t('common.more')}
                                    >
                                      <Ellipsis />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        setInflectionDialog({
                                          index,
                                          value: { ...inflection },
                                        })
                                      }
                                    >
                                      <Pencil />
                                      {t('common.edit')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="danger"
                                      onSelect={() => requestDeleteInflection(index)}
                                    >
                                      <Trash2 />
                                      {t('words.remove')}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {activeSection === 'senses' && (
                    <section className={s.Section}>
                      <div className={s.GenerateRow}>
                        <Button
                          variant="soft"
                          size="sm"
                          loading={generating}
                          disabled={!llmAvailable || !word.trim()}
                          onClick={() => openGenerate('senses')}
                        >
                          {!generating && <Sparkles />}
                          {generating
                            ? t('words.generating')
                            : isEditing
                              ? t('words.generate')
                              : t('words.generateNew')}
                        </Button>
                        {!llmAvailable && (
                          <p className={s.Hint}>
                            {t('words.llmRequired')}{' '}
                            <button
                              type="button"
                              className={s.LinkButton}
                              onClick={() => openSettings('models')}
                            >
                              {t('words.openSettings')}
                            </button>
                          </p>
                        )}
                      </div>
                      {senses.length === 0 ? (
                        <p className={s.Muted}>{t('words.noSenses')}</p>
                      ) : (
                        <>
                          <div className={s.SenseBar}>
                            <div
                              className={s.SenseTabs}
                              role="tablist"
                              aria-label={t('words.senses')}
                            >
                              {senses.map((sense, index) => (
                                <button
                                  key={index}
                                  type="button"
                                  role="tab"
                                  aria-selected={index === currentSenseIndex}
                                  className={s.SenseTab}
                                  onClick={() => setActiveSenseIndex(index)}
                                >
                                  {formatUpos(sense.upos) || t('words.newSenseTab')}
                                </button>
                              ))}
                            </div>
                            {activeSense && (
                              <div className={s.SenseActions}>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      icon
                                      size="sm"
                                      title={t('common.more')}
                                      aria-label={t('common.more')}
                                    >
                                      <Ellipsis />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        setSenseDialog({
                                          index: currentSenseIndex,
                                          value: {
                                            upos: activeSense.upos,
                                            translation: activeSense.translation,
                                          },
                                        })
                                      }
                                    >
                                      <Pencil />
                                      {t('common.edit')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="danger"
                                      onSelect={() => requestDeleteSense(currentSenseIndex)}
                                    >
                                      <Trash2 />
                                      {t('words.remove')}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            )}
                          </div>
                          {activeSense && (
                            <div className={s.SenseBody}>
                              <p className={s.SenseTranslation}>{activeSense.translation}</p>
                              <div className={s.SubHead}>
                                <span className={s.SubLabel}>{t('words.phraseLabel')}</span>
                                <Button
                                  variant="soft"
                                  size="sm"
                                  onClick={() =>
                                    setPhraseDialog({
                                      senseIndex: currentSenseIndex,
                                      phraseIndex: null,
                                      value: { ...EMPTY_PHRASE },
                                    })
                                  }
                                >
                                  <Plus />
                                  {t('words.addPhrase')}
                                </Button>
                              </div>
                              <div className={s.PhraseList}>
                                {activeSense.phrases.length === 0 ? (
                                  <p className={s.Muted}>{t('words.noPhrases')}</p>
                                ) : (
                                  activeSense.phrases.map((phrase, phraseIndex) => (
                                    <article key={phraseIndex} className={s.Phrase}>
                                      <div className={s.EntryRow}>
                                        <div className={s.EntryMain}>
                                          <strong className={s.EntryTitle}>{phrase.phrase}</strong>
                                          <span className={s.EntryText}>{phrase.translation}</span>
                                        </div>
                                        <div className={s.EntryActions}>
                                          <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                              <Button
                                                variant="ghost"
                                                icon
                                                size="sm"
                                                title={t('common.more')}
                                                aria-label={t('common.more')}
                                              >
                                                <Ellipsis />
                                              </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end">
                                              <DropdownMenuItem
                                                onSelect={() =>
                                                  setPhraseDialog({
                                                    senseIndex: currentSenseIndex,
                                                    phraseIndex,
                                                    value: {
                                                      phrase: phrase.phrase,
                                                      translation: phrase.translation,
                                                    },
                                                  })
                                                }
                                              >
                                                <Pencil />
                                                {t('common.edit')}
                                              </DropdownMenuItem>
                                              <DropdownMenuItem
                                                variant="danger"
                                                onSelect={() =>
                                                  requestDeletePhrase(
                                                    currentSenseIndex,
                                                    phraseIndex
                                                  )
                                                }
                                              >
                                                <Trash2 />
                                                {t('words.remove')}
                                              </DropdownMenuItem>
                                            </DropdownMenuContent>
                                          </DropdownMenu>
                                        </div>
                                      </div>
                                      <div className={s.ExampleList}>
                                        {phrase.examples.map((example, exampleIndex) => (
                                          <div key={exampleIndex} className={s.EntryItem}>
                                            <div className={s.EntryMain}>
                                              <span className={s.ExampleSentence}>
                                                {example.sentence}
                                              </span>
                                              {example.translation && (
                                                <span className={s.EntryText}>
                                                  {example.translation}
                                                </span>
                                              )}
                                            </div>
                                            <div className={s.EntryActions}>
                                              <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                  <Button
                                                    variant="ghost"
                                                    icon
                                                    size="sm"
                                                    title={t('common.more')}
                                                    aria-label={t('common.more')}
                                                  >
                                                    <Ellipsis />
                                                  </Button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent align="end">
                                                  <DropdownMenuItem
                                                    onSelect={() =>
                                                      setExampleDialog({
                                                        target: {
                                                          type: 'sensePhrase',
                                                          senseIndex: currentSenseIndex,
                                                          phraseIndex,
                                                        },
                                                        index: exampleIndex,
                                                        value: { ...example },
                                                      })
                                                    }
                                                  >
                                                    <Pencil />
                                                    {t('common.edit')}
                                                  </DropdownMenuItem>
                                                  <DropdownMenuItem
                                                    variant="danger"
                                                    onSelect={() =>
                                                      requestDeleteExample(
                                                        {
                                                          type: 'sensePhrase',
                                                          senseIndex: currentSenseIndex,
                                                          phraseIndex,
                                                        },
                                                        exampleIndex
                                                      )
                                                    }
                                                  >
                                                    <Trash2 />
                                                    {t('words.remove')}
                                                  </DropdownMenuItem>
                                                </DropdownMenuContent>
                                              </DropdownMenu>
                                            </div>
                                          </div>
                                        ))}
                                        <Button
                                          variant="soft"
                                          size="sm"
                                          onClick={() =>
                                            setExampleDialog({
                                              target: {
                                                type: 'sensePhrase',
                                                senseIndex: currentSenseIndex,
                                                phraseIndex,
                                              },
                                              index: null,
                                              value: { ...EMPTY_EXAMPLE },
                                            })
                                          }
                                        >
                                          <Plus />
                                          {t('words.addCollocationExample')}
                                        </Button>
                                      </div>
                                    </article>
                                  ))
                                )}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </section>
                  )}

                  {senses.length === 0 && activeSection === 'collocations' && (
                    <section className={s.Section}>
                      <div className={s.GenerateRow}>
                        <Button
                          variant="soft"
                          size="sm"
                          loading={generating}
                          disabled={!llmAvailable || !word.trim()}
                          onClick={() => openGenerate('collocations')}
                        >
                          {!generating && <Sparkles />}
                          {generating
                            ? t('words.generating')
                            : isEditing
                              ? t('words.generate')
                              : t('words.generateNew')}
                        </Button>
                        {!llmAvailable && (
                          <p className={s.Hint}>
                            {t('words.llmRequired')}{' '}
                            <button
                              type="button"
                              className={s.LinkButton}
                              onClick={() => openSettings('models')}
                            >
                              {t('words.openSettings')}
                            </button>
                          </p>
                        )}
                      </div>
                      {collocations.length === 0 ? (
                        <p className={s.Muted}>{t('words.noCollocations')}</p>
                      ) : (
                        <div className={s.CollocationList}>
                          {collocations.map((collocation, index) => (
                            <article key={index} className={s.Collocation}>
                              <div className={s.EntryRow}>
                                <div className={s.EntryMain}>
                                  <strong className={s.EntryTitle}>{collocation.phrase}</strong>
                                  {collocation.meaning && (
                                    <span className={s.EntryText}>{collocation.meaning}</span>
                                  )}
                                </div>
                                <div className={s.EntryActions}>
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        icon
                                        size="sm"
                                        title={t('common.more')}
                                        aria-label={t('common.more')}
                                      >
                                        <Ellipsis />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          setCollocationDialog({
                                            index,
                                            value: {
                                              phrase: collocation.phrase,
                                              meaning: collocation.meaning,
                                            },
                                          })
                                        }
                                      >
                                        <Pencil />
                                        {t('common.edit')}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        variant="danger"
                                        onSelect={() => requestDeleteCollocation(index)}
                                      >
                                        <Trash2 />
                                        {t('words.remove')}
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </div>
                              <div className={s.ExampleList}>
                                {collocation.examples.map((example, exampleIndex) => (
                                  <div key={exampleIndex} className={s.EntryItem}>
                                    <div className={s.EntryMain}>
                                      <span className={s.ExampleSentence}>{example.sentence}</span>
                                      {example.translation && (
                                        <span className={s.EntryText}>{example.translation}</span>
                                      )}
                                    </div>
                                    <div className={s.EntryActions}>
                                      <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                          <Button
                                            variant="ghost"
                                            icon
                                            size="sm"
                                            title={t('common.more')}
                                            aria-label={t('common.more')}
                                          >
                                            <Ellipsis />
                                          </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end">
                                          <DropdownMenuItem
                                            onSelect={() =>
                                              setExampleDialog({
                                                target: {
                                                  type: 'collocation',
                                                  collocationIndex: index,
                                                },
                                                index: exampleIndex,
                                                value: { ...example },
                                              })
                                            }
                                          >
                                            <Pencil />
                                            {t('common.edit')}
                                          </DropdownMenuItem>
                                          <DropdownMenuItem
                                            variant="danger"
                                            onSelect={() =>
                                              requestDeleteExample(
                                                { type: 'collocation', collocationIndex: index },
                                                exampleIndex
                                              )
                                            }
                                          >
                                            <Trash2 />
                                            {t('words.remove')}
                                          </DropdownMenuItem>
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    </div>
                                  </div>
                                ))}
                                <Button
                                  variant="soft"
                                  size="sm"
                                  onClick={() =>
                                    setExampleDialog({
                                      target: { type: 'collocation', collocationIndex: index },
                                      index: null,
                                      value: { ...EMPTY_EXAMPLE },
                                    })
                                  }
                                >
                                  <Plus />
                                  {t('words.addCollocationExample')}
                                </Button>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>
                  )}
                </>
              )}

              {kind === 'phrase' && activeSection === 'examples' && (
                <section className={s.Section}>
                  <div className={s.GenerateRow}>
                    <Button
                      variant="soft"
                      size="sm"
                      loading={generating}
                      disabled={!llmAvailable || !word.trim()}
                      onClick={() => openGenerate('examples')}
                    >
                      {!generating && <Sparkles />}
                      {generating
                        ? t('words.generating')
                        : isEditing
                          ? t('words.generate')
                          : t('words.generateNew')}
                    </Button>
                    {!llmAvailable && (
                      <p className={s.Hint}>
                        {t('words.llmRequired')}{' '}
                        <button
                          type="button"
                          className={s.LinkButton}
                          onClick={() => openSettings('models')}
                        >
                          {t('words.openSettings')}
                        </button>
                      </p>
                    )}
                  </div>
                  {examples.length === 0 ? (
                    <p className={s.Muted}>{t('words.noExamples')}</p>
                  ) : (
                    <div className={s.EntryList}>
                      {examples.map((example, index) => (
                        <div key={index} className={s.EntryItem}>
                          <div className={s.EntryMain}>
                            <span className={s.ExampleSentence}>{example.sentence}</span>
                            {example.translation && (
                              <span className={s.EntryText}>{example.translation}</span>
                            )}
                          </div>
                          <div className={s.EntryActions}>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  icon
                                  size="sm"
                                  title={t('common.more')}
                                  aria-label={t('common.more')}
                                >
                                  <Ellipsis />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  onSelect={() =>
                                    setExampleDialog({
                                      target: { type: 'content' },
                                      index,
                                      value: { ...example },
                                    })
                                  }
                                >
                                  <Pencil />
                                  {t('common.edit')}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  variant="danger"
                                  onSelect={() => requestDeleteExample({ type: 'content' }, index)}
                                >
                                  <Trash2 />
                                  {t('words.remove')}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {error && (
                <div className={s.ErrorBanner}>
                  <AlertCircle />
                  <span>{error}</span>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <WordGenerateDialog
        open={generateOpen}
        onOpenChange={setGenerateOpen}
        kind={kind}
        scope={generateScope}
        options={generateOptions}
        onConfirm={(options) => {
          setGenerateOptions(options)
          generate(options, generateScope)
        }}
      />

      <WordInflectionDialog
        open={inflectionDialog !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setInflectionDialog(null)
          }
        }}
        editing={inflectionDialog !== null && inflectionDialog.index !== null}
        value={inflectionDialog?.value ?? EMPTY_INFLECTION}
        onSave={handleSaveInflection}
      />

      <WordSenseDialog
        open={senseDialog !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setSenseDialog(null)
          }
        }}
        editing={senseDialog !== null && senseDialog.index !== null}
        value={senseDialog?.value ?? EMPTY_SENSE}
        onSave={handleSaveSense}
      />

      <WordPhraseDialog
        open={phraseDialog !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPhraseDialog(null)
          }
        }}
        editing={phraseDialog !== null && phraseDialog.phraseIndex !== null}
        value={phraseDialog?.value ?? EMPTY_PHRASE}
        onSave={handleSavePhrase}
      />

      <WordCollocationDialog
        open={collocationDialog !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setCollocationDialog(null)
          }
        }}
        editing={collocationDialog !== null && collocationDialog.index !== null}
        value={collocationDialog?.value ?? EMPTY_COLLOCATION}
        onSave={handleSaveCollocation}
        onDelete={handleDeleteCollocationFromDialog}
      />

      <WordExampleDialog
        open={exampleDialog !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setExampleDialog(null)
          }
        }}
        editing={exampleDialog !== null && exampleDialog.index !== null}
        value={exampleDialog?.value ?? EMPTY_EXAMPLE}
        onSave={handleSaveExample}
      />

      <ConfirmDialog
        open={deleteConfirm !== null}
        title={deleteConfirmTitle}
        description={deleteConfirmDescription}
        confirmLabel={t('common.delete')}
        danger
        onConfirm={() => handleConfirmDelete()}
        onCancel={() => setDeleteConfirm(null)}
      />

      <ConfirmDialog
        open={leaveConfirmOpen}
        title={t('words.unsavedTitle')}
        description={t('words.unsavedDesc')}
        confirmLabel={t('words.unsavedLeave')}
        danger
        onConfirm={() => {
          setLeaveConfirmOpen(false)
          goBack()
        }}
        onCancel={() => setLeaveConfirmOpen(false)}
      />
    </div>
  )
}

export default WordEditorPage
