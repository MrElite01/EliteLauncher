import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { hotkeyTokenFromEvent, normalizeHotkey } from '@shared/hotkeys'
import { useI18n } from '../../i18n'
import { setHotkeyCapturing } from '../../lib/hotkeyCapture'
import { cn } from '../../lib/utils'
import { IconButton } from '../ui/Button'

/**
 * Поле записи горячей клавиши. Зажмите клавиши по очереди: каждая
 * добавляется к комбинации (`A+B…`, `A+B+C…`), а применяется комбинация
 * только после отпускания всех клавиш. Esc — отмена, Backspace/Delete
 * без других клавиш — очистить.
 */
export function HotkeyInput({
  value,
  onChange,
  disabled = false,
  invalid = false,
  ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  invalid?: boolean
  ariaLabel?: string
}) {
  const { t } = useI18n()
  const [recording, setRecording] = useState(false)
  const [pending, setPending] = useState('')
  const buttonRef = useRef<HTMLButtonElement>(null)
  const heldCodesRef = useRef<Set<string>>(new Set())
  const tokensRef = useRef<string[]>([])
  const onChangeRef = useRef(onChange)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    return () => setHotkeyCapturing(false)
  }, [])

  const stop = useCallback((commit?: string): void => {
    heldCodesRef.current.clear()
    tokensRef.current = []
    setPending('')
    setRecording(false)
    setHotkeyCapturing(false)
    if (commit !== undefined) onChangeRef.current(commit)
  }, [])

  const start = (): void => {
    if (disabled) return
    heldCodesRef.current.clear()
    tokensRef.current = []
    setPending('')
    setRecording(true)
    setHotkeyCapturing(true)
    window.requestAnimationFrame(() => buttonRef.current?.focus())
  }

  useEffect(() => {
    if (!recording) return

    const updatePending = (): void => {
      const tokens = tokensRef.current
      if (tokens.length === 0) {
        setPending('')
        return
      }
      // Только модификаторы нормализация не принимает, но показываем их.
      const combo = normalizeHotkey(tokens.join('+')) || tokens.join('+')
      setPending(`${combo}…`)
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()

      if (event.code === 'Escape' || event.key === 'Escape') {
        stop()
        return
      }
      if (event.repeat) return

      heldCodesRef.current.add(event.code || event.key)
      const token = hotkeyTokenFromEvent(event)
      if (token && !tokensRef.current.some((item) => item.toLowerCase() === token.toLowerCase())) {
        tokensRef.current.push(token)
      }
      updatePending()
    }

    const onKeyUp = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      heldCodesRef.current.delete(event.code || event.key)
      updatePending()

      // Применяем только когда отпущены все зажатые клавиши.
      if (heldCodesRef.current.size > 0) return
      const tokens = tokensRef.current
      tokensRef.current = []

      if (tokens.length === 1 && (tokens[0] === 'Backspace' || tokens[0] === 'Delete')) {
        stop('')
        return
      }

      const combo = normalizeHotkey(tokens.join('+'))
      if (!combo) {
        // Отпущены только модификаторы — продолжаем ждать.
        setPending('')
        return
      }
      stop(combo)
    }

    const onBlur = (): void => stop()
    const onPointerDown = (event: PointerEvent): void => {
      if (buttonRef.current && !buttonRef.current.contains(event.target as Node)) stop()
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [recording, stop])

  return (
    <div className="flex items-center gap-1">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        data-hotkey-recording={recording ? 'true' : undefined}
        onClick={() => (recording ? stop() : start())}
        className={cn(
          'focus-ring min-w-[112px] rounded border px-2 py-1 text-left font-mono text-[11px] transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-50',
          recording
            ? 'border-accent bg-accent/10 text-accent-soft'
            : invalid
              ? 'border-danger/60 bg-bg/50 text-danger'
              : 'border-border bg-bg/50 text-fg hover:bg-fg/[0.04]',
        )}
      >
        {recording ? pending || t('settings.hotkeyRecording') : value || t('settings.hotkeyUnset')}
      </button>
      {value && !disabled && (
        <IconButton label={t('settings.hotkeyClear')} onClick={() => onChange('')}>
          <X size={12} />
        </IconButton>
      )}
    </div>
  )
}
