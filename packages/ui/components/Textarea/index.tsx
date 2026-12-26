import type React from 'react'
import { cx } from '../lib/cx'
import s from './index.module.less'

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>

export const Textarea: React.FC<TextareaProps> = ({ className, ...props }) => (
  <textarea className={cx(s.Textarea, className)} autoCapitalize="none" {...props} />
)
