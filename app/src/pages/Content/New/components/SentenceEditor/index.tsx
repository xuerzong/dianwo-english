import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDebounce } from 'ahooks'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Scissors, Sparkles } from 'lucide-react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api, ApiError, contentsApi } from '@/api/client'
import { Button, Field, Input, Spinner, Textarea } from '@dianwo.co/ui'
import type { BreadcrumbItem } from '@/components/Breadcrumbs'
import { CollectionMultiSelect } from '@/components/CollectionMultiSelect'
import { EditorSectionTabs } from '@/components/EditorSectionTabs'
import { HoverPopover } from '@/components/HoverPopover'
import { LabeledPill } from '@/components/LabeledPill'
import { TitleBar } from '@/components/TitleBar'
import { useGoBack } from '@/hooks/useGoBack'
import { usePlayText } from '@/hooks/usePlayText'
import { useApp } from '@/context/AppContext'
import { useAuth } from '@/context/AuthContext'
import { useSettingsModal } from '@/context/SettingsModalContext'
import { contentNewPath } from '@/lib/navigation'
import type { CollectionDetailState } from '@/lib/navigation'
import { textHash } from '@/lib/textHash'
import { useTranslate } from '@/services/i18n'
import { translateChineseToEnglish, translateSentence } from '@/services/llm'
import type { Chunk, Collection, Content, ContentPayload } from '@/types'
import { cx, isTauri, unitKindLabel } from '@/utils'
import { parseContent } from '@/utils/content'
import s from './index.module.less'

const MAX_TEXT_LENGTH = 500
const MAX_TRANSLATION_LENGTH = 1000
const MAX_PREVIEW_UNITS = 8

type TranslationDirection = 'en_zh' | 'zh_en'

const parseManualParts = (value: string): string[] =>
  value
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)

