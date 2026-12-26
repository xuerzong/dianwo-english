import type React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Check, RotateCcw, Sparkles } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { contentsApi } from '@/api/client'
import { Button, Spinner } from '@dianwo.co/ui'
import { BackButton } from '@/components/BackButton'
import { ProgressBar } from '@/components/ProgressBar'
import { PronunciationButton } from '@/components/PronunciationButton'
import { useTranslate } from '@/services/i18n'
import type { Content, WordCollocation, WordExample } from '@/types'
import { cx } from '@/utils'
import { formatUpos, parseContent } from '@/utils/content'
import s from './index.module.less'

type RatingValue = 1 | 2 | 3 | 4

const collocationExamples = (collocation: WordCollocation): WordExample[] => {
  if (collocation.examples.length > 0) {
    return collocation.examples
  }
  if (collocation.example) {
    return [
      {
        sentence: collocation.example,
        translation: collocation.example_translation,
      },
    ]
  }
  return []
}

const ReviewPage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const collectionParam = searchParams.get('collection')
  const collectionId = collectionParam && collectionParam.trim() ? collectionParam : null
  const limitParam = Number(searchParams.get('limit'))
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 20

  const [items, setItems] = useState<Content[]>([])
  const [index, setIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reviewed, setReviewed] = useState(0)
  const [senseIndex, setSenseIndex] = useState(0)

  const loadQueue = useCallback(async () => {
    setLoading(true)
    setDone(false)
    setIndex(0)
    setReviewed(0)
    setRevealed(false)
    try {
      setItems(await contentsApi.queue({ collection_id: collectionId, limit }))
      setError(null)
    } catch (nextError) {
      setError(
        t('review.loadFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    } finally {
      setLoading(false)
    }
  }, [collectionId, limit, t])

  useEffect(() => {
    loadQueue()
  }, [loadQueue])

  const exit = useCallback(() => {
    navigate(collectionId ? `/collections/${collectionId}` : '/')
  }, [collectionId, navigate])

  const current = items[index] ?? null
  const currentId = current?.id ?? null

  useEffect(() => {
    setSenseIndex(0)
  }, [currentId])

  const rate = useCallback(
    async (rating: RatingValue) => {
      if (!current || submitting) {
        return
      }
      setSubmitting(true)
      try {
        await contentsApi.createReview(current.id, rating)
        setReviewed((value) => value + 1)
        if (index + 1 >= items.length) {
          setDone(true)
        } else {
          setIndex(index + 1)
          setRevealed(false)
        }
        setError(null)
      } catch (nextError) {
        setError(
          t('review.reviewFailed', {
            message: nextError instanceof Error ? nextError.message : t('common.unknown'),
          })
        )
      } finally {
        setSubmitting(false)
      }
    },
    [current, index, items.length, submitting, t]
  )

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (loading || done || !current || submitting) {
        return
      }
      const target = event.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') {
        return
      }
      if (!revealed && (event.code === 'Space' || event.key === 'Enter')) {
        event.preventDefault()
        setRevealed(true)
        return
      }
      if (revealed && ['1', '2', '3', '4'].includes(event.key)) {
        event.preventDefault()
        rate(Number(event.key) as RatingValue)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [current, done, loading, rate, revealed, submitting])

  const ratings: Array<{ value: RatingValue; label: string; className: string }> = [
    { value: 1, label: t('words.again'), className: s.Again },
    { value: 2, label: t('words.hard'), className: s.Hard },
    { value: 3, label: t('words.good'), className: s.Good },
    { value: 4, label: t('words.easy'), className: s.Easy },
  ]

  if (loading) {
    return (
      <div className={s.Loading}>
        <Spinner className={s.Spin} />
      </div>
    )
  }

  let content: React.ReactNode = null
  if (items.length === 0) {
    content = (
      <div className={s.Empty}>
        <Sparkles />
        <h1>{t('review.noItems')}</h1>
        <p>{t('review.noItemsDesc')}</p>
        <Button variant="primary" onClick={exit}>
          {t('common.back')}
        </Button>
      </div>
    )
  } else if (done) {
    content = (
      <div className={cx(s.Empty, s.EmptyDone)}>
        <Check />
        <h1>{t('review.completeTitle')}</h1>
        <p>{t('review.completeDesc', { count: reviewed })}</p>
        <div className={s.CompleteActions}>
          <Button variant="primary" onClick={exit}>
            {t('common.back')}
          </Button>
          <Button variant="secondary" onClick={() => loadQueue()}>
            <RotateCcw />
            {t('review.restart')}
          </Button>
        </div>
      </div>
    )
  } else if (current) {
    const isSentence = current.kind === 'sentence'
    const parsed = parseContent(current)
    const phonetic = parsed.meta.phonetic
    const chunks = parsed.meta.chunks
    const inflections = parsed.meta.inflections
    const senses = parsed.meta.senses
    const activeSenseIndex = Math.min(senseIndex, Math.max(senses.length - 1, 0))
    const activeSense = senses[activeSenseIndex] ?? null
    const collocations = parsed.meta.collocations
    const examples = parsed.meta.examples
    content = (
      <div className={s.Body} key={currentId}>
        <section className={s.Card}>
          <div className={s.CardTop}>
            <span className={s.Type}>{t(isSentence ? 'review.sentence' : 'review.word')}</span>
            <span className={s.FrontHint}>
              {t(isSentence ? 'review.frontSentence' : 'review.frontWord')}
            </span>
            <div className={s.Prompt}>
              <span className={isSentence ? s.Sentence : s.Word}>{current.text}</span>
              <PronunciationButton text={current.text} />
            </div>
          </div>

          {revealed && (
            <div className={s.Answer}>
              {!isSentence ? (
                <>
                  {phonetic && <p className={s.Phonetic}>{phonetic}</p>}
                  {current.kind === 'word' && senses.length > 0 ? (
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
                        <div className={s.Sense} role="tabpanel">
                          <span className={s.SenseTranslation}>{activeSense.translation}</span>
                          {activeSense.phrases.slice(0, 1).map((phrase) => (
                            <div key={phrase.phrase} className={s.Collocation}>
                              <div className={s.CollocationHead}>
                                <BookOpen />
                                <strong>{phrase.phrase}</strong>
                                {phrase.translation && (
                                  <span className={s.CollocationMeaning}>{phrase.translation}</span>
                                )}
                              </div>
                              {phrase.examples.slice(0, 2).map((example, exampleIndex) => (
                                <div key={`${example.sentence}-${exampleIndex}`}>
                                  <p className={s.Example}>{example.sentence}</p>
                                  {example.translation && (
                                    <p className={s.ExampleTranslation}>{example.translation}</p>
                                  )}
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className={s.Meaning}>{current.translation || t('words.noMeaning')}</div>
                  )}

                  {current.kind === 'word' ? (
                    <>
                      {inflections.length > 0 && (
                        <div className={s.Inflections}>
                          {inflections.map((inflection) => (
                            <span key={`${inflection.label}-${inflection.form}`}>
                              <small>{inflection.label}</small>
                              <strong>{inflection.form}</strong>
                            </span>
                          ))}
                        </div>
                      )}

                      {senses.length === 0 && collocations.length > 0 && (
                        <div className={s.Collocations}>
                          {collocations.slice(0, 2).map((collocation) => (
                            <div key={collocation.phrase} className={s.Collocation}>
                              <div className={s.CollocationHead}>
                                <BookOpen />
                                <strong>{collocation.phrase}</strong>
                                {collocation.meaning && (
                                  <span className={s.CollocationMeaning}>
                                    {collocation.meaning}
                                  </span>
                                )}
                              </div>
                              {collocationExamples(collocation)
                                .slice(0, 2)
                                .map((example, exampleIndex) => (
                                  <div key={`${example.sentence}-${exampleIndex}`}>
                                    <p className={s.Example}>{example.sentence}</p>
                                    {example.translation && (
                                      <p className={s.ExampleTranslation}>{example.translation}</p>
                                    )}
                                  </div>
                                ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    examples.length > 0 && (
                      <div className={s.Collocations}>
                        {examples.slice(0, 3).map((example) => (
                          <div key={example.sentence} className={s.Collocation}>
                            <p className={s.Example}>{example.sentence}</p>
                            {example.translation && (
                              <p className={s.ExampleTranslation}>{example.translation}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  )}
                </>
              ) : (
                <>
                  <div className={s.Meaning}>
                    {current.translation || t('review.noTranslation')}
                  </div>
                  {chunks.length > 0 && (
                    <div className={s.Chunks}>
                      {chunks.map((chunk) => (
                        <span key={chunk.index} className={s.Chunk}>
                          <small>{chunk.role_label}</small>
                          {chunk.text}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>

        {!revealed ? (
          <Button variant="primary" size="lg" block onClick={() => setRevealed(true)}>
            {t('words.showAnswer')}
            <span className={s.KeyHint}>Space</span>
          </Button>
        ) : (
          <div className={s.RatingBar}>
            <div className={s.Ratings}>
              {ratings.map((rating) => (
                <Button
                  key={rating.value}
                  variant="primary"
                  className={rating.className}
                  loading={submitting}
                  onClick={() => rate(rating.value)}
                >
                  {rating.label}
                  <span className={s.KeyHint}>{rating.value}</span>
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={s.Page}>
      {items.length > 0 && (
        <header className={s.Header}>
          <BackButton onClick={exit} />
          <div className={s.Progress}>
            <ProgressBar total={items.length} current={done ? items.length : index} color="green" />
          </div>
        </header>
      )}

      {error && <p className={s.Error}>{error}</p>}

      {content}
    </div>
  )
}

export default ReviewPage
