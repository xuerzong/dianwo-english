import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { Sparkles, Trash2 } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import {
  Button,
  CommandSelect,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Textarea,
} from '@dianwo.co/ui'
import { BackButton } from '@/components/BackButton'
import { useApp } from '@/context/AppContext'
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport'
import { useTranslate } from '@/services/i18n'
import { translateChineseToEnglish, translateSentence } from '@/services/llm'
import type { SentenceLLMConfig, WordExample, WordInflection } from '@/types'
import { formatUpos } from '@/utils/content'
import s from './index.module.less'

const UPOS_VALUES = [
  'noun',
  'verb',
  'adjective',
  'adverb',
  'pronoun',
  'preposition',
  'conjunction',
  'interjection',
  'numeral',
  'article',
  'determiner',
  'auxiliary verb',
  'modal verb',
  'particle',
] as const

const INFLECTION_LABEL_KEYS = [
  'words.inflectionPlural',
  'words.inflectionThirdPerson',
  'words.inflectionPast',
  'words.inflectionPastParticiple',
  'words.inflectionPresentParticiple',
  'words.inflectionComparative',
  'words.inflectionSuperlative',
] as const

interface BaseDialogProps<T> {
  open: boolean
  onOpenChange: (open: boolean) => void
  editing: boolean
  value: T
  onSave: (value: T) => void
}

interface DeletableDialogProps<T> extends BaseDialogProps<T> {
  onDelete?: () => void
}

export interface WordSenseDialogValue {
  upos: string
  translation: string
}

export interface WordPhraseDialogValue {
  phrase: string
  translation: string
}

export interface WordCollocationDialogValue {
  phrase: string
  meaning: string | null
}

const DialogHead: React.FC<{ title: string; onOpenChange: (open: boolean) => void }> = ({
  title,
  onOpenChange,
}) => {
  const t = useTranslate()
  const isMobileViewport = useIsMobileViewport()

  return (
    <DialogHeader className={s.Header}>
      {isMobileViewport && <BackButton onClick={() => onOpenChange(false)} />}
      <DialogTitle className={s.Title}>{title}</DialogTitle>
      {!isMobileViewport && <DialogClose aria-label={t('common.close')} />}
    </DialogHeader>
  )
}

const useAiTranslate = (
  open: boolean,
  source: string,
  target: string,
  onSourceChange: (value: string) => void,
  onTargetChange: (value: string) => void
) => {
  const t = useTranslate()
  const { settings } = useApp()
  const [error, setError] = useState<string | null>(null)
  const llm = useMemo<SentenceLLMConfig | null>(() => {
    const baseUrl = settings.llmBaseUrl.trim()
    const apiKey = settings.llmApiKey.trim()
    const model = settings.llmModel.trim()
    return baseUrl && apiKey && model ? { baseUrl, apiKey, model } : null
  }, [settings.llmApiKey, settings.llmBaseUrl, settings.llmModel])
  const llmAvailable = llm !== null
  const mutation = useMutation({
    mutationFn: async () => {
      if (!llmAvailable) {
        throw new Error(t('words.llmRequired'))
      }
      const trimmedSource = source.trim()
      if (trimmedSource) {
        const result = await translateSentence(trimmedSource, [], llm)
        return { field: 'target' as const, value: result.translation }
      }
      const trimmedTarget = target.trim()
      if (!trimmedTarget) {
        throw new Error(t('library.needText'))
      }
      const value = await translateChineseToEnglish(trimmedTarget, llm)
      return { field: 'source' as const, value }
    },
    onSuccess: (result) => {
      setError(null)
      if (result.field === 'target') {
        onTargetChange(result.value)
      } else {
        onSourceChange(result.value)
      }
    },
    onError: (nextError) => {
      setError(
        t('library.translateFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    },
  })

  useEffect(() => {
    if (open) {
      setError(null)
    }
  }, [open])

  const generating = mutation.isPending
  const disabled = !llmAvailable || generating || (!source.trim() && !target.trim())

  return {
    error,
    generating,
    disabled,
    llmAvailable,
    generate: () => mutation.mutate(),
  }
}

interface DialogActionsProps {
  editing: boolean
  canSave: boolean
  onDelete?: () => void
  leadingAction?: React.ReactNode
  onOpenChange: (open: boolean) => void
}

const DialogActions: React.FC<DialogActionsProps> = ({
  editing,
  canSave,
  onDelete,
  leadingAction,
  onOpenChange,
}) => {
  const t = useTranslate()
  const hasLeading = (editing && onDelete) || leadingAction

  return (
    <DialogFooter>
      {hasLeading && (
        <div className={s.LeadingActions}>
          {editing && onDelete && (
            <Button type="button" variant="danger" className={s.DeleteButton} onClick={onDelete}>
              <Trash2 />
              {t('words.remove')}
            </Button>
          )}
          {leadingAction}
        </div>
      )}
      <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
        {t('common.cancel')}
      </Button>
      <Button type="submit" variant="primary" disabled={!canSave}>
        {editing ? t('common.save') : t('common.create')}
      </Button>
    </DialogFooter>
  )
}

export const WordInflectionDialog: React.FC<BaseDialogProps<WordInflection>> = ({
  open,
  onOpenChange,
  editing,
  value,
  onSave,
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    if (open) {
      setDraft(value)
    }
  }, [open, value])

  const canSave = Boolean(draft.label.trim() && draft.form.trim())
  const labelOptions = INFLECTION_LABEL_KEYS.map((key) => ({
    value: t(key),
    label: t(key),
  }))
  const labelValue = draft.label.trim()
  const options =
    labelValue && !labelOptions.some((option) => option.value === labelValue)
      ? [{ value: labelValue, label: labelValue }, ...labelOptions]
      : labelOptions

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    onSave({ label: draft.label.trim(), form: draft.form.trim() })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} mobilePresentation="page">
      <DialogContent size="md" className={s.Dialog}>
        <DialogHead
          title={editing ? t('words.editInflection') : t('words.addInflection')}
          onOpenChange={onOpenChange}
        />
        <form className={s.Form} onSubmit={handleSubmit}>
          <Field label={t('words.inflectionLabel')} htmlFor="word-inflection-label">
            <CommandSelect
              id="word-inflection-label"
              value={draft.label}
              ariaLabel={t('words.inflectionLabel')}
              placeholder={t('words.inflectionLabel')}
              options={options}
              onValueChange={(next) => setDraft((current) => ({ ...current, label: next }))}
            />
          </Field>
          <Field label={t('words.inflectionForm')} htmlFor="word-inflection-form">
            <Input
              id="word-inflection-form"
              value={draft.form}
              maxLength={100}
              placeholder={t('words.inflectionForm')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, form: event.target.value }))
              }
            />
          </Field>
          <DialogActions editing={editing} canSave={canSave} onOpenChange={onOpenChange} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

