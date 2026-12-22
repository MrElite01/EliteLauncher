import { AlertTriangle, CheckCircle2, Info } from 'lucide-react'
import { cn } from '../../lib/utils'
import { useNotificationsStore, type NotificationTone } from '../../store/notifications'

const TONE_ICONS = {
  success: CheckCircle2,
  error: AlertTriangle,
  info: Info,
} satisfies Record<NotificationTone, typeof Info>

const TONE_CLASSES: Record<NotificationTone, string> = {
  success: 'text-success',
  error: 'text-danger',
  info: 'text-accent-soft',
}

export function StatusBar() {
  const notification = useNotificationsStore((state) => state.current)

  const noticeText = notification
    ? [notification.title, notification.description].filter(Boolean).join(' — ')
    : ''
  const ToneIcon = notification ? TONE_ICONS[notification.tone] : null

  return (
    <footer className="flex h-7 shrink-0 items-center justify-center border-t border-border bg-surface px-3 text-[11px] text-muted">
      <div className="min-w-0 max-w-[80vw]" aria-live="polite">
        {notification && ToneIcon && (
          <span
            title={noticeText}
            className={cn(
              'inline-flex max-w-full items-center gap-1.5',
              TONE_CLASSES[notification.tone],
            )}
          >
            <ToneIcon size={11} className="shrink-0" />
            <span className="truncate">{noticeText}</span>
          </span>
        )}
      </div>
    </footer>
  )
}
