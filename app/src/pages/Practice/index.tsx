import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useKeyPress } from 'ahooks'
import confetti from 'canvas-confetti'
import { AlertCircle, Settings2Icon, XIcon } from 'lucide-react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ApiError, contentsApi } from '@/api/client'
import { Audio } from '@/components/Audio'
import { Button, Loader } from '@dianwo.co/ui'
import { Combo } from '@/components/Combo'
import { fullscreenLoader } from '@/components/FullscreenLoader'
import { Keyboard } from '@/components/Keyboard'
import { THEMES, createKeyboardTheme } from '@/components/MechanicalKeyboard/constants'
import { MechanicalKeyboard } from '@/components/MechanicalKeyboard'
import { ProgressBar } from '@/components/ProgressBar'
import { WordInput } from '@/components/Word'
import { useApp } from '@/context/AppContext'
import { useSettingsModal } from '@/context/SettingsModalContext'
import { useGoBack } from '@/hooks/useGoBack'
import { usePronunciation } from '@/hooks/usePronunciation'
import dayjs from '@/lib/dayjs'
import { getCdnUrl } from '@/lib/cdn'
import { useTranslate } from '@/services/i18n'
import { parseContent } from '@/utils/content'
import type { Content } from '@/types'
import { LeaveDialog } from './components/LeaveDialog'
import { ResultDialog } from './components/ResultDialog'
import s from './index.module.less'

interface UnitResult {
  errors: number
  hinted: boolean
  completed: boolean
}

const emptyResults = (count: number): UnitResult[] =>
  Array.from({ length: count }, () => ({
    errors: 0,
    hinted: false,
    completed: false,
  }))

