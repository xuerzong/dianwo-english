import { forwardRef } from 'react'
import type React from 'react'
import { cx } from '../lib/cx'
import s from './index.module.less'

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>

export const Input = forwardRef<HTMLInputElement, InputProps>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cx(s.Input, className)}
    autoCapitalize="none"
    {...props}
  />
))

Input.displayName = 'Input'
