import type React from 'react'
import { Children, isValidElement, useState } from 'react'
import { Command } from 'cmdk'
import { Check, ChevronDown, ChevronLeft, Search, X } from 'lucide-react'
import { Dialog as RadixDialog } from 'radix-ui'
import { Dialog, DialogContent, DialogTitle } from '../Dialog'
import { useUiTranslate } from '../lib/i18n'
import { useDialogZIndex } from '../lib/z-index'
import { useMediaQuery } from '../lib/useMediaQuery'
import { cx } from '../lib/cx'
import s from './index.module.less'

export interface CommandSelectOption {
  value: string
  label: React.ReactNode
  keywords?: string[]
}

const nodeText = (node: React.ReactNode): string => {
  return Children.toArray(node)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') {
        return String(child)
      }
      if (isValidElement(child)) {
        return nodeText((child.props as { children?: React.ReactNode }).children)
      }
      return ''
    })
    .join('')
}

const optionKeywords = (option: CommandSelectOption): string[] => {
  if (option.keywords && option.keywords.length > 0) {
    return option.keywords
  }
  const text = nodeText(option.label).trim()
  return text ? [text] : []
}

interface CommandSelectBaseProps {
  options: CommandSelectOption[]
  placeholder?: string
  className?: string
  id?: string
  ariaLabel?: string
  disabled?: boolean
}

interface CommandSelectSingleProps extends CommandSelectBaseProps {
  multiple?: false
  value: string
  onValueChange: (value: string) => void
}

interface CommandSelectMultipleProps extends CommandSelectBaseProps {
  multiple: true
  value: string[]
  onValueChange: (value: string[]) => void
}

export type CommandSelectProps = CommandSelectSingleProps | CommandSelectMultipleProps

export const CommandSelect: React.FC<CommandSelectProps> = (props) => {
  const { options, placeholder, className, id, ariaLabel, disabled = false } = props
  const t = useUiTranslate()
  const [open, setOpen] = useState(false)
  const isMobile = useMediaQuery('(max-width: 640px)')
  const zIndex = useDialogZIndex(open)
  const selectedValues = props.multiple ? props.value : props.value ? [props.value] : []
  const selectedOptions = options.filter((option) => selectedValues.includes(option.value))

  const handleSelect = (optionValue: string) => {
    if (props.multiple) {
      const next = selectedValues.includes(optionValue)
        ? selectedValues.filter((value) => value !== optionValue)
        : [...selectedValues, optionValue]
      props.onValueChange(next)
      return
    }
    props.onValueChange(optionValue)
    setOpen(false)
  }

  const removeValue = (optionValue: string) => {
    if (props.multiple) {
      props.onValueChange(props.value.filter((value) => value !== optionValue))
    }
  }

  const openSelect = () => {
    if (!disabled) {
      setOpen(true)
    }
  }

  const singleContent = (
    <span className={cx(s.Value, selectedOptions.length === 0 && s.Placeholder)}>
      {selectedOptions.length === 0
        ? (placeholder ?? '')
        : selectedOptions.map((option, index) => (
            <span key={option.value}>
              {index > 0 && <span className={s.Separator}>、</span>}
              {option.label}
            </span>
          ))}
    </span>
  )

  const multipleContent =
    selectedOptions.length === 0 ? (
      <span className={cx(s.Value, s.Placeholder)}>{placeholder ?? ''}</span>
    ) : (
      <span className={s.Tags}>
        {selectedOptions.map((option) => (
          <span key={option.value} className={s.Tag}>
            <span className={s.TagLabel}>{option.label}</span>
            <button
              type="button"
              className={s.TagRemove}
              aria-label={t('common.remove')}
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation()
                removeValue(option.value)
              }}
              onKeyDown={(event) => {
                event.stopPropagation()
              }}
            >
              <X className={s.TagRemoveIcon} />
            </button>
          </span>
        ))}
      </span>
    )

  const trigger =
    props.multiple ? (
      <div
        id={id}
        className={cx(
          s.Trigger,
          s.MultipleTrigger,
          disabled && s.Disabled,
          className
        )}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-disabled={disabled}
        aria-label={ariaLabel}
        onClick={openSelect}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openSelect()
          }
        }}
      >
        {multipleContent}
        <ChevronDown className={s.Icon} />
      </div>
    ) : (
      <button
        type="button"
        id={id}
        className={cx(s.Trigger, className)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={openSelect}
      >
        {singleContent}
        <ChevronDown className={s.Icon} />
      </button>
    )

  const command = (
    <Command className={s.Command} label={ariaLabel ?? placeholder ?? t('common.select')}>
      {isMobile ? (
        <div className={s.MobileHeader}>
          <button
            type="button"
            className={s.MobileBack}
            onClick={() => setOpen(false)}
            aria-label={t('common.back')}
          >
            <ChevronLeft />
          </button>
          <div className={s.MobileSearchBox}>
            <Search className={s.MobileSearchIcon} />
            <Command.Input
              className={s.MobileInput}
              placeholder={t('common.search')}
              autoCapitalize="none"
              autoFocus
            />
          </div>
        </div>
      ) : (
        <div className={s.SearchRow}>
          <Search className={s.SearchIcon} />
          <Command.Input
            className={s.Input}
            placeholder={t('common.search')}
            autoCapitalize="none"
            autoFocus
          />
        </div>
      )}
      <Command.List className={cx(s.List, isMobile && s.MobileList)}>
        <Command.Empty className={s.Empty}>{t('common.noResults')}</Command.Empty>
        {options.map((option) => (
          <Command.Item
            key={option.value}
            value={option.value}
            keywords={optionKeywords(option)}
            className={s.Item}
            onSelect={() => handleSelect(option.value)}
          >
            <span className={s.ItemMain}>{option.label}</span>
            {selectedValues.includes(option.value) && <Check className={s.Check} />}
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  )

  if (isMobile) {
    return (
      <>
        {trigger}
        <RadixDialog.Root open={open} onOpenChange={setOpen}>
          <RadixDialog.Portal>
            <RadixDialog.Overlay className={s.MobileOverlay} style={{ zIndex }} />
            <RadixDialog.Content
              className={s.MobilePage}
              style={{ zIndex: zIndex + 1 }}
              aria-describedby={undefined}
            >
              <RadixDialog.Title className="sr-only">
                {ariaLabel ?? placeholder ?? t('common.select')}
              </RadixDialog.Title>
              {command}
            </RadixDialog.Content>
          </RadixDialog.Portal>
        </RadixDialog.Root>
      </>
    )
  }

  return (
    <>
      {trigger}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="lg" className={s.Dialog} aria-describedby={undefined}>
          <DialogTitle className="sr-only">
            {ariaLabel ?? placeholder ?? t('common.select')}
          </DialogTitle>
          {command}
        </DialogContent>
      </Dialog>
    </>
  )
}
