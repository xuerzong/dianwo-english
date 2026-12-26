import type React from 'react'
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Pencil, Play, Trash2 } from 'lucide-react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { contentsApi } from '@/api/client'
import { Button } from '@dianwo.co/ui'
import type { BreadcrumbItem } from '@/components/Breadcrumbs'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { DetailPage, type DetailPageAction } from '@/components/DetailPage'
import { HoverPopover } from '@/components/HoverPopover'
import { LabeledPill } from '@/components/LabeledPill'
import { PronunciationButton } from '@/components/PronunciationButton'
import { usePlayText } from '@/hooks/usePlayText'
import { formatDateTimeMinute } from '@/lib/date'
import { contentEditPath, contentNewPath } from '@/lib/navigation'
import type { CollectionDetailState, ContentDetailState } from '@/lib/navigation'
import { textHash } from '@/lib/textHash'
import { useTranslate } from '@/services/i18n'
import type {
  Chunk,
  Content,
  WordCollocation,
  WordExample,
  WordInflection,
  WordPhrase,
  WordState,
} from '@/types'
import { cx, formatPercent, unitKindLabel } from '@/utils'
import { formatUpos, parseContent } from '@/utils/content'
import s from './index.module.less'

const stateLabel = (state: WordState, t: ReturnType<typeof useTranslate>): string => {
  if (state === 'unadded') {
    return t('words.stateUnadded')
  }
  if (state === 'learning') {
    return t('words.stateLearning')
  }
  if (state === 'relearning') {
    return t('words.stateRelearning')
  }
  return t('words.stateReview')
}

const ratingLabel = (rating: number, t: ReturnType<typeof useTranslate>): string => {
  if (rating === 1) {
    return t('words.again')
  }
  if (rating === 2) {
    return t('words.hard')
  }
  if (rating === 3) {
    return t('words.good')
  }
  return t('words.easy')
}

const errorMessage = (error: unknown, t: ReturnType<typeof useTranslate>): string => {
  if (error instanceof Error) {
    return error.message
  }
  return t('common.unknown')
}

const collocationExamples = (collocation: WordCollocation): WordExample[] => {
  if (collocation.examples.length > 0) {
    return collocation.examples
  }
  if (collocation.example) {
    return [
      {
        sentence: collocation.example,
        translation: collocation.exampleTranslation,
      },
    ]
  }
  return []
}

const phraseToCollocation = (phrase: WordPhrase): WordCollocation => {
  const first = phrase.examples[0]
  return {
    phrase: phrase.phrase,
    meaning: phrase.translation,
    example: first?.sentence ?? null,
    exampleTranslation: first?.translation ?? null,
    examples: phrase.examples,
  }
}

const editPathFor = (content: Content): string => {
  return contentEditPath(content.id)
}

