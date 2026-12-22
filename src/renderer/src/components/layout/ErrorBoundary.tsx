import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useSettingsStore } from '../../store/settings'
import { Logo } from '../ui/Logo'

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[elite] renderer crash', error, info.componentStack)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children

    const language = useSettingsStore.getState().settings.language
    const isRu = language === 'ru'

    return (
      <div className="flex h-screen flex-col items-center justify-center bg-bg p-8 text-fg">
        <Logo size={52} />
        <h1 className="mt-5 text-lg font-semibold">
          {isRu ? 'Что-то пошло не так' : 'Something went wrong'}
        </h1>
        <p className="mt-2 max-w-md text-center text-xs leading-relaxed text-muted">
          {isRu
            ? 'Renderer столкнулся с ошибкой. Перезапустите интерфейс — настройки и версии не пострадают.'
            : 'The renderer hit an error. Reload the interface — settings and instances are safe.'}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="focus-ring mt-5 h-8 rounded border border-accent-border bg-accent px-4 text-xs font-medium text-accent-fg hover:bg-accent/90"
        >
          {isRu ? 'Перезагрузить' : 'Reload'}
        </button>
        <details className="mt-5 w-full max-w-xl rounded border border-border bg-card p-3 text-xs text-muted">
          <summary className="cursor-pointer select-none text-subtle">
            {isRu ? 'Технические детали' : 'Technical details'}
          </summary>
          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">
            {error.stack ?? error.message}
          </pre>
        </details>
      </div>
    )
  }
}