export const WordSenseDialog: React.FC<BaseDialogProps<WordSenseDialogValue>> = ({
  open,
  onOpenChange,
  editing,
  value,
  onSave,
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    if (open) {
      setDraft(value)
    }
  }, [open, value])

  const canSave = Boolean(draft.upos.trim() && draft.translation.trim())
  const options = [
    ...(draft.upos && !UPOS_VALUES.some((item) => item === draft.upos)
      ? [{ value: draft.upos, label: formatUpos(draft.upos) }]
      : []),
    ...UPOS_VALUES.map((item) => ({ value: item, label: formatUpos(item) })),
  ]

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    onSave({ upos: draft.upos.trim(), translation: draft.translation.trim() })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} mobilePresentation="page">
      <DialogContent size="md" className={s.Dialog}>
        <DialogHead
          title={editing ? t('words.editSense') : t('words.addSense')}
          onOpenChange={onOpenChange}
        />
        <form className={s.Form} onSubmit={handleSubmit}>
          <Field label={t('words.upos')} htmlFor="word-sense-upos">
            <CommandSelect
              id="word-sense-upos"
              value={draft.upos}
              ariaLabel={t('words.upos')}
              placeholder={t('words.uposPlaceholder')}
              options={options}
              onValueChange={(next) => setDraft((current) => ({ ...current, upos: next }))}
            />
          </Field>
          <Field label={t('words.senseTranslation')} htmlFor="word-sense-translation">
            <Textarea
              id="word-sense-translation"
              value={draft.translation}
              rows={3}
              maxLength={1000}
              placeholder={t('words.senseTranslation')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, translation: event.target.value }))
              }
            />
          </Field>
          <DialogActions editing={editing} canSave={canSave} onOpenChange={onOpenChange} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

export const WordPhraseDialog: React.FC<DeletableDialogProps<WordPhraseDialogValue>> = ({
  open,
  onOpenChange,
  editing,
  value,
  onSave,
  onDelete,
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    if (open) {
      setDraft(value)
    }
  }, [open, value])

  const canSave = Boolean(draft.phrase.trim() && draft.translation.trim())
  const ai = useAiTranslate(
    open,
    draft.phrase,
    draft.translation,
    (value) => setDraft((current) => ({ ...current, phrase: value })),
    (value) => setDraft((current) => ({ ...current, translation: value }))
  )

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    onSave({ phrase: draft.phrase.trim(), translation: draft.translation.trim() })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} mobilePresentation="page">
      <DialogContent size="md" className={s.Dialog}>
        <DialogHead
          title={editing ? t('words.editPhraseTitle') : t('words.addPhrase')}
          onOpenChange={onOpenChange}
        />
        <form className={s.Form} onSubmit={handleSubmit}>
          <Field label={t('words.phraseLabel')} htmlFor="word-phrase-text">
            <Input
              id="word-phrase-text"
              value={draft.phrase}
              maxLength={200}
              placeholder={t('words.phraseLabel')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, phrase: event.target.value }))
              }
            />
          </Field>
          <Field label={t('words.phraseTranslation')} htmlFor="word-phrase-translation">
            <Textarea
              id="word-phrase-translation"
              value={draft.translation}
              rows={2}
              maxLength={1000}
              placeholder={t('words.phraseTranslation')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, translation: event.target.value }))
              }
            />
          </Field>
          {!ai.llmAvailable && <p className={s.Hint}>{t('words.llmRequired')}</p>}
          {ai.error && <p className={s.Error}>{ai.error}</p>}
          <DialogActions
            editing={editing}
            canSave={canSave}
            onDelete={onDelete}
            leadingAction={
              <Button
                type="button"
                variant="soft"
                size="sm"
                className={s.AiButton}
                loading={ai.generating}
                disabled={ai.disabled}
                onClick={() => ai.generate()}
              >
                {!ai.generating && <Sparkles />}
                {ai.generating ? t('library.generating') : t('library.aiGenerate')}
              </Button>
            }
            onOpenChange={onOpenChange}
          />
        </form>
      </DialogContent>
    </Dialog>
  )
}

