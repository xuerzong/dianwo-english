import React from 'react'
import { Minus, Plus } from 'lucide-react'
import { useUiTranslate } from '../lib/i18n'
import { cx } from '../lib/cx'
import s from './index.module.less'

interface NumberInputProps {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  ariaLabel?: string
  className?: string
}

export const NumberInput: React.FC<NumberInputProps> = ({
  value,
  onChange,
  min = 0,
  max = 99,
  step = 1,
  disabled = false,
  ariaLabel,
  className,
}) => {
  const t = useUiTranslate()

  const clamp = (next: number) => Math.min(max, Math.max(min, next))

  return (
    <div className={cx(s.Root, className)}>
      <button
        type="button"
        className={s.Button}
        disabled={disabled || value <= min}
        aria-label={t('common.decrease')}
        onClick={() => onChange(clamp(value - step))}
      >
        <Minus />
      </button>
      <input
        type="number"
        className={s.Input}
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        autoCapitalize="none"
        aria-label={ariaLabel}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next)) {
            onChange(clamp(next))
          }
        }}
      />
      <button
        type="button"
        className={s.Button}
        disabled={disabled || value >= max}
        aria-label={t('common.increase')}
        onClick={() => onChange(clamp(value + step))}
      >
        <Plus />
      </button>
    </div>
  )
}