const PracticePage: React.FC = () => {
  const t = useTranslate()
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const sentenceId = id ?? ''
  const goBack = useGoBack(sentenceId ? `/contents/${sentenceId}` : '/')
  const collectionParam = searchParams.get('collection')
  const collectionId = collectionParam && collectionParam.trim() ? collectionParam : null
  const { models, modelsLoading, settings, updateSettings } = useApp()
  const { openSettings } = useSettingsModal()
  const ttsReady = models?.kokoro.available ?? false
  const keyboardTheme = useMemo(
    () =>
      settings.keyboardTheme === 'custom'
        ? createKeyboardTheme(settings.keyboardColors)
        : (THEMES[settings.keyboardTheme] ?? THEMES.ocean),
    [settings.keyboardColors, settings.keyboardTheme]
  )

  const [sentence, setSentence] = useState<Content | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [audioPrepared, setAudioPrepared] = useState(false)
  const [collectionSentenceIds, setCollectionSentenceIds] = useState<string[] | null>(null)

  const [index, setIndex] = useState(0)
  const [sessionKey, setSessionKey] = useState(0)
  const [results, setResults] = useState<UnitResult[]>([])
  const [hint, setHint] = useState(false)
  const [combo, setCombo] = useState(0)
  const [maxCombo, setMaxCombo] = useState(0)
  const [resultOpen, setResultOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)

  const resultsRef = useRef<UnitResult[]>([])
  const startedAtRef = useRef(0)
  const wordSuccessAudioRef = useRef<HTMLAudioElement>(null)
  const successAudioRef = useRef<HTMLAudioElement>(null)
  const failAudioRef = useRef<HTMLAudioElement>(null)

  const { play, prefetch } = usePronunciation({
    voice: settings.voice,
    speed: settings.speed,
  })

  const parsed = useMemo(() => (sentence ? parseContent(sentence) : null), [sentence])
  const chunks = useMemo(() => parsed?.meta.chunks ?? [], [parsed])
  const units = useMemo(() => parsed?.meta.units ?? [], [parsed])
  const currentUnit = units[index] ?? null
  const currentWord = currentUnit
    ? currentUnit.chunkIndexes
        .map((chunkIndex) => chunks[chunkIndex]?.text ?? '')
        .filter(Boolean)
        .join(' ') || currentUnit.text
    : ''
  const unitTranslation = currentUnit
    ? currentUnit.chunkIndexes
        .map((chunkIndex) => chunks[chunkIndex]?.translation)
        .filter((value): value is string => Boolean(value))
        .join('')
    : ''
  const translation =
    (currentUnit?.kind === 'full' ? sentence?.translation : unitTranslation) ||
    sentence?.translation ||
    t('practice.noTranslation')
  const correctCount = results.filter(
    (result) => result.completed && result.errors === 0 && !result.hinted
  ).length
  const correctRate = results.length
    ? String(Math.round((correctCount / results.length) * 100))
    : '0'
  const collectionSentenceIndex =
    collectionSentenceIds && sentence ? collectionSentenceIds.indexOf(sentence.id) : -1
  const hasNextCollectionSentence =
    collectionSentenceIds === null
      ? true
      : collectionSentenceIndex >= 0 && collectionSentenceIndex < collectionSentenceIds.length - 1
  const continueLabel =
    collectionId !== null
      ? hasNextCollectionSentence
        ? t('practice.resultNext')
        : t('practice.resultFinishCollection')
      : t('practice.resultContinue')

  const resetSession = useCallback((next: Content) => {
    const initial = emptyResults(parseContent(next).meta.units.length)
    resultsRef.current = initial
    setResults(initial)
    setIndex(0)
    setHint(false)
    setCombo(0)
    setMaxCombo(0)
    setResultOpen(false)
    setLeaveOpen(false)
    setSessionKey((previous) => previous + 1)
    startedAtRef.current = dayjs().valueOf()
  }, [])

  useEffect(() => {
    setAudioPrepared(false)
    fullscreenLoader.show()
    return () => {
      fullscreenLoader.hidden()
    }
  }, [sentenceId])

  useEffect(() => {
    if (audioPrepared) {
      return
    }
    if (loading || modelsLoading) {
      return
    }
    if (sentence && sentence.id !== sentenceId) {
      return
    }
    setAudioPrepared(true)
    fullscreenLoader.hidden()
  }, [audioPrepared, loading, modelsLoading, sentence, sentenceId, ttsReady])

  useEffect(() => {
    if (collectionId === null) {
      setCollectionSentenceIds(null)
      return
    }

    let cancelled = false
    contentsApi
      .list({ kind: 'sentence' })
      .then((list) => {
        if (cancelled) {
          return
        }
        setCollectionSentenceIds(
          list
            .filter((item) =>
              item.collections.some((collection) => collection.id === collectionId)
            )
            .map((item) => item.id)
        )
      })
      .catch(() => {
        if (!cancelled) {
          setCollectionSentenceIds([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [collectionId])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setNotFound(false)

    if (!sentenceId) {
      setSentence(null)
      setLoading(false)
      setNotFound(true)
      setLoadError(t('practice.notFound'))
      return
    }

    contentsApi
      .get(sentenceId)
      .then((next) => {
        if (cancelled) {
          return
        }
        setSentence(next)
        resetSession(next)
      })
      .catch((error) => {
        if (cancelled) {
          return
        }
        setSentence(null)
        const status = error instanceof ApiError ? error.status : 0
        setNotFound(status === 404)
        setLoadError(
          error instanceof ApiError
            ? error.message
            : t('practice.loadFailed', {
                message: error instanceof Error ? error.message : t('common.unknown'),
              })
        )
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [resetSession, sentenceId, t])

  useEffect(() => {
    if (!audioPrepared || !sentence || resultOpen || loading) {
      return
    }
    const unit = units[index]
    if (unit && ttsReady) {
      play(unit.text)
    }
  }, [audioPrepared, index, loading, play, resultOpen, sentence, ttsReady, units])

  useEffect(() => {
    if (!audioPrepared || !sentence) {
      return
    }
    const next = units[index + 1]
    if (next && ttsReady) {
      prefetch(next.text)
    }
  }, [audioPrepared, index, prefetch, sentence, ttsReady, units])

  const markHinted = useCallback((unitIndex: number) => {
    const next = resultsRef.current.map((result, resultIndex) =>
      resultIndex === unitIndex ? { ...result, hinted: true } : result
    )
    resultsRef.current = next
    setResults(next)
  }, [])

  const playWordSuccessAudio = () => {
    if (!settings.soundEnabled) {
      return
    }
    const audio = wordSuccessAudioRef.current
    if (audio) {
      audio.volume = Math.min(1, Math.max(0, settings.successVolume))
      audio.currentTime = 0
      audio.play().catch(() => {})
    }
  }

  const playSuccessAudio = () => {
    if (!settings.soundEnabled) {
      return
    }
    const audio = successAudioRef.current
    if (audio) {
      audio.volume = Math.min(1, Math.max(0, settings.completeVolume))
      audio.currentTime = 0
      audio.play().catch(() => {})
    }
  }

  const playFailAudio = () => {
    if (!settings.soundEnabled) {
      return
    }
    const audio = failAudioRef.current
    if (audio) {
      audio.volume = Math.min(1, Math.max(0, settings.failureVolume))
      audio.currentTime = 0
      audio.play().catch(() => {})
    }
  }

  const handlePlayCurrentWordAudio = () => {
    if (!currentUnit || !ttsReady) {
      return
    }
    play(currentUnit.text)
  }

  const handleSubmit = (finalResults: UnitResult[], finalMaxCombo: number) => {
    setResultOpen(true)
    const seconds = Math.max(0.1, (dayjs().valueOf() - startedAtRef.current) / 1000)
    setMaxCombo(finalMaxCombo)
    playSuccessAudio()
    confetti({
      particleCount: 100,
      spread: 100,
      origin: { y: 0.6 },
      zIndex: 1001,
    })

    if (!sentence) {
      return
    }
    const passed = finalResults.filter(
      (result) => result.completed && result.errors === 0 && !result.hinted
    ).length
    const accuracy = finalResults.length ? passed / finalResults.length : 0
    contentsApi
      .recordPractice(sentence.id, {
        accuracy,
        durationSeconds: seconds,
      })
      .then((updated) => setSentence(updated))
      .catch(() => {})
  }

  const handleWordSuccess = () => {
    if (!currentUnit || resultOpen) {
      return
    }
    const current = resultsRef.current[index]
    const firstTry = !hint && !current?.hinted && (current?.errors ?? 0) === 0
    const nextCombo = firstTry ? combo + 1 : 0
    const nextMaxCombo = Math.max(maxCombo, nextCombo)
    setCombo(nextCombo)
    setMaxCombo(nextMaxCombo)

    const next = resultsRef.current.map((result, resultIndex) =>
      resultIndex === index ? { ...result, completed: true, hinted: result.hinted || hint } : result
    )
    resultsRef.current = next
    setResults(next)
    playWordSuccessAudio()

    if (index >= units.length - 1) {
      handleSubmit(next, nextMaxCombo)
      return
    }

    setIndex(index + 1)
    setHint(false)
  }

  const handleError = () => {
    const next = resultsRef.current.map((result, resultIndex) =>
      resultIndex === index ? { ...result, errors: result.errors + 1 } : result
    )
    resultsRef.current = next
    setResults(next)
    setCombo(0)
    playFailAudio()
    handlePlayCurrentWordAudio()
  }

  const handleToggleHint = () => {
    const next = !hint
    setHint(next)
    if (next) {
      markHinted(index)
    }
  }

  const handleContinue = () => {
    if (!sentence) {
      return
    }
    resetSession(sentence)
    if (units[0] && ttsReady) {
      play(units[0].text)
    }
  }

  const handleResultContinue = async () => {
    if (collectionId === null) {
      handleContinue()
      return
    }
    if (!sentence) {
      return
    }

    let ids = collectionSentenceIds
    if (ids === null) {
      try {
        const list = await contentsApi.list({ kind: 'sentence' })
        ids = list
            .filter((item) =>
              item.collections.some((collection) => collection.id === collectionId)
            )
            .map((item) => item.id)
        setCollectionSentenceIds(ids)
      } catch {
        ids = []
      }
    }

    const currentIndex = ids.indexOf(sentence.id)
    const nextId = currentIndex >= 0 ? ids[currentIndex + 1] : undefined
    navigate(
      nextId
        ? `/practice/${nextId}?collection=${collectionId}`
        : `/library?collection=${collectionId}`
    )
  }

  useKeyPress(['ctrl.singlequote', 'meta.singlequote'], () => {
    if (resultOpen || leaveOpen) {
      return
    }
    handlePlayCurrentWordAudio()
  })

  useKeyPress(['ctrl.semicolon', 'meta.semicolon'], () => {
    if (resultOpen || leaveOpen) {
      return
    }
    handleToggleHint()
  })

  useKeyPress(['enter'], () => {
    if (resultOpen) {
      handleResultContinue()
    }
  })

  const commands = [
    { key: "CTRL+'", label: t('practice.commandPlay') },
    { key: 'CTRL+;', label: t('practice.commandHint') },
    { key: 'ENTER', label: t('practice.commandCheck') },
  ]

  if (loading) {
    return (
      <div className={s.Page}>
        <div className={s.EmptyWrapper}>
          <Loader className={s.LoadingLogo} />
          <div className={s.EmptyDesc}>{t('practice.loading')}</div>
        </div>
      </div>
    )
  }

  if (loadError || !sentence) {
    return (
      <div className={s.Page}>
        <div className={s.EmptyWrapper}>
          <AlertCircle className={s.EmptyIcon} />
          <div className={s.EmptyDesc}>{notFound ? t('practice.notFound') : loadError}</div>
          <div className={s.EmptyActions}>
            <Button variant="primary" onClick={() => navigate('/')}>
              {t('practice.back')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (!units.length) {
    return (
      <div className={s.Page}>
        <div className={s.EmptyWrapper}>
          <div className={s.EmptyDesc}>{t('practice.noUnits')}</div>
          <div className={s.EmptyActions}>
            <Button variant="primary" onClick={() => navigate('/')}>
              {t('practice.back')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={s.Page}>
      <div className={s.Header}>
        <XIcon className={s.CloseIcon} onClick={() => setLeaveOpen(true)} />
        <div className={s.ProgressBarWrapper}>
          <ProgressBar
            color="green"
            current={resultOpen ? units.length : index}
            total={units.length}
          />
        </div>
        <Settings2Icon className={s.CloseIcon} onClick={() => openSettings('appearance')} />
      </div>

      <div className={s.WordWrapper}>
        <div className={s.ComboWrapper}>
          <Combo value={combo} />
        </div>
        <div className={s.WordSpellingTrans}>{translation}</div>

        {currentUnit && (
          <WordInput
            key={`${sentence.id}-${sessionKey}-${index}-${currentWord}`}
            word={currentWord}
            onSuccess={handleWordSuccess}
            onError={handleError}
            showAnswer={hint}
            disableKeyEvent={resultOpen || leaveOpen}
          />
        )}

        {!ttsReady && (
          <div className={s.Notice}>
            <AlertCircle />
            <span>{t('practice.ttsMissing')}</span>
            <Button variant="soft" size="sm" onClick={() => openSettings('models')}>
              {t('library.goModels')}
            </Button>
          </div>
        )}
      </div>

      <div className={s.KeyboardDock}>
        <div className={s.CommandWrapper}>
          {commands.map((command) => (
            <label key={command.key} className={s.CommandLabel}>
              <Keyboard>{command.key}</Keyboard>
              <span>{command.label}</span>
            </label>
          ))}
        </div>
        <MechanicalKeyboard
          theme={keyboardTheme}
          volume={settings.keyboardVolume}
          switchType={settings.keyboardSwitch}
          onVolumeChange={(volume) => updateSettings({ keyboardVolume: volume })}
          enableSound={settings.soundEnabled}
          disabled={resultOpen || leaveOpen}
          emitKeyEvents
        />
      </div>

      <Audio ref={wordSuccessAudioRef} src={getCdnUrl('/audios/success_1.wav')} />
      <Audio ref={successAudioRef} src={getCdnUrl('/audios/success_4.mp3')} />
      <Audio ref={failAudioRef} src={getCdnUrl('/audios/error.mp3')} />

      <ResultDialog
        open={resultOpen}
        onOpenChange={setResultOpen}
        onOk={goBack}
        onContinue={handleResultContinue}
        continueLabel={continueLabel}
        correctRate={correctRate}
        maxComboCount={maxCombo}
      />

      <LeaveDialog
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        onOk={goBack}
        onCancel={() => setLeaveOpen(false)}
      />
    </div>
  )
}

export default PracticePage
