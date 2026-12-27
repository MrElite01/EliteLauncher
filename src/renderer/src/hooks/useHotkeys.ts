import { useEffect, useRef, useState } from 'react'
import {
  HOTKEY_ACTIONS,
  hotkeyMatchesPressed,
  hotkeyTokenFromEvent,
  type HotkeyAction,
} from '@shared/hotkeys'
import type { Instance, InstanceServerHotkey } from '@shared/types/instance'
import { translate, type TranslationKey } from '../i18n'
import { describeError } from '../lib/errors'
import { isHotkeyCapturing } from '../lib/hotkeyCapture'
import { ipc } from '../lib/ipc'
import { useInstancesStore } from '../store/instances'
import { useLaunchStore } from '../store/launch'
import { useSettingsStore } from '../store/settings'
import { notify } from '../store/notifications'
import { useUiStore } from '../store/ui'

function currentLanguage(): ReturnType<typeof useSettingsStore.getState>['settings']['language'] {
  return useSettingsStore.getState().settings.language
}

function tr(key: TranslationKey): string {
  return translate(currentLanguage(), key)
}

function notifyNoSelection(): void {
  notify.info(tr('instances.noSelection'), tr('instances.noSelectionDesc'))
}

function selectedInstance(): Instance | null {
  const { selectedId, instances } = useInstancesStore.getState()
  if (!selectedId) {
    notifyNoSelection()
    return null
  }
  const instance = instances.find((item) => item.id === selectedId)
  if (!instance) {
    notifyNoSelection()
    return null
  }
  return instance
}

function withSelected(run: (instance: Instance) => void): void {
  const instance = selectedInstance()
  if (instance) run(instance)
}

/** То же действие, что первая строка контекстного меню карточки. */
function primaryAction(instance: Instance): void {
  const launch = useLaunchStore.getState()
  if (launch.installingIds.includes(instance.id)) {
    launch.cancelInstall(instance.id)
    return
  }
  const active = launch.runningId === instance.id || instance.running
  if (active) {
    launch.stop(instance.id)
    return
  }
  const needsInstall = instance.imported !== true && !instance.installed
  if (needsInstall) launch.install(instance.id)
  else launch.play(instance.id)
}

function openFolder(instance: Instance): void {
  void ipc.instances.openFolder(instance.id).catch((error: unknown) => {
    const language = currentLanguage()
    notify.error(
      translate(language, 'panel.openFolderError'),
      describeError(error, (key) => translate(language, key)),
    )
  })
}

function exportArchive(instance: Instance): void {
  const language = currentLanguage()
  const errorText = (error: unknown): string =>
    describeError(error, (key) => translate(language, key))
  void ipc.instances
    .exportArchive(instance.id)
    .then((destination) => {
      if (destination) {
        notify.success(
          translate(language, 'panel.exportDoneTitle'),
          translate(language, 'panel.exportDoneDesc'),
        )
      }
    })
    .catch((error: unknown) => {
      notify.error(translate(language, 'panel.exportError'), errorText(error))
    })
}

const ACTION_HANDLERS: Record<HotkeyAction, () => void> = {
  refresh: () => {
    void useInstancesStore.getState().refresh()
  },
  createInstance: () => useUiStore.getState().openCreate(),
  openSettings: () => useUiStore.getState().setView('settings'),
  playSelected: () => withSelected(primaryAction),
  editInstance: () =>
    withSelected((instance) => useUiStore.getState().openInstanceSettings(instance.id)),
  renameInstance: () =>
    withSelected((instance) => {
      useUiStore.getState().setView('instances')
      useUiStore.getState().requestRename(instance.id)
    }),
  changeIcon: () => withSelected((instance) => useUiStore.getState().openIcon(instance.id)),
  showDetails: () => withSelected((instance) => useUiStore.getState().openDetails(instance.id)),
  createShortcut: () => withSelected((instance) => useUiStore.getState().openShortcut(instance.id)),
  openLibrary: () =>
    withSelected((instance) => {
      useUiStore.getState().setView('instances')
      useUiStore.getState().requestLibrary(instance.id)
    }),
  openFolder: () => withSelected(openFolder),
  exportInstance: () => withSelected(exportArchive),
  copyInstance: () => withSelected((instance) => useUiStore.getState().openCopy(instance.id)),
  deleteInstance: () => withSelected((instance) => useUiStore.getState().openDelete(instance.id)),
}

/** Эти действия работают даже во время ввода текста; остальные — только вне полей. */
const TYPING_ALLOWED_ACTIONS = new Set<HotkeyAction>(['refresh', 'createInstance', 'openSettings'])

function isModalOpen(): boolean {
  const ui = useUiStore.getState()
  return Boolean(
    ui.createOpen ||
    ui.groupsOpen ||
    ui.settingsInstanceId ||
    ui.renameInstanceId ||
    ui.libraryInstanceId ||
    ui.deleteInstanceId ||
    ui.detailsInstanceId ||
    ui.shortcutInstanceId ||
    ui.iconInstanceId ||
    ui.copyInstanceId,
  )
}

export function useHotkeys(): void {
  const [serverHotkeys, setServerHotkeys] = useState<InstanceServerHotkey[]>([])
  /** Код физической клавиши → каноническое имя, пока клавиша зажата. */
  const heldKeysRef = useRef<Map<string, string>>(new Map())

  useEffect(() => {
    let active = true
    const apply = (list: InstanceServerHotkey[]): void => {
      if (active) setServerHotkeys(list)
    }
    ipc.instances
      .serverHotkeys()
      .then(apply)
      .catch(() => undefined)
    const unsubscribe = ipc.instances.onServerHotkeysChanged(apply)
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isHotkeyCapturing()) return
      // Пока открыта модалка (создание, настройки, удаление и т.п.),
      // глобальные горячие клавиши не должны срабатывать за ней.
      if (isModalOpen()) return

      const target = event.target as HTMLElement | null
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)

      const code = event.code || event.key
      if (!event.repeat && code) {
        const token = hotkeyTokenFromEvent(event)
        if (token) heldKeysRef.current.set(code, token)
      }
      if (event.repeat) return

      const pressed = new Set(heldKeysRef.current.values())
      if (pressed.size === 0) return

      const bindings = useSettingsStore.getState().settings.hotkeys
      for (const action of HOTKEY_ACTIONS) {
        const hotkey = bindings[action]
        if (!hotkey || !hotkeyMatchesPressed(hotkey, pressed)) continue
        if (isTyping && !TYPING_ALLOWED_ACTIONS.has(action)) continue
        event.preventDefault()
        ACTION_HANDLERS[action]()
        return
      }

      // Горячие клавиши серверов не должны срабатывать при вводе текста,
      // а также работать только для выбранной версии.
      if (isTyping) return
      const selectedId = useInstancesStore.getState().selectedId
      if (!selectedId) return
      const serverMatch = serverHotkeys.find(
        (item) => item.instanceId === selectedId && hotkeyMatchesPressed(item.hotkey, pressed),
      )
      if (!serverMatch) return

      event.preventDefault()
      useUiStore.getState().setView('instances')
      useInstancesStore.getState().select(serverMatch.instanceId)
      useLaunchStore.getState().play(serverMatch.instanceId, { server: serverMatch.ip })
    }

    const onKeyUp = (event: KeyboardEvent): void => {
      heldKeysRef.current.delete(event.code || event.key)
    }
    const clearHeld = (): void => {
      heldKeysRef.current.clear()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', clearHeld)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', clearHeld)
    }
  }, [serverHotkeys])
}
