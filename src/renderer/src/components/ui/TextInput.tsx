import { forwardRef, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react'
import { cn } from '../../lib/utils'

export const inputClass =
  'h-8 w-full rounded border border-border bg-bg px-2.5 text-xs text-fg outline-none transition-colors placeholder:text-subtle focus:border-control'

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn(inputClass, className)} {...props} />
  ),
)

TextInput.displayName = 'TextInput'

export function SelectInput({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(inputClass, 'cursor-pointer pr-2', className)} {...props}>
      {children}
    </select>
  )
}