export const WordCollocationDialog: React.FC<DeletableDialogProps<WordCollocationDialogValue>> = ({
  open,
  onOpenChange,
  editing,
  value,
  onSave,
  onDelete,
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    if (open) {
      setDraft(value)
    }
  }, [open, value])

  const canSave = Boolean(draft.phrase.trim())

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    onSave({
      phrase: draft.phrase.trim(),
      meaning: draft.meaning?.trim() || null,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} mobilePresentation="page">
      <DialogContent size="md" className={s.Dialog}>
        <DialogHead
          title={editing ? t('words.editCollocation') : t('words.addCollocation')}
          onOpenChange={onOpenChange}
        />
        <form className={s.Form} onSubmit={handleSubmit}>
          <Field label={t('words.collocationPhrase')} htmlFor="word-collocation-phrase">
            <Input
              id="word-collocation-phrase"
              value={draft.phrase}
              maxLength={120}
              placeholder={t('words.collocationPhrase')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, phrase: event.target.value }))
              }
            />
          </Field>
          <Field label={t('words.collocationMeaning')} htmlFor="word-collocation-meaning">
            <Textarea
              id="word-collocation-meaning"
              value={draft.meaning ?? ''}
              rows={2}
              maxLength={200}
              placeholder={t('words.collocationMeaning')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, meaning: event.target.value }))
              }
            />
          </Field>
          <DialogActions
            editing={editing}
            canSave={canSave}
            onDelete={onDelete}
            onOpenChange={onOpenChange}
          />
        </form>
      </DialogContent>
    </Dialog>
  )
}

export const WordExampleDialog: React.FC<DeletableDialogProps<WordExample>> = ({
  open,
  onOpenChange,
  editing,
  value,
  onSave,
  onDelete,
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    if (open) {
      setDraft(value)
    }
  }, [open, value])

  const canSave = Boolean(draft.sentence.trim())
  const ai = useAiTranslate(
    open,
    draft.sentence,
    draft.translation ?? '',
    (value) => setDraft((current) => ({ ...current, sentence: value })),
    (value) => setDraft((current) => ({ ...current, translation: value }))
  )

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) {
      return
    }
    onSave({
      sentence: draft.sentence.trim(),
      translation: draft.translation?.trim() || null,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} mobilePresentation="page">
      <DialogContent size="md" className={s.Dialog}>
        <DialogHead
          title={editing ? t('words.editExample') : t('words.addExample')}
          onOpenChange={onOpenChange}
        />
        <form className={s.Form} onSubmit={handleSubmit}>
          <Field label={t('words.exampleSentence')} htmlFor="word-example-sentence">
            <Textarea
              id="word-example-sentence"
              value={draft.sentence}
              rows={2}
              maxLength={300}
              placeholder={t('words.exampleSentence')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, sentence: event.target.value }))
              }
            />
          </Field>
          <Field label={t('words.exampleTranslation')} htmlFor="word-example-translation">
            <Textarea
              id="word-example-translation"
              value={draft.translation ?? ''}
              rows={2}
              maxLength={300}
              placeholder={t('words.exampleTranslation')}
              onChange={(event) =>
                setDraft((current) => ({ ...current, translation: event.target.value }))
              }
            />
          </Field>
          {!ai.llmAvailable && <p className={s.Hint}>{t('words.llmRequired')}</p>}
          {ai.error && <p className={s.Error}>{ai.error}</p>}
          <DialogActions
            editing={editing}
            canSave={canSave}
            onDelete={onDelete}
            leadingAction={
              <Button
                type="button"
                variant="soft"
                size="sm"
                className={s.AiButton}
                loading={ai.generating}
                disabled={ai.disabled}
                onClick={() => ai.generate()}
              >
                {!ai.generating && <Sparkles />}
                {ai.generating ? t('library.generating') : t('library.aiGenerate')}
              </Button>
            }
            onOpenChange={onOpenChange}
          />
        </form>
      </DialogContent>
    </Dialog>
  )
}