const ContentDetailPage: React.FC = () => {
  const t = useTranslate()
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { id } = useParams<{ id: string }>()
  const itemId = id ?? ''
  const locationState = location.state as ContentDetailState | null
  const routeContent =
    locationState?.content && locationState.content.id === itemId ? locationState.content : null
  const routeCollection = locationState?.collection ?? null
  const [actionError, setActionError] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [senseIndex, setSenseIndex] = useState(0)
  const { play, loading: audioLoading, ttsReady } = usePlayText()

  const contentQuery = useQuery({
    queryKey: ['content', itemId],
    queryFn: () => contentsApi.get(itemId),
    enabled: Boolean(itemId),
    retry: false,
  })
  const contentsQuery = useQuery({
    queryKey: ['contents'],
    queryFn: () => contentsApi.list(),
  })

  const content = contentQuery.data ?? routeContent
  const loading = contentQuery.isLoading
  let error = actionError
  if (!itemId) {
    error = t('practice.notFound')
  } else if (contentQuery.isError) {
    error = t('words.loadFailed', { message: errorMessage(contentQuery.error, t) })
  }
  const isSentence = content?.kind === 'sentence'
  const isPhrase = content?.kind === 'phrase'
  const parsed = content ? parseContent(content) : null
  const contentMeta = parsed?.meta
  const card = parsed?.card ?? {
    state: 'unadded' as const,
    due: null,
    reps: 0,
    lapses: 0,
    lastReview: null,
  }
  const phonetic = contentMeta?.phonetic ?? null
  const generatedAt = contentMeta?.generatedAt ?? null
  const inflections = contentMeta?.inflections ?? []
  const senses = contentMeta?.senses ?? []
  const activeSenseIndex = Math.min(senseIndex, Math.max(senses.length - 1, 0))
  const activeSense = senses[activeSenseIndex] ?? null
  const collocations = contentMeta?.collocations ?? []
  const examples = contentMeta?.examples ?? []
  const chunks = contentMeta?.chunks ?? []
  const units = contentMeta?.units ?? []

  const contentIndex = useMemo(
    () =>
      new Map<string, Content>(
        (contentsQuery.data ?? []).map((item) => [item.textHash ?? textHash(item.text), item])
      ),
    [contentsQuery.data]
  )
  const parsedCollections = parsed?.collections ?? []
  const headerCollections =
    parsedCollections.length > 0 ? parsedCollections : routeCollection ? [routeCollection] : []
  const collectionNames = headerCollections.map((collection) => collection.name)
  const primaryCollection = headerCollections[0] ?? null
  const collectionId = primaryCollection?.id ?? null
  const collectionPath = collectionId ? `/collections/${collectionId}` : '/collections'

  const deleteMutation = useMutation({
    mutationFn: () => contentsApi.remove(itemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
      queryClient.invalidateQueries({ queryKey: ['collections'] })
      navigate(collectionPath, {
        state: collectionId
          ? ({
              collection: routeCollection ?? primaryCollection,
            } satisfies CollectionDetailState)
          : undefined,
      })
    },
    onError: (nextError) => {
      setActionError(
        t(content?.kind === 'sentence' ? 'sentences.deleteFailed' : 'words.deleteFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    },
  })

  const openChunkDraft = (chunk: Chunk) => {
    if (!content) {
      return
    }
    const chunkText = chunk.text.trim()
    if (contentIndex.has(textHash(chunkText))) {
      return
    }
    navigate(contentNewPath({ kind: 'phrase' }), {
      state: {
        word: chunk.text,
        kind: 'phrase',
        meaning: chunk.translation ?? '',
        collectionIds: content.collections.map((collection) => collection.id),
      },
    })
  }

  const openInflectionDraft = (inflection: WordInflection) => {
    if (!content) {
      return
    }
    if (contentIndex.has(textHash(inflection.form))) {
      return
    }
    navigate(contentNewPath({ kind: 'word' }), {
      state: {
        word: inflection.form,
        kind: 'word',
        meaning: content.translation
          ? `${content.translation}（${inflection.label}）`
          : inflection.label,
        collectionIds: content.collections.map((collection) => collection.id),
      },
    })
  }

  const openPhraseDraft = (collocation: WordCollocation) => {
    if (!content) {
      return
    }
    if (contentIndex.has(textHash(collocation.phrase))) {
      return
    }
    navigate(contentNewPath({ kind: 'phrase' }), {
      state: {
        word: collocation.phrase,
        kind: 'phrase',
        meaning: collocation.meaning ?? '',
        collectionIds: content.collections.map((collection) => collection.id),
      },
    })
  }

  const openExampleDraft = (example: WordExample) => {
    if (!content) {
      return
    }
    if (contentIndex.has(textHash(example.sentence))) {
      return
    }
    navigate(contentNewPath({ kind: 'sentence' }), {
      state: {
        text: example.sentence,
        translation: example.translation ?? '',
        collectionIds: content.collections.map((collection) => collection.id),
        manual: true,
        skipLlm: true,
      },
    })
  }

  const renderCollocation = (collocation: WordCollocation, key: string) => {
    const entry = contentIndex.get(textHash(collocation.phrase))
    const added = entry !== undefined
    return (
      <article key={key} className={s.Collocation}>
        <div className={s.CollocationHead}>
          <BookOpen />
          <HoverPopover
            actionLabel={cardActionLabel(added)}
            done={added}
            onAction={() => openPhraseDraft(collocation)}
            onView={contentViewHandler(entry)}
            onPlay={() => play(collocation.phrase)}
            playDisabled={!ttsReady}
            playLoading={audioLoading}
          >
            <strong>{collocation.phrase}</strong>
          </HoverPopover>
        </div>
        {collocation.meaning && <p className={s.CollocationMeaning}>{collocation.meaning}</p>}
        {collocationExamples(collocation).map((example, exampleIndex) => {
          const exampleEntry = contentIndex.get(textHash(example.sentence))
          const exampleAdded = exampleEntry !== undefined
          return (
            <div key={`${example.sentence}-${exampleIndex}`}>
              <p className={s.Example}>
                <HoverPopover
                  actionLabel={cardActionLabel(exampleAdded)}
                  done={exampleAdded}
                  onAction={() => openExampleDraft(example)}
                  onView={contentViewHandler(exampleEntry)}
                  onPlay={() => play(example.sentence)}
                  playDisabled={!ttsReady}
                  playLoading={audioLoading}
                >
                  <span>{example.sentence}</span>
                </HoverPopover>
              </p>
              {example.translation && <p className={s.ExampleTranslation}>{example.translation}</p>}
            </div>
          )
        })}
      </article>
    )
  }

  const fallbackBreadcrumbs: BreadcrumbItem[] = [
    { label: t('collections.title'), to: '/collections' },
    { label: isSentence ? t('collections.sentences') : t('collections.words') },
  ]

  if (!content) {
    return (
      <DetailPage
        loading={loading}
        found={false}
        breadcrumbs={fallbackBreadcrumbs}
        backFallback="/collections"
        error={error}
      />
    )
  }

  const breadcrumbs: BreadcrumbItem[] = [{ label: t('collections.title'), to: '/collections' }]
  if (headerCollections.length > 0) {
    breadcrumbs.push({
      label: collectionNames.join('、'),
      to: collectionId ? `/collections/${collectionId}` : undefined,
      state: collectionId
        ? ({ collection: routeCollection ?? primaryCollection } satisfies CollectionDetailState)
        : undefined,
    })
  } else {
    breadcrumbs.push({ label: t('collections.uncategorized') })
  }
  breadcrumbs.push({ label: content.text })

  const cardActionLabel = (added: boolean): string => {
    if (added) {
      return t('card.added')
    }
    return t('card.addToCard')
  }

  const contentViewHandler = (entry: Content | undefined) => {
    if (!entry || entry.id === itemId) {
      return undefined
    }
    return () =>
      navigate(`/contents/${entry.id}`, {
        state: {
          content: entry,
          collection: routeCollection ?? primaryCollection,
        } satisfies ContentDetailState,
      })
  }

  const actions: DetailPageAction[] = []
  let titleLine: React.ReactNode = null
  let meta: React.ReactNode = null
  let heroActions: React.ReactNode = null
  let deleteTitle = ''
  let deleteDescription = ''

  if (content) {
    deleteTitle = t(isSentence ? 'sentences.deleteTitle' : 'words.deleteTitle')
    deleteDescription = t(isSentence ? 'sentences.deleteConfirm' : 'words.deleteConfirm', {
      [isSentence ? 'text' : 'word']: content.text,
    })
    actions.push(
      {
        key: 'edit',
        label: t(isSentence ? 'common.edit' : 'words.edit'),
        icon: <Pencil />,
        onSelect: () => navigate(editPathFor(content)),
      },
      {
        key: 'delete',
        label: t('common.delete'),
        icon: <Trash2 />,
        variant: 'danger',
        separatorBefore: true,
        onSelect: () => setDeleteOpen(true),
      }
    )
    titleLine = (
      <>
        <h1 className={cx(s.Title, isSentence && s.SentenceTitle)}>{content.text}</h1>
        <div className={s.TitleTools}>
          <PronunciationButton text={content.text} />
          {isPhrase && <span className={s.Kind}>{t('words.phraseBadge')}</span>}
          {!isSentence && phonetic && <span className={s.Phonetic}>{phonetic}</span>}
        </div>
        <span className={cx(s.State, s[`State_${card.state}`])}>{stateLabel(card.state, t)}</span>
      </>
    )
    meta = (
      <>
        <div className={s.Stats}>
          <div className={s.Stat}>
            <strong className={s.StatValue}>{card.reps}</strong>
            <span className={s.StatLabel}>{t('words.reps')}</span>
          </div>
          <div className={s.Stat}>
            <strong className={s.StatValue}>{card.lapses}</strong>
            <span className={s.StatLabel}>{t('words.lapses')}</span>
          </div>
          <div className={s.Stat}>
            <strong className={s.StatValue}>{content.practiceCount}</strong>
            <span className={s.StatLabel}>{t('sentences.practiceCount')}</span>
          </div>
          {content.bestAccuracy !== null && (
            <div className={s.Stat}>
              <strong className={s.StatValue}>{formatPercent(content.bestAccuracy)}</strong>
              <span className={s.StatLabel}>{t('sentences.bestAccuracy')}</span>
            </div>
          )}
        </div>
        <div className={s.Facts}>
          {card.due && (
            <span className={s.FactDue}>
              {t('words.dueAt', { value: formatDateTimeMinute(card.due) })}
            </span>
          )}
          {content.lastPracticedAt && (
            <span>
              {t('sentences.lastPracticedAt')} {formatDateTimeMinute(content.lastPracticedAt)}
            </span>
          )}
          {headerCollections.map((collection) => (
            <button
              key={collection.id}
              type="button"
              className={s.FactLink}
              onClick={() =>
                navigate(`/collections/${collection.id}`, {
                  state: { collection } satisfies CollectionDetailState,
                })
              }
            >
              {collection.name}
            </button>
          ))}
          {generatedAt && (
            <span>{t('words.generatedAt', { value: formatDateTimeMinute(generatedAt) })}</span>
          )}
        </div>
      </>
    )
    heroActions = isSentence ? (
      <Button variant="primary" onClick={() => navigate(`/practice/${content.id}`)}>
        <Play />
        {t('sentences.practice')}
      </Button>
    ) : (
      <Button variant="primary" onClick={() => navigate(`/spell?content=${content.id}`)}>
        <Play />
        {t('words.practice')}
      </Button>
    )
  }

  return (
    <DetailPage
      breadcrumbs={breadcrumbs}
      mobileTitle={content.text}
      backFallback={collectionPath}
      contentLoading={loading}
      error={error}
      actionsDisabled={loading || deleteMutation.isPending}
      actions={actions}
      titleLine={titleLine}
      meta={meta}
      heroActions={heroActions}
    >
      {content && !isSentence && (
        <>
          <section className={cx(s.Section, content.kind === 'word' && s.Block)}>
            <h2>{t('words.meaning')}</h2>
            {content.kind === 'word' && senses.length > 0 ? (
              <div className={s.Senses}>
                <div className={s.SenseTabs} role="tablist" aria-label={t('words.senses')}>
                  {senses.map((sense, index) => (
                    <button
                      key={`${sense.upos}-${index}`}
                      type="button"
                      role="tab"
                      aria-selected={index === activeSenseIndex}
                      className={s.SenseTab}
                      onClick={() => setSenseIndex(index)}
                    >
                      {formatUpos(sense.upos)}
                    </button>
                  ))}
                </div>
                {activeSense && (
                  <div className={s.SensePanel} role="tabpanel">
                    <p className={s.MeaningText}>{activeSense.translation}</p>
                    {activeSense.phrases.length > 0 && (
                      <div className={s.Collocations}>
                        {activeSense.phrases.map((phrase, phraseIndex) =>
                          renderCollocation(
                            phraseToCollocation(phrase),
                            `${activeSense.upos}-${phrase.phrase}-${phraseIndex}`
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className={content.translation ? s.MeaningText : s.Muted}>
                {content.translation || t('words.noMeaning')}
              </p>
            )}
          </section>

          {content.kind === 'word' && (
            <>
              <section className={cx(s.Section, s.Block)}>
                <h2>{t('words.inflections')}</h2>
                {inflections.length === 0 ? (
                  <p className={s.Muted}>{t('words.notGenerated')}</p>
                ) : (
                  <div className={s.Inflections}>
                    {inflections.map((inflection) => {
                      const entry = contentIndex.get(textHash(inflection.form))
                      const added = entry !== undefined
                      return (
                        <LabeledPill
                          key={`${inflection.label}-${inflection.form}`}
                          label={inflection.label}
                          variant="plain"
                        >
                          <HoverPopover
                            actionLabel={cardActionLabel(added)}
                            done={added}
                            onAction={() => openInflectionDraft(inflection)}
                            onView={contentViewHandler(entry)}
                            onPlay={() => play(inflection.form)}
                            playDisabled={!ttsReady}
                            playLoading={audioLoading}
                          >
                            <strong>{inflection.form}</strong>
                          </HoverPopover>
                        </LabeledPill>
                      )
                    })}
                  </div>
                )}
              </section>

              {senses.length === 0 && (
                <section className={s.Section}>
                  <h2>{t('words.collocations')}</h2>
                  {collocations.length === 0 ? (
                    <p className={s.Muted}>{t('words.notGenerated')}</p>
                  ) : (
                    <div className={s.Collocations}>
                      {collocations.map((collocation, collocationIndex) =>
                        renderCollocation(collocation, `${collocation.phrase}-${collocationIndex}`)
                      )}
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {isPhrase && (
            <section className={s.Section}>
              <h2>{t('words.examples')}</h2>
              {examples.length === 0 && <p className={s.Muted}>{t('words.notGenerated')}</p>}
              {examples.length > 0 && (
                <div className={s.Collocations}>
                  {examples.map((example) => {
                    const entry = contentIndex.get(textHash(example.sentence))
                    const added = entry !== undefined
                    return (
                      <article key={example.sentence} className={s.Collocation}>
                        <p className={s.Example}>
                          <HoverPopover
                            actionLabel={cardActionLabel(added)}
                            done={added}
                            onAction={() => openExampleDraft(example)}
                            onView={contentViewHandler(entry)}
                            onPlay={() => play(example.sentence)}
                            playDisabled={!ttsReady}
                            playLoading={audioLoading}
                          >
                            <span>{example.sentence}</span>
                          </HoverPopover>
                        </p>
                        {example.translation && (
                          <p className={s.ExampleTranslation}>{example.translation}</p>
                        )}
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          )}

          {(parsed?.reviews ?? []).length > 0 && (
            <section className={s.Section}>
              <h2>{t('words.reps')}</h2>
              <div className={s.Reviews}>
                {(parsed?.reviews ?? []).map((review) => (
                  <span
                    key={`${review.reviewedAt}-${review.rating}`}
                    className={s.Review}
                    data-rating={review.rating}
                  >
                    {ratingLabel(review.rating, t)} · {formatDateTimeMinute(review.reviewedAt)}
                  </span>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {content && isSentence && (
        <>
          <section className={s.Section}>
            <h2>{t('words.meaning')}</h2>
            <p className={content.translation ? s.MeaningText : s.Muted}>
              {content.translation || t('sentences.noTranslation')}
            </p>
          </section>

          <section className={s.Section}>
            <h2>{t('sentences.chunks')}</h2>
            {chunks.length === 0 && <p className={s.Muted}>{t('sentences.noChunks')}</p>}
            {chunks.length > 0 && (
              <div className={s.Chunks}>
                {chunks.map((chunk) => {
                  const chunkText = chunk.text.trim()
                  const hash = textHash(chunkText)
                  const entry = contentIndex.get(hash)
                  const added = entry !== undefined
                  let chunkContent: React.ReactNode = chunk.text
                  if (chunkText) {
                    chunkContent = (
                      <HoverPopover
                        actionLabel={cardActionLabel(added)}
                        done={added}
                        onAction={() => openChunkDraft(chunk)}
                        onView={contentViewHandler(entry)}
                        onPlay={() => play(chunkText)}
                        playDisabled={!ttsReady}
                        playLoading={audioLoading}
                      >
                        <span>{chunk.text}</span>
                      </HoverPopover>
                    )
                  }
                  return (
                    <LabeledPill key={chunk.index} label={chunk.roleLabel}>
                      {chunkContent}
                    </LabeledPill>
                  )
                })}
              </div>
            )}
          </section>

          <section className={s.Section}>
            <h2>{t('sentences.units')}</h2>
            {units.length === 0 && <p className={s.Muted}>{t('sentences.noUnits')}</p>}
            {units.length > 0 && (
              <ol className={s.UnitList}>
                {units.map((unit) => (
                  <li key={unit.index} className={s.UnitItem}>
                    <span className={s.UnitIndex}>{unit.index + 1}</span>
                    <span className={s.UnitKind}>{unitKindLabel(unit.kind)}</span>
                    <span className={s.UnitText}>{unit.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}

      <ConfirmDialog
        open={deleteOpen}
        title={deleteTitle}
        description={deleteDescription}
        confirmLabel={t('common.delete')}
        danger
        busy={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setDeleteOpen(false)}
      />
    </DetailPage>
  )
}

export default ContentDetailPage
