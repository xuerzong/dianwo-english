import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, Sparkles } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, ApiError, contentsApi } from '@/api/client'
import { Button, Field, Input, Textarea } from '@dianwo.co/ui'
import type { BreadcrumbItem } from '@/components/Breadcrumbs'
import { CollectionMultiSelect } from '@/components/CollectionMultiSelect'
import { TitleBar } from '@/components/TitleBar'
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
  WordInflection,
  WordKind,
  WordSense,
} from '@/types'
import { cx } from '@/utils'
import { formatUpos } from '@/utils/content'
import s from './index.module.less'

const MAX_WORD_LENGTH = 100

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

  const applyDetails = (details: WordDetails, target: string, nextKind: WordKind) => {
    const nextSenses = details.senses ?? []
    const nextCollocations = (details.collocations ?? []).map(normalizeCollocation)
    setPhonetic(nextKind === 'word' ? (details.phonetic ?? '') : '')
    setMeaning(details.meaning ?? nextSenses.map((sense) => sense.translation).join('；'))
    setSenses(nextKind === 'word' ? nextSenses : [])
    setInflections(nextKind === 'word' ? (details.inflections ?? []) : [])
    setCollocations(nextKind === 'word' && nextSenses.length === 0 ? nextCollocations : [])
    setExamples(nextKind === 'phrase' ? (details.examples ?? []) : [])
    setGeneratedFor(target)
    setDetailsOpen(true)
    setError(null)
  }

  const generateMutation = useMutation({
    mutationFn: async ({ target, nextKind }: { target: string; nextKind: WordKind }) => {
      if (!llmAvailable) {
        throw new Error(t('words.llmRequired'))
      }
      return generateWordDetails(target, llm, nextKind)
    },
    onSuccess: (details, variables) => {
      applyDetails(details, variables.target, variables.nextKind)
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

  const lookup = () => {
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
    generateMutation.mutate({ target, nextKind: kind })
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
        const details = await generateMutation.mutateAsync({ target, nextKind: kind })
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
                    lookup()
                    return
                  }
                  save(false)
                }}
              />
              {llmAvailable && (
                <Button
                  variant="soft"
                  className={s.LookupButton}
                  loading={generating && !saving}
                  disabled={!word.trim() || busy}
                  onClick={() => lookup()}
                >
                  <Sparkles />
                  {generating && !saving ? t('words.lookingUp') : t('words.lookup')}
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
                            {item.label} {item.form}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {kind === 'word' && senses.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.senses')}</span>
                      {senses.map((sense, index) => (
                        <div key={`${sense.upos}-${index}`} className={s.SenseItem}>
                          <strong>
                            {formatUpos(sense.upos) || sense.upos} · {sense.translation}
                          </strong>
                          {sense.phrases.map((phrase, phraseIndex) => (
                            <p key={`${phrase.phrase}-${phraseIndex}`}>
                              {phrase.phrase}
                              {phrase.translation ? ` · ${phrase.translation}` : ''}
                            </p>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                  {kind === 'word' && senses.length === 0 && collocations.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.collocations')}</span>
                      {collocations.map((item, index) => (
                        <p key={`${item.phrase}-${index}`}>
                          {item.phrase}
                          {item.meaning ? ` · ${item.meaning}` : ''}
                        </p>
                      ))}
                    </div>
                  )}
                  {kind === 'phrase' && examples.length > 0 && (
                    <div className={s.DetailBlock}>
                      <span className={s.DetailLabel}>{t('words.examples')}</span>
                      {examples.map((item, index) => (
                        <div key={`${item.sentence}-${index}`} className={s.ExampleItem}>
                          <p>{item.sentence}</p>
                          {item.translation && <span>{item.translation}</span>}
                        </div>
                      ))}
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
                ? t('words.lookingUp')
                : t('words.addingNow')
              : t('words.addToCollection')}
          </Button>
        </div>
      </div>
    </div>
  )
}

export default WordCreatePage
