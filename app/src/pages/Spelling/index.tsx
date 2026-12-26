import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useKeyPress } from 'ahooks'
import confetti from 'canvas-confetti'
import { AlertCircle, Settings2Icon, XIcon } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { contentsApi } from '@/api/client'
import { Audio } from '@/components/Audio'
import { Button, Spinner } from '@dianwo.co/ui'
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
import { getCdnUrl } from '@/lib/cdn'
import { parseContent } from '@/utils/content'
import { LeaveDialog } from '@/pages/Practice/components/LeaveDialog'
import { ResultDialog } from '@/pages/Practice/components/ResultDialog'
import { useTranslate } from '@/services/i18n'
import type { Content } from '@/types'
import s from './index.module.less'

interface SpellStep {
  itemIndex: number
  text: string
  translation: string
}

interface StepResult {
  errors: number
  hinted: boolean
  completed: boolean
}

const emptyResults = (count: number): StepResult[] =>
  Array.from({ length: count }, () => ({ errors: 0, hinted: false, completed: false }))

const SpellingPage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const collectionParam = searchParams.get('collection')
  const collectionId = collectionParam && collectionParam.trim() ? collectionParam : null
  const contentParam = searchParams.get('content') ?? searchParams.get('word')
  const singleContentId = contentParam && contentParam.trim() ? contentParam : null
  const goBack = useGoBack(
    singleContentId !== null
      ? `/contents/${singleContentId}`
      : collectionId
        ? `/collections/${collectionId}`
        : '/'
  )
  const limitParam = Number(searchParams.get('limit'))
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 20
  const { models, settings, updateSettings } = useApp()
  const { openSettings } = useSettingsModal()
  const ttsReady = models?.kokoro.available ?? false
  const keyboardTheme = useMemo(
    () =>
      settings.keyboardTheme === 'custom'
        ? createKeyboardTheme(settings.keyboardColors)
        : (THEMES[settings.keyboardTheme] ?? THEMES.ocean),
    [settings.keyboardColors, settings.keyboardTheme]
  )

  const [items, setItems] = useState<Content[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [audioReady, setAudioReady] = useState(false)
  const [index, setIndex] = useState(0)
  const [sessionKey, setSessionKey] = useState(0)
  const [results, setResults] = useState<StepResult[]>([])
  const [hint, setHint] = useState(false)
  const [combo, setCombo] = useState(0)
  const [maxCombo, setMaxCombo] = useState(0)
  const [resultOpen, setResultOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const resultsRef = useRef<StepResult[]>([])
  const wordSuccessAudioRef = useRef<HTMLAudioElement>(null)
  const successAudioRef = useRef<HTMLAudioElement>(null)
  const failAudioRef = useRef<HTMLAudioElement>(null)

  const { play } = usePronunciation({
    voice: settings.voice,
    speed: settings.speed,
  })

  const steps = useMemo<SpellStep[]>(
    () =>
      items
        .flatMap((item, itemIndex) => {
          const parsed = parseContent(item)
          if (parsed.kind !== 'sentence') {
            return [
              {
                itemIndex,
                text: parsed.text,
                translation: parsed.translation || t('words.noMeaning'),
              },
            ]
          }
          const chunks = parsed.meta.chunks
          return parsed.meta.units.map((unit) => {
            const text =
              unit.chunkIndexes
                .map((chunkIndex) => chunks[chunkIndex]?.text ?? '')
                .filter(Boolean)
                .join(' ') || unit.text
            const unitTranslation = unit.chunkIndexes
              .map((chunkIndex) => chunks[chunkIndex]?.translation)
              .filter((value): value is string => Boolean(value))
              .join('')
            const translation =
              (unit.kind === 'full' ? parsed.translation : unitTranslation) ||
              parsed.translation ||
              t('practice.noTranslation')
            return { itemIndex, text, translation }
          })
        })
        .filter((step) => step.text.trim()),
    [items, t]
  )

  const currentStep = steps[index] ?? null
  const correctCount = results.filter(
    (result) => result.completed && result.errors === 0 && !result.hinted
  ).length
  const correctRate = results.length
    ? String(Math.round((correctCount / results.length) * 100))
    : '0'

  const resetSession = useCallback((stepsLength: number) => {
    const initial = emptyResults(stepsLength)
    resultsRef.current = initial
    setResults(initial)
    setIndex(0)
    setHint(false)
    setCombo(0)
    setMaxCombo(0)
    setResultOpen(false)
    setLeaveOpen(false)
    setSessionKey((previous) => previous + 1)
  }, [])

  const loadQueue = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      if (singleContentId !== null) {
        const content = await contentsApi.get(singleContentId)
        setItems([content])
      } else {
        setItems(await contentsApi.queue({ collectionId: collectionId, limit }))
      }
    } catch (nextError) {
      setItems([])
      setLoadError(
        t('spell.loadFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    } finally {
      setLoading(false)
    }
  }, [collectionId, limit, singleContentId, t])

  useEffect(() => {
    loadQueue()
  }, [loadQueue])

  useEffect(() => {
    resetSession(steps.length)
  }, [resetSession, steps.length])

  useEffect(() => {
    setAudioReady(false)
    if (loading) {
      fullscreenLoader.show()
      return () => fullscreenLoader.hidden()
    }
    setAudioReady(true)
    fullscreenLoader.hidden()
  }, [loading, steps.length])

  useEffect(() => {
    if (!audioReady || resultOpen || leaveOpen) {
      return
    }
    if (currentStep && ttsReady) {
      play(currentStep.text)
    }
  }, [audioReady, currentStep, leaveOpen, play, resultOpen, ttsReady])

  const markHinted = useCallback((stepIndex: number) => {
    const next = resultsRef.current.map((result, resultIndex) =>
      resultIndex === stepIndex ? { ...result, hinted: true } : result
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

  const rateCard = (itemIndex: number, finalResults: StepResult[]) => {
    const item = items[itemIndex]
    if (!item) {
      return
    }
    const cardResults = finalResults.filter(
      (_, resultIndex) => steps[resultIndex]?.itemIndex === itemIndex
    )
    const errors = cardResults.reduce((total, result) => total + result.errors, 0)
    const hinted = cardResults.some((result) => result.hinted)
    const rating = errors === 0 && !hinted ? 4 : errors <= 2 ? 3 : 2
    const request = contentsApi.createReview(item.id, rating)
    request.catch((nextError) =>
      setSubmitError(
        t('spell.submitFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    )
  }

  const handleSubmit = (finalMaxCombo: number) => {
    setResultOpen(true)
    setMaxCombo(finalMaxCombo)
    playSuccessAudio()
    confetti({
      particleCount: 100,
      spread: 100,
      origin: { y: 0.6 },
      zIndex: 1001,
    })
  }

  const handleWordSuccess = () => {
    if (!currentStep || resultOpen) {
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

    const itemIndex = currentStep.itemIndex
    const nextStep = steps[index + 1]
    if (!nextStep || nextStep.itemIndex !== itemIndex) {
      rateCard(itemIndex, next)
    }

    if (index >= steps.length - 1) {
      handleSubmit(nextMaxCombo)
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
    if (currentStep) {
      play(currentStep.text)
    }
  }

  const handleToggleHint = () => {
    const next = !hint
    setHint(next)
    if (next) {
      markHinted(index)
    }
  }

  const handlePlayCurrentAudio = () => {
    if (!currentStep) {
      return
    }
    play(currentStep.text)
  }

  const exit = () => {
    if (singleContentId !== null) {
      navigate(`/contents/${singleContentId}`, { replace: true })
    } else if (collectionId) {
      navigate(`/collections/${collectionId}`, { replace: true })
    } else {
      navigate('/', { replace: true })
    }
  }

  useKeyPress(['ctrl.singlequote', 'meta.singlequote'], () => {
    if (resultOpen || leaveOpen) {
      return
    }
    handlePlayCurrentAudio()
  })

  useKeyPress(['ctrl.semicolon', 'meta.semicolon'], () => {
    if (resultOpen || leaveOpen) {
      return
    }
    handleToggleHint()
  })

  useKeyPress(['enter'], () => {
    if (resultOpen) {
      exit()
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
          <Spinner className={s.SpinFallback} />
          <div className={s.EmptyDesc}>{t('practice.loading')}</div>
        </div>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className={s.Page}>
        <div className={s.EmptyWrapper}>
          <AlertCircle className={s.EmptyIcon} />
          <div className={s.EmptyDesc}>{loadError}</div>
          <div className={s.EmptyActions}>
            <Button variant="primary" onClick={exit}>
              {t('practice.back')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (!steps.length) {
    return (
      <div className={s.Page}>
        <div className={s.EmptyWrapper}>
          <div className={s.EmptyDesc}>{t('spell.noItems')}</div>
          <div className={s.EmptyActions}>
            <Button variant="primary" onClick={exit}>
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
            current={resultOpen ? steps.length : index}
            total={steps.length}
          />
        </div>
        <Settings2Icon className={s.CloseIcon} onClick={() => openSettings('appearance')} />
      </div>

      <div className={s.WordWrapper}>
        <div className={s.ComboWrapper}>
          <Combo value={combo} />
        </div>
        <div className={s.WordSpellingTrans}>{currentStep?.translation}</div>

        {currentStep && (
          <WordInput
            key={`${sessionKey}-${index}-${currentStep.text}`}
            word={currentStep.text}
            onSuccess={handleWordSuccess}
            onError={handleError}
            showAnswer={hint}
            disableKeyEvent={resultOpen || leaveOpen}
          />
        )}

        {ttsReady ? null : (
          <div className={s.Notice}>
            <AlertCircle />
            <span>{t('practice.ttsMissing')}</span>
            <Button variant="soft" size="sm" onClick={() => openSettings('models')}>
              {t('library.goModels')}
            </Button>
          </div>
        )}

        {submitError && <div className={s.NoticeError}>{submitError}</div>}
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
        onContinue={exit}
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

export default SpellingPage