const SentenceEditorPage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const draft = useRef(
    location.state as {
      text?: string
      translation?: string
      collectionIds?: string[]
      manual?: boolean
      skipLlm?: boolean
      direction?: TranslationDirection
    } | null
  ).current
  const isEditing = id !== undefined
  const sentenceId = id ?? ''
  const collectionParam = searchParams.get('collection')
  const defaultCollectionIds = useMemo(
    () => (collectionParam ? [collectionParam] : []),
    [collectionParam]
  )

  const { models, modelsLoading, settings } = useApp()
  const { isAuthenticated } = useAuth()
  const { openSettings } = useSettingsModal()
  const spacyReady = models?.spacy.available ?? false
  const chunkerReady = isAuthenticated || spacyReady || !isTauri()
  const { play, loading: audioLoading, ttsReady } = usePlayText()

  const queryClient = useQueryClient()
  const [direction, setDirection] = useState<TranslationDirection>(
    isEditing ? 'en_zh' : (draft?.direction ?? 'en_zh')
  )
  const [text, setText] = useState(draft?.text ?? '')
  const [translation, setTranslation] = useState(draft?.translation ?? '')
  const [collectionIds, setCollectionIds] = useState<string[]>([])
  const [manualMode, setManualMode] = useState(Boolean(draft?.manual))
  const [manualText, setManualText] = useState(draft?.manual ? (draft?.text ?? '') : '')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [translateError, setTranslateError] = useState<string | null>(null)
  const [translatedChunks, setTranslatedChunks] = useState<Array<string | null> | null>(null)
  const [activeSection, setActiveSection] = useState<'content' | 'preview'>('content')
  const isZhEn = !isEditing && direction === 'zh_en'

  const sentenceQuery = useQuery({
    queryKey: ['content', sentenceId],
    queryFn: () => contentsApi.get(sentenceId),
    enabled: isEditing && Boolean(sentenceId),
    retry: false,
  })
  const collectionsQuery = useQuery({
    queryKey: ['collections'],
    queryFn: () => api.listCollections(),
  })
  const contentsQuery = useQuery({
    queryKey: ['contents'],
    queryFn: () => contentsApi.list(),
  })
  const sentence = sentenceQuery.data ?? null
  const loading = isEditing && sentenceQuery.isLoading
  let loadError: string | null = null
  if (isEditing) {
    if (!sentenceId) {
      loadError = t('practice.notFound')
    } else if (sentenceQuery.isError) {
      if (sentenceQuery.error instanceof ApiError) {
        loadError = sentenceQuery.error.message
      } else {
        const message =
          sentenceQuery.error instanceof Error ? sentenceQuery.error.message : t('common.unknown')
        loadError = t('library.loadFailed', { message })
      }
    }
  }
  const collections = collectionsQuery.data ?? []
  const contentIndex = useMemo(
    () =>
      new Map<string, Content>(
        (contentsQuery.data ?? []).map((item) => [item.textHash ?? textHash(item.text), item])
      ),
    [contentsQuery.data]
  )

  const llmConfig = useMemo(() => {
    const baseUrl = settings.llmBaseUrl.trim()
    const apiKey = settings.llmApiKey.trim()
    const model = settings.llmModel.trim()
    return baseUrl && apiKey && model ? { baseUrl, apiKey, model } : null
  }, [settings.llmBaseUrl, settings.llmApiKey, settings.llmModel])
  const llmAvailable = llmConfig !== null

  const backTarget = sentence?.collections[0]?.id ?? defaultCollectionIds[0] ?? null
  const collectionPath = backTarget ? `/collections/${backTarget}` : '/collections'
  const detailPath = isEditing && sentence ? `/contents/${sentence.id}` : collectionPath
  const goBack = useGoBack(detailPath)

  useEffect(() => {
    if (loading) {
      return
    }
    if (isEditing && !sentence) {
      return
    }

    const manualChunks = sentence ? parseContent(sentence).meta.chunks : []
    const isManualSentence =
      manualChunks.length > 0 && manualChunks.every((chunk) => chunk.role === 'manual')

    const draftCollectionIds = !isEditing ? draft?.collectionIds : undefined
    setText(sentence?.text ?? draft?.text ?? '')
    setTranslation(sentence?.translation ?? draft?.translation ?? '')
    setCollectionIds(
      sentence
        ? sentence.collections.map((collection) => collection.id)
        : (draftCollectionIds ?? defaultCollectionIds)
    )
    setManualMode(sentence ? isManualSentence : Boolean(draft?.manual))
    let nextManualText = ''
    if (sentence) {
      if (isManualSentence) {
        nextManualText = manualChunks.map((chunk) => chunk.text).join('\n')
      }
    } else if (draft?.manual) {
      nextManualText = draft.text ?? ''
    }
    setManualText(nextManualText)
    setDirection(isEditing ? 'en_zh' : (draft?.direction ?? 'en_zh'))
    setSaveError(null)
  }, [defaultCollectionIds, draft, isEditing, loading, sentence])

  const debouncedText = useDebounce(text, { wait: 420 })
  const debouncedManualText = useDebounce(manualText, { wait: 420 })
  const previewText = debouncedText.trim()
  const manualParts = useMemo(
    () => (manualMode ? parseManualParts(manualText) : null),
    [manualMode, manualText]
  )
  const previewParts = useMemo(
    () => (manualMode ? parseManualParts(debouncedManualText) : null),
    [debouncedManualText, manualMode]
  )
  const previewEnabled =
    !loading &&
    Boolean(previewText) &&
    previewText.length <= MAX_TEXT_LENGTH &&
    (!manualMode || (previewParts?.length ?? 0) > 0) &&
    (manualMode || chunkerReady)
  const previewQuery = useQuery({
    queryKey: ['chunk-preview', previewText, manualMode, manualMode ? previewParts : null],
    queryFn: () => api.previewChunks(previewText, previewParts),
    enabled: previewEnabled,
    retry: false,
  })
  const preview = previewQuery.data ?? null
  const previewLoading = previewQuery.isFetching
  let previewError: string | null = null
  if (!previewText) {
    previewError = null
  } else if (previewText.length > MAX_TEXT_LENGTH) {
    previewError = t('library.sentenceTooLong')
  } else if (manualMode && (previewParts?.length ?? 0) === 0) {
    previewError = null
  } else if (!manualMode && !chunkerReady) {
    previewError = null
  } else if (previewQuery.isError) {
    if (previewQuery.error instanceof ApiError) {
      previewError = previewQuery.error.message
    } else {
      const message =
        previewQuery.error instanceof Error ? previewQuery.error.message : t('common.unknown')
      previewError = t('library.previewError', { message })
    }
  }

  const openChunkDraft = (chunk: Chunk) => {
    if (!sentence) {
      return
    }
    if (contentIndex.has(textHash(chunk.text))) {
      return
    }
    navigate(contentNewPath({ kind: 'phrase' }), {
      state: {
        word: chunk.text,
        kind: 'phrase',
        meaning: chunk.translation ?? '',
        collectionIds:
          sentence.collections.map((collection) => collection.id) ?? defaultCollectionIds,
      },
    })
  }

  useEffect(() => {
    setTranslatedChunks(null)
    setTranslateError(null)
  }, [direction, text, manualMode, manualText])

  const translateMutation = useMutation({
    mutationFn: async () => {
      if (!llmAvailable) {
        throw new Error(t('library.llmRequired'))
      }
      const trimmed = text.trim()
      const parts = manualMode ? parseManualParts(manualText) : null
      if (manualMode && (!parts || parts.length === 0)) {
        throw new Error(t('library.manualEmpty'))
      }
      const chunkResponse = await api.previewChunks(
        trimmed,
        parts && parts.length > 0 ? parts : null
      )
      return translateSentence(
        trimmed,
        chunkResponse.chunks.map((chunk) => chunk.text),
        llmConfig
      )
    },
    onSuccess: (result) => {
      setTranslation(result.translation)
      setTranslatedChunks(result.chunkTranslations)
      setTranslateError(null)
    },
    onError: (error) => {
      setTranslateError(
        t('library.translateFailed', {
          message: error instanceof Error ? error.message : t('common.unknown'),
        })
      )
    },
  })
  const translating = translateMutation.isPending

  const generateEnglishMutation = useMutation({
    mutationFn: async () => {
      if (!llmAvailable) {
        throw new Error(t('library.llmRequired'))
      }
      const chinese = translation.trim()
      if (!chinese) {
        throw new Error(t('library.needChinese'))
      }
      return translateChineseToEnglish(chinese, llmConfig)
    },
    onSuccess: (english) => {
      setText(english)
      if (manualMode) {
        setManualText('')
      }
      setTranslateError(null)
    },
    onError: (error) => {
      setTranslateError(
        t('library.generateEnglishFailed', {
          message: error instanceof Error ? error.message : t('common.unknown'),
        })
      )
    },
  })
  const generatingEnglish = generateEnglishMutation.isPending

  const saveMutation = useMutation({
    mutationFn: async ({
      payload,
      needsChunkTranslation,
    }: {
      payload: ContentPayload
      needsChunkTranslation: boolean
    }) => {
      let nextPayload = payload
      const needsEnglishBackfill = isZhEn && !nextPayload.text.trim()
      if (needsEnglishBackfill) {
        if (!llmAvailable) {
          throw new Error(t('library.llmRequired'))
        }
        const chinese = nextPayload.translation?.trim()
        if (!chinese) {
          throw new Error(t('library.needChinese'))
        }
        const english = await translateChineseToEnglish(chinese, llmConfig)
        if (english.length > MAX_TEXT_LENGTH) {
          throw new Error(t('library.sentenceTooLong'))
        }
        nextPayload = { ...nextPayload, text: english }
      }
      const needsAutoTranslation =
        !draft?.skipLlm &&
        llmAvailable &&
        (!nextPayload.translation ||
          (needsChunkTranslation && nextPayload.chunkTranslations == null))
      if (needsAutoTranslation) {
        const chunkTexts =
          nextPayload.chunks && nextPayload.chunks.length > 0
            ? nextPayload.chunks
            : (await api.previewChunks(nextPayload.text, null)).chunks.map((chunk) => chunk.text)
        const generated = await translateSentence(nextPayload.text, chunkTexts, llmConfig)
        nextPayload = {
          ...nextPayload,
          translation: nextPayload.translation || generated.translation,
          chunkTranslations: generated.chunkTranslations,
        }
      }

      if (isEditing && sentence) {
        const updated = await contentsApi.update(sentence.id, nextPayload)
        return updated.id
      }

      const created = await contentsApi.create({
        kind: 'sentence',
        ...nextPayload,
      })
      return created.id
    },
    onSuccess: (id) => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
      queryClient.invalidateQueries({ queryKey: ['content', id] })
      queryClient.invalidateQueries({ queryKey: ['collections'] })
      if (isEditing) {
        toast.success(t('common.saveSuccess'))
        if (sentence && id !== sentence.id) {
          navigate(`/contents/${id}`, { replace: true })
        } else {
          goBack()
        }
      } else {
        navigate(collectionPath)
      }
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'duplicate_in_collection') {
        toast.error(error.message)
        return
      }
      setSaveError(
        error instanceof ApiError
          ? error.message
          : t('library.createFailed', {
              message: error instanceof Error ? error.message : t('common.unknown'),
            })
      )
    },
  })
  const saving = saveMutation.isPending

  const handleSave = () => {
    const trimmed = text.trim()
    const chineseTrimmed = translation.trim()
    if (isZhEn) {
      if (!chineseTrimmed) {
        setSaveError(t('library.needChinese'))
        return
      }
      if (chineseTrimmed.length > MAX_TRANSLATION_LENGTH) {
        setSaveError(t('library.translationTooLong'))
        return
      }
      if (!trimmed && !llmAvailable) {
        setSaveError(t('library.needEnglish'))
        return
      }
    } else if (!trimmed) {
      setSaveError(t('library.needText'))
      return
    }
    if (trimmed.length > MAX_TEXT_LENGTH) {
      setSaveError(t('library.sentenceTooLong'))
      return
    }
    if (!isZhEn && chineseTrimmed.length > MAX_TRANSLATION_LENGTH) {
      setSaveError(t('library.translationTooLong'))
      return
    }
    const manualParts = manualMode ? parseManualParts(manualText) : null
    if (manualMode && (!manualParts || manualParts.length === 0)) {
      setSaveError(t('library.manualEmpty'))
      return
    }

    const textChanged = Boolean(sentence) && trimmed !== sentence?.text
    const translationUntouched =
      Boolean(sentence) && chineseTrimmed === (sentence?.translation ?? '').trim()
    const autoTranslate = !isZhEn && textChanged && translationUntouched && llmAvailable
    const payload: ContentPayload = {
      text: trimmed,
      translation: autoTranslate ? null : chineseTrimmed || null,
      collectionIds: collectionIds,
      chunks: manualParts && manualParts.length > 0 ? manualParts : null,
      chunkTranslations: draft?.skipLlm ? null : translatedChunks,
    }
    const needsChunkTranslation =
      !draft?.skipLlm &&
      llmAvailable &&
      (isZhEn || !isEditing || textChanged || Boolean(manualParts && manualParts.length > 0))

    setSaveError(null)
    saveMutation.mutate({ payload, needsChunkTranslation })
  }

  const handleAiGenerate = () => {
    if (!llmAvailable) {
      setTranslateError(t('library.llmRequired'))
      return
    }
    if (!text.trim()) {
      setTranslateError(t('library.needText'))
      return
    }
    if (manualMode && (!manualParts || manualParts.length === 0)) {
      setTranslateError(t('library.manualEmpty'))
      return
    }
    if (!manualMode && !chunkerReady) {
      return
    }
    setTranslateError(null)
    translateMutation.mutate()
  }

  const handleGenerateEnglish = () => {
    if (!llmAvailable) {
      setTranslateError(t('library.llmRequired'))
      return
    }
    if (!translation.trim()) {
      setTranslateError(t('library.needChinese'))
      return
    }
    if (translation.trim().length > MAX_TRANSLATION_LENGTH) {
      setTranslateError(t('library.translationTooLong'))
      return
    }
    setTranslateError(null)
    generateEnglishMutation.mutate()
  }

  const aiGenerateDisabled =
    !llmAvailable ||
    !text.trim() ||
    translating ||
    (manualMode ? !manualParts || manualParts.length === 0 : !chunkerReady)
  const generateEnglishDisabled = !llmAvailable || !translation.trim() || generatingEnglish

  const previewUnits = preview ? preview.units.slice(0, MAX_PREVIEW_UNITS) : []
  const hiddenUnits = preview ? Math.max(0, preview.units.length - previewUnits.length) : 0

  const toggleManualMode = () => {
    if (manualMode) {
      setManualMode(false)
      setManualText('')
      return
    }
    setManualText(preview?.chunks.map((chunk) => chunk.text).join('\n') ?? '')
    setManualMode(true)
  }

  const selectedCollections = collectionIds
    .map((collectionId) => collections.find((collection) => collection.id === collectionId))
    .filter((collection): collection is Collection => Boolean(collection))
  const primaryCollection = selectedCollections[0] ?? null
  const editorTitle = isEditing ? t('library.editTitle') : t('library.newTitle')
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

  return (
    <div className={s.Page}>
      <TitleBar
        breadcrumbs={breadcrumbs}
        title={editorTitle}
        onBack={() => goBack()}
        actions={
          !loading && !loadError ? (
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={saving || (!chunkerReady && !manualMode)}
              onClick={() => handleSave()}
            >
              {saving ? t('library.saving') : t('common.save')}
            </Button>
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
              items={[
                { key: 'content', label: t('library.sectionContent') },
                { key: 'preview', label: t('library.previewTitle') },
              ]}
              active={activeSection}
              onChange={(key) => setActiveSection(key === 'preview' ? 'preview' : 'content')}
            />
            <div className={s.Body}>
              {activeSection === 'content' && !isEditing && (
                <Field
                  label={t('library.directionLabel')}
                  hint={isZhEn ? t('library.directionZhEnHint') : t('library.directionEnZhHint')}
                >
                  <div className={s.DirectionGroup}>
                    <button
                      type="button"
                      className={cx(
                        s.DirectionOption,
                        direction === 'en_zh' && s.DirectionOptionActive
                      )}
                      onClick={() => setDirection('en_zh')}
                    >
                      {t('library.directionEnZh')}
                    </button>
                    <button
                      type="button"
                      className={cx(
                        s.DirectionOption,
                        direction === 'zh_en' && s.DirectionOptionActive
                      )}
                      onClick={() => setDirection('zh_en')}
                    >
                      {t('library.directionZhEn')}
                    </button>
                  </div>
                </Field>
              )}

              {activeSection === 'content' && (
                <>
                  {isZhEn ? (
                    <>
                      <Field
                        label={t('library.chineseTextLabel')}
                        labelExtra={`${translation.length}/${MAX_TRANSLATION_LENGTH}`}
                        htmlFor="sentence-editor-chinese"
                      >
                        <Textarea
                          id="sentence-editor-chinese"
                          value={translation}
                          autoFocus
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          placeholder={t('library.chineseTextPlaceholder')}
                          onChange={(event) => {
                            setTranslation(event.target.value)
                            if (manualMode) {
                              setManualText('')
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                              event.preventDefault()
                              handleSave()
                            }
                          }}
                        />
                      </Field>

                      <Field
                        label={t('library.textLabel')}
                        labelExtra={`${text.length}/${MAX_TEXT_LENGTH}`}
                        hint={
                          llmAvailable ? (
                            t('library.englishAutoHint')
                          ) : (
                            <>
                              {t('library.llmRequired')}{' '}
                              <button
                                type="button"
                                className={s.LinkButton}
                                onClick={() => openSettings('models')}
                              >
                                {t('library.openSettings')}
                              </button>
                            </>
                          )
                        }
                        htmlFor="sentence-editor-text"
                      >
                        <div className={s.TranslationRow}>
                          <Input
                            id="sentence-editor-text"
                            value={text}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            placeholder={t('library.textPlaceholder')}
                            onChange={(event) => {
                              setText(event.target.value)
                              if (manualMode) {
                                setManualText('')
                              }
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                                event.preventDefault()
                                handleSave()
                              }
                            }}
                          />
                          <Button
                            variant="soft"
                            size="sm"
                            loading={generatingEnglish}
                            disabled={generateEnglishDisabled}
                            onClick={handleGenerateEnglish}
                          >
                            {!generatingEnglish && <Sparkles />}
                            {generatingEnglish ? t('library.generating') : t('library.aiGenerate')}
                          </Button>
                        </div>
                        {translateError && <p className={s.GenerateError}>{translateError}</p>}
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field
                        label={t('library.textLabel')}
                        labelExtra={`${text.length}/${MAX_TEXT_LENGTH}`}
                        htmlFor="sentence-editor-text"
                      >
                        <Textarea
                          id="sentence-editor-text"
                          value={text}
                          autoFocus
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          placeholder={t('library.textPlaceholder')}
                          onChange={(event) => {
                            setText(event.target.value)
                            if (manualMode) {
                              setManualText('')
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                              event.preventDefault()
                              handleSave()
                            }
                          }}
                        />
                      </Field>

                      <Field
                        label={t('library.translationLabel')}
                        labelExtra={t('common.optional')}
                        hint={
                          llmAvailable ? (
                            t('library.translationAutoHint')
                          ) : (
                            <>
                              {t('library.llmRequired')}{' '}
                              <button
                                type="button"
                                className={s.LinkButton}
                                onClick={() => openSettings('models')}
                              >
                                {t('library.openSettings')}
                              </button>
                            </>
                          )
                        }
                        htmlFor="sentence-editor-translation"
                      >
                        <div className={s.TranslationRow}>
                          <Input
                            id="sentence-editor-translation"
                            value={translation}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            placeholder={t('library.translationPlaceholder')}
                            onChange={(event) => setTranslation(event.target.value)}
                          />
                          <Button
                            variant="soft"
                            size="sm"
                            loading={translating}
                            disabled={aiGenerateDisabled}
                            onClick={handleAiGenerate}
                          >
                            {!translating && <Sparkles />}
                            {translating ? t('library.generating') : t('library.aiGenerate')}
                          </Button>
                        </div>
                        {translateError && <p className={s.GenerateError}>{translateError}</p>}
                      </Field>
                    </>
                  )}

                  <Field
                    label={t('library.collectionLabel')}
                    htmlFor="sentence-editor-collection"
                    hint={t('library.collectionHint')}
                  >
                    <CollectionMultiSelect
                      id="sentence-editor-collection"
                      collections={collections}
                      value={collectionIds}
                      onChange={setCollectionIds}
                      ariaLabel={t('library.collectionLabel')}
                    />
                  </Field>
                </>
              )}

              {activeSection === 'preview' && (
                <div className={s.Preview}>
                  <div className={s.PreviewHead}>
                    <div className={s.PreviewActions}>
                      {previewLoading && <Spinner className={s.PreviewSpin} />}
                      <button
                        type="button"
                        className={cx(s.ManualToggle, manualMode && s.ManualToggleActive)}
                        onClick={toggleManualMode}
                      >
                        <Scissors />
                        {t('library.manualMode')}
                      </button>
                    </div>
                  </div>

                  {manualMode && (
                    <div className={s.ManualEditor}>
                      <Textarea
                        value={manualText}
                        rows={3}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder={t('library.manualPlaceholder')}
                        aria-label={t('library.manualMode')}
                        onChange={(event) => setManualText(event.target.value)}
                      />
                      <p className={s.ManualHint}>{t('library.manualHint')}</p>
                    </div>
                  )}

                  {!text.trim() && (
                    <p className={s.PreviewEmpty}>
                      {isZhEn ? t('library.previewNeedEnglish') : t('library.previewEmpty')}
                    </p>
                  )}
                  {text.trim() && !manualMode && !chunkerReady && modelsLoading && (
                    <p className={s.PreviewLoading}>
                      <Spinner className={s.PreviewSpin} />
                      {t('common.loading')}
                    </p>
                  )}
                  {text.trim() && !manualMode && !chunkerReady && !modelsLoading && (
                    <p className={s.PreviewEmpty}>{t('library.previewNeedModel')}</p>
                  )}
                  {text.trim() && (manualMode || chunkerReady) && previewLoading && !preview && (
                    <p className={s.PreviewLoading}>
                      <Spinner className={s.PreviewSpin} />
                      {t('library.previewLoading')}
                    </p>
                  )}
                  {previewError && <p className={s.PreviewError}>{previewError}</p>}

                  {preview && (
                    <>
                      <div className={s.ChunkList}>
                        {preview.chunks.map((chunk) => {
                          const text = chunk.text.trim()
                          const hash = textHash(text)
                          const entry = contentIndex.get(hash)
                          const added = entry !== undefined
                          const viewPath =
                            entry && entry.id !== sentence?.id ? `/contents/${entry.id}` : null
                          return (
                            <LabeledPill
                              key={chunk.index}
                              label={chunk.roleLabel}
                              variant="outline"
                              size="sm"
                            >
                              {isEditing && sentence && text ? (
                                <HoverPopover
                                  actionLabel={added ? t('card.added') : t('card.addToCard')}
                                  done={added}
                                  onAction={() => openChunkDraft(chunk)}
                                  onView={viewPath ? () => navigate(viewPath) : undefined}
                                  onPlay={() => play(text)}
                                  playDisabled={!ttsReady}
                                  playLoading={audioLoading}
                                >
                                  <span>{chunk.text}</span>
                                </HoverPopover>
                              ) : (
                                chunk.text
                              )}
                            </LabeledPill>
                          )
                        })}
                      </div>
                      <div className={s.UnitHead}>
                        <span>{t('library.unitPreview')}</span>
                        <span>{t('library.steps', { count: preview.units.length })}</span>
                      </div>
                      <ol className={s.UnitList}>
                        {previewUnits.map((unit) => (
                          <li key={unit.index} className={s.UnitItem}>
                            <span className={s.UnitIndex}>{unit.index + 1}</span>
                            <span className={s.UnitKind}>{unitKindLabel(unit.kind)}</span>
                            <span className={s.UnitText}>{unit.text}</span>
                          </li>
                        ))}
                      </ol>
                      {hiddenUnits > 0 && (
                        <p className={s.PreviewEmpty}>
                          {t('library.unitsMore', { count: hiddenUnits })}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {saveError && (
                <div className={s.ErrorBanner}>
                  <AlertCircle />
                  <span>{saveError}</span>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export default SentenceEditorPage
