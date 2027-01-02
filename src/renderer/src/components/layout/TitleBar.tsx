import type { MouseEvent } from 'react'
import { APP_NAME } from '@shared/constants'
import { ipc } from '../../lib/ipc'
import { Logo } from '../ui/Logo'
import { WindowControls } from './WindowControls'

/**
 * Верхняя системная полоса окна в стиле PineconeMC: значок и название
 * слева, кнопки окна справа. Полоса перетаскивает окно и разворачивает
 * его двойным кликом по свободному месту.
 */
export function TitleBar() {
  const handleDoubleClick = (event: MouseEvent<HTMLElement>): void => {
    if ((event.target as HTMLElement).closest('.no-drag')) return
    void ipc.window.toggleMaximize().catch(() => undefined)
  }

  return (
    <div
      onDoubleClick={handleDoubleClick}
      className="drag-region flex h-[34px] shrink-0 select-none items-center gap-2 border-b border-border bg-bg pl-2.5"
    >
      <Logo size={18} />
      <span className="min-w-0 truncate text-xs font-medium text-fg/90">{APP_NAME}</span>
      <div className="ml-auto flex h-full shrink-0 items-stretch">
        <WindowControls />
      </div>
    </div>
  )
}
