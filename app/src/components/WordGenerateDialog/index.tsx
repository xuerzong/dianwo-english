import React, { useEffect, useState } from 'react'
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  NumberInput,
} from '@dianwo.co/ui'
import { useTranslate } from '@/services/i18n'
import type { WordGenerateOptions, WordKind } from '@/types'
import { cx } from '@/utils'
import s from './index.module.less'

export type WordGenerateScope =
  | 'basic'
  | 'inflections'
  | 'senses'
  | 'collocations'
  | 'examples'
  | 'create'

interface WordGenerateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  kind: WordKind
  scope: WordGenerateScope
  options: WordGenerateOptions
  onConfirm: (options: WordGenerateOptions) => void
}

export const WordGenerateDialog: React.FC<WordGenerateDialogProps> = ({
  open,
  onOpenChange,
  kind,
  scope,
  options,
  onConfirm,
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(options)

  useEffect(() => {
    if (open) {
      setDraft(options)
    }
  }, [open, options])

  const update = (patch: Partial<WordGenerateOptions>) => {
    setDraft((current) => ({ ...current, ...patch }))
  }

  const resolveDescription = (): string => {
    if (scope === 'create') {
      return t('words.generateOptionsDesc')
    }
    if (scope === 'basic') {
      if (kind === 'phrase') {
        return t('words.generatePhraseBasicDesc')
      }
      return t('words.generateBasicDesc')
    }
    if (scope === 'senses') {
      return t('words.generateSensesDesc')
    }
    if (scope === 'collocations') {
      return t('words.generateCollocationsDesc')
    }
    if (scope === 'examples') {
      return t('words.generateExamplesDesc')
    }
    return t('words.generateOptionsDesc')
  }
  const description = resolveDescription()

  const resolveCanConfirm = (): boolean => {
    if (scope === 'create') {
      if (kind === 'word') {
        return Boolean(draft.phonetic || draft.meaning || draft.inflections || draft.collocations)
      }
      return Boolean(draft.meaning || draft.examples)
    }
    if (scope === 'basic') {
      if (kind === 'word') {
        return draft.phonetic || draft.meaning
      }
      return draft.meaning
    }
    if (scope === 'examples') {
      return draft.examples
    }
    return true
  }
  const canConfirm = resolveCanConfirm()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <div>
            <DialogTitle>{t('words.generateOptions')}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
          <DialogClose aria-label={t('common.close')} />
        </DialogHeader>

        <div className={s.Modules}>
          {scope === 'create' && (
            <>
              <section className={s.Module}>
                <h4 className={s.ModuleTitle}>{t('words.generateMode')}</h4>
                <div
                  className={s.ModeGroup}
                  role="radiogroup"
                  aria-label={t('words.generateMode')}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={draft.overwrite}
                    className={cx(s.ModeButton, draft.overwrite && s.ModeButtonActive)}
                    onClick={() => update({ overwrite: true })}
                  >
                    {t('words.generateModeOverwrite')}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!draft.overwrite}
                    className={cx(s.ModeButton, !draft.overwrite && s.ModeButtonActive)}
                    onClick={() => update({ overwrite: false })}
                  >
                    {t('words.generateModeAppend')}
                  </button>
                </div>
              </section>

              <section className={s.Module}>
                <h4 className={s.ModuleTitle}>{t('words.sectionBasic')}</h4>
                <div className={s.Toggles}>
                  {kind === 'word' && (
                    <Checkbox
                      className={s.Toggle}
                      checked={draft.phonetic}
                      onCheckedChange={(checked) => update({ phonetic: checked })}
                    >
                      {t('words.optPhonetic')}
                    </Checkbox>
                  )}
                  <Checkbox
                    className={s.Toggle}
                    checked={draft.meaning}
                    onCheckedChange={(checked) => update({ meaning: checked })}
                  >
                    {t('words.optMeaning')}
                  </Checkbox>
                  {kind === 'word' && (
                    <Checkbox
                      className={s.Toggle}
                      checked={draft.inflections}
                      onCheckedChange={(checked) => update({ inflections: checked })}
                    >
                      {t('words.optInflections')}
                    </Checkbox>
                  )}
                </div>
              </section>

              {kind === 'word' && (
                <section className={s.Module}>
                  <h4 className={s.ModuleTitle}>{t('words.optCollocations')}</h4>
                  <div className={s.Toggles}>
                    <Checkbox
                      className={s.Toggle}
                      checked={draft.collocations}
                      onCheckedChange={(checked) => update({ collocations: checked })}
                    >
                      {t('words.optCollocations')}
                    </Checkbox>
                    {draft.collocations && (
                      <Checkbox
                        className={s.Toggle}
                        checked={draft.collocationExamples}
                        onCheckedChange={(checked) => update({ collocationExamples: checked })}
                      >
                        {t('words.optCollocationExamples')}
                      </Checkbox>
                    )}
                  </div>
                  {draft.collocations && (
                    <div className={s.OptionNumber}>
                      <span>{t('words.collocationLimit')}</span>
                      <NumberInput
                        value={draft.collocationLimit}
                        min={1}
                        max={10}
                        ariaLabel={t('words.collocationLimit')}
                        onChange={(value) => update({ collocationLimit: value })}
                      />
                    </div>
                  )}
                  {draft.collocations && draft.collocationExamples && (
                    <div className={s.OptionNumber}>
                      <span>{t('words.examplesPerCollocation')}</span>
                      <NumberInput
                        value={draft.examplesPerCollocation}
                        min={1}
                        max={3}
                        ariaLabel={t('words.examplesPerCollocation')}
                        onChange={(value) => update({ examplesPerCollocation: value })}
                      />
                    </div>
                  )}
                </section>
              )}

              {kind === 'phrase' && (
                <section className={s.Module}>
                  <h4 className={s.ModuleTitle}>{t('words.optExamples')}</h4>
                  <div className={s.Toggles}>
                    <Checkbox
                      className={s.Toggle}
                      checked={draft.examples}
                      onCheckedChange={(checked) => update({ examples: checked })}
                    >
                      {t('words.optExamples')}
                    </Checkbox>
                  </div>
                  {draft.examples && (
                    <div className={s.OptionNumber}>
                      <span>{t('words.exampleLimit')}</span>
                      <NumberInput
                        value={draft.exampleLimit}
                        min={1}
                        max={6}
                        ariaLabel={t('words.exampleLimit')}
                        onChange={(value) => update({ exampleLimit: value })}
                      />
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {scope === 'basic' && kind === 'word' && (
            <section className={s.Module}>
              <h4 className={s.ModuleTitle}>{t('words.sectionBasic')}</h4>
              <div className={s.Toggles}>
                <Checkbox
                  className={s.Toggle}
                  checked={draft.phonetic}
                  onCheckedChange={(checked) => update({ phonetic: checked })}
                >
                  {t('words.optPhonetic')}
                </Checkbox>
                <Checkbox
                  className={s.Toggle}
                  checked={draft.meaning}
                  onCheckedChange={(checked) => update({ meaning: checked })}
                >
                  {t('words.optMeaning')}
                </Checkbox>
              </div>
            </section>
          )}

          {scope === 'basic' && kind === 'phrase' && (
            <section className={s.Module}>
              <h4 className={s.ModuleTitle}>{t('words.optMeaning')}</h4>
              <div className={s.Toggles}>
                <Checkbox
                  className={s.Toggle}
                  checked={draft.meaning}
                  onCheckedChange={(checked) => update({ meaning: checked })}
                >
                  {t('words.optMeaning')}
                </Checkbox>
              </div>
            </section>
          )}

          {(scope === 'senses' || scope === 'collocations') && (
            <section className={s.Module}>
              <h4 className={s.ModuleTitle}>
                {scope === 'senses' ? t('words.senses') : t('words.collocations')}
              </h4>
              <div className={s.Toggles}>
                <Checkbox
                  className={s.Toggle}
                  checked={draft.collocations}
                  onCheckedChange={(checked) => update({ collocations: checked })}
                >
                  {t('words.optCollocations')}
                </Checkbox>
                {draft.collocations && (
                  <Checkbox
                    className={s.Toggle}
                    checked={draft.collocationExamples}
                    onCheckedChange={(checked) => update({ collocationExamples: checked })}
                  >
                    {t('words.optCollocationExamples')}
                  </Checkbox>
                )}
              </div>
              {draft.collocations && (
                <div className={s.OptionNumber}>
                  <span>{t('words.collocationLimit')}</span>
                  <NumberInput
                    value={draft.collocationLimit}
                    min={1}
                    max={10}
                    ariaLabel={t('words.collocationLimit')}
                    onChange={(value) => update({ collocationLimit: value })}
                  />
                </div>
              )}
              {draft.collocations && draft.collocationExamples && (
                <div className={s.OptionNumber}>
                  <span>{t('words.examplesPerCollocation')}</span>
                  <NumberInput
                    value={draft.examplesPerCollocation}
                    min={1}
                    max={3}
                    ariaLabel={t('words.examplesPerCollocation')}
                    onChange={(value) => update({ examplesPerCollocation: value })}
                  />
                </div>
              )}
              {draft.collocations && draft.collocationExamples && (
                <Checkbox
                  className={s.Toggle}
                  checked={draft.overwriteExamples}
                  onCheckedChange={(checked) => update({ overwriteExamples: checked })}
                >
                  {t('words.overwriteExamples')}
                </Checkbox>
              )}
            </section>
          )}

          {scope === 'examples' && (
            <section className={s.Module}>
              <h4 className={s.ModuleTitle}>{t('words.optExamples')}</h4>
              <div className={s.Toggles}>
                <Checkbox
                  className={s.Toggle}
                  checked={draft.examples}
                  onCheckedChange={(checked) => update({ examples: checked })}
                >
                  {t('words.optExamples')}
                </Checkbox>
              </div>
              {draft.examples && (
                <div className={s.OptionNumber}>
                  <span>{t('words.exampleLimit')}</span>
                  <NumberInput
                    value={draft.exampleLimit}
                    min={1}
                    max={6}
                    ariaLabel={t('words.exampleLimit')}
                    onChange={(value) => update({ exampleLimit: value })}
                  />
                </div>
              )}
              {draft.examples && (
                <Checkbox
                  className={s.Toggle}
                  checked={draft.overwriteExamples}
                  onCheckedChange={(checked) => update({ overwriteExamples: checked })}
                >
                  {t('words.overwriteExamples')}
                </Checkbox>
              )}
            </section>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!canConfirm}
            onClick={() => {
              onConfirm(draft)
              onOpenChange(false)
            }}
          >
            {t('words.generateAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
