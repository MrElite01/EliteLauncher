import { useEffect, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import { X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { cn } from '../../lib/utils'

export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  width = 'max-w-md',
  busy = false,
  dialogClassName,
  bodyClassName,
}: {
  open: boolean
  title: string
  description?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: string
  /** Блокирует Esc, клик по фону и крестик, пока идёт операция. */
  busy?: boolean
  /** Доп. классы для самого окна (например, фиксированная высота). */
  dialogClassName?: string
  /** Доп. классы для области содержимого (переопределяют отступы/скролл). */
  bodyClassName?: string
}) {
  const { t } = useI18n()

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, busy])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[250] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        initial={{ opacity: 0, scale: 0.98, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.14, ease: 'easeOut' }}
        className={cn(
          'flex max-h-[calc(100vh-2rem)] w-full flex-col overflow-hidden rounded-md border border-border bg-elevated shadow-2xl',
          width,
          dialogClassName,
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">{title}</h2>
            {description && (
              <p className="mt-1 text-[11px] leading-relaxed text-muted">{description}</p>
            )}
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
            disabled={busy}
            className="focus-ring grid h-7 w-7 shrink-0 place-items-center rounded text-muted hover:bg-fg/[0.07] hover:text-fg disabled:pointer-events-none disabled:opacity-40"
          >
            <X size={14} />
          </button>
        </div>
        <div className={bodyClassName ?? 'min-h-0 flex-1 overflow-y-auto px-4 py-4'}>
          {children}
        </div>
        {footer && (
          <div className="flex shrink-0 justify-end gap-2 border-t border-border px-4 py-3">
            {footer}
          </div>
        )}
      </motion.div>
    </div>
  )
}
