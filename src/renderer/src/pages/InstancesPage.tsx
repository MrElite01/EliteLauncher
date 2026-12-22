import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { ChevronDown, ChevronRight, Package, Plus, SearchX } from 'lucide-react'
import { INSTANCE_NAME_MAX_LENGTH } from '@shared/constants'
import type { ImportFileEntry, Instance } from '@shared/types/instance'
import type { ModrinthSearchHit } from '@shared/types/modrinth'
import type { CardSize } from '@shared/types/settings'
import { useI18n } from '../i18n'
import { CARD_SIZE_STYLES } from '../lib/cardSize'
import { describeError, isBuildCancelledError } from '../lib/errors'
import { hasDropProblem } from '../lib/dropProblems'
import { buildGroupEntries, normalizeGroupEntries } from '../lib/groupOrder'
import { sortInstances } from '../lib/instanceGroups'
import { ipc } from '../lib/ipc'
import { cn } from '../lib/utils'
import { buildJobMeta, createBuildTaskId, useBuildProgressStore } from '../store/buildProgress'
import { useInstancesStore } from '../store/instances'
import { useLaunchStore } from '../store/launch'
import { useModLibraryStore } from '../store/modLibrary'
import { useSettingsStore } from '../store/settings'
import { notify } from '../store/notifications'
import { useUiStore } from '../store/ui'
import { Button } from '../components/ui/Button'
import { GridContextMenu, type GridMenuState } from '../components/instances/GridContextMenu'
import { FileDropModal, type DropPrompt } from '../components/instances/FileDropModal'
import { GroupActionModal, type GroupActionState } from '../components/instances/GroupActionModal'
import { GroupContextMenu, type GroupMenuState } from '../components/instances/GroupContextMenu'
import { InstanceCard } from '../components/instances/InstanceCard'
import {
  InstanceContextMenu,
  type ContextMenuState,
} from '../components/instances/InstanceContextMenu'
import { InstancePanel } from '../components/instances/InstancePanel'
import { ModInstallModal } from '../components/instances/ModInstallModal'
import { ResourceLibraryModal } from '../components/instances/ResourceLibraryModal'
import { ModTargetsModal } from '../components/instances/ModTargetsModal'
import { ResourceTargetsModal } from '../components/instances/ResourceTargetsModal'
import {
  PinnedModContextMenu,
  type PinnedModMenuState,
} from '../components/instances/PinnedModContextMenu'
import { PinnedModRenameModal } from '../components/instances/PinnedModRenameModal'
import { ShaderSupportModal } from '../components/instances/ShaderSupportModal'

interface GroupSectionData {
  key: string
  name: string
  ungrouped: boolean
  instances: Instance[]
}

interface CardDropState {
  sectionKey: string
  targetId: string | null
}

const COLLAPSED_GROUPS_KEY = 'elitelauncher.instances.collapsedGroups'

function readCollapsedGroups(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

function isFileDrag(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

function persistCollapsedGroups(groups: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...groups]))
  } catch {
    // localStorage может быть недоступен — просто не сохраняем состояние.
  }
}

export function InstancesPage() {
  const { t } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const selectedId = useInstancesStore((state) => state.selectedId)
  const select = useInstancesStore((state) => state.select)
  const updateInstance = useInstancesStore((state) => state.updateInstance)
  const reorderInstances = useInstancesStore((state) => state.reorderInstances)
  const moveToGroup = useInstancesStore((state) => state.moveToGroup)
  const openCreate = useUiStore((state) => state.openCreate)
  const openGroups = useUiStore((state) => state.openGroups)
  const renameRequest = useUiStore((state) => state.renameInstanceId)
  const clearRenameRequest = useUiStore((state) => state.clearRenameRequest)
  const libraryRequest = useUiStore((state) => state.libraryInstanceId)
  const clearLibraryRequest = useUiStore((state) => state.clearLibraryRequest)
  const runningId = useLaunchStore((state) => state.runningId)
  const installingIds = useLaunchStore((state) => state.installingIds)
  const progressMap = useLaunchStore((state) => state.progress)
  const play = useLaunchStore((state) => state.play)
  const settings = useSettingsStore((state) => state.settings)
  const cardStyle = CARD_SIZE_STYLES[settings.cardSize]
  const updateSettings = useSettingsStore((state) => state.update)
  const loaded = useInstancesStore((state) => state.loaded)
  const scanning = useInstancesStore((state) => state.scanning)
  const refresh = useInstancesStore((state) => state.refresh)
  const [context, setContext] = useState<ContextMenuState | null>(null)
  const [gridMenu, setGridMenu] = useState<GridMenuState | null>(null)
  const [groupMenu, setGroupMenu] = useState<GroupMenuState | null>(null)
  const [groupAction, setGroupAction] = useState<GroupActionState | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [cardDrop, setCardDrop] = useState<CardDropState | null>(null)
  const [draggingGroupKey, setDraggingGroupKey] = useState<string | null>(null)
  const [groupDropKey, setGroupDropKey] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(readCollapsedGroups)
  const draggingIdRef = useRef<string | null>(null)
  const draggingGroupRef = useRef<string | null>(null)
  const [fileTargetId, setFileTargetId] = useState<string | null>(null)
  const [fileDropActive, setFileDropActive] = useState(false)
  const [resourceDrop, setResourceDrop] = useState<File[] | null>(null)
  const [dropPrompt, setDropPrompt] = useState<DropPrompt | null>(null)
  const dropPromptRef = useRef<DropPrompt | null>(null)
  const dropPromptQueueRef = useRef<DropPrompt[]>([])
  const [shaderSupportError, setShaderSupportError] = useState<{
    instance: Instance
    reason?: string
  } | null>(null)
  const [modSession, setModSession] = useState<{ instanceId: string } | null>(null)
  const [modTargets, setModTargets] = useState<{
    project: ModrinthSearchHit
    initialInstanceIds: string[]
  } | null>(null)
  const [modConfirm, setModConfirm] = useState<{
    project: ModrinthSearchHit
    instanceIds: string[]
  } | null>(null)
  const [pinnedMenu, setPinnedMenu] = useState<PinnedModMenuState | null>(null)
  const [renameMod, setRenameMod] = useState<ModrinthSearchHit | null>(null)
  const [draggingMod, setDraggingMod] = useState<ModrinthSearchHit | null>(null)
  const [modDropTargetId, setModDropTargetId] = useState<string | null>(null)
  const draggingModRef = useRef<ModrinthSearchHit | null>(null)
  const toggledPinned = useModLibraryStore((state) => state.togglePinned)
  const renamePinned = useModLibraryStore((state) => state.renamePinned)
  const pinnedMods = useModLibraryStore((state) => state.pinned)

  useEffect(() => {
    if (loaded || scanning) return
    void refresh().catch((error: unknown) => {
      notify.error(t('common.error'), describeError(error, t))
    })
  }, [loaded, scanning, refresh, t])

  // Запросы из горячих клавиш: открыть переименование или библиотеку ресурсов.
  useEffect(() => {
    if (!renameRequest) return
    setRenamingId(renameRequest)
    clearRenameRequest()
  }, [renameRequest, clearRenameRequest])

  useEffect(() => {
    if (!libraryRequest) return
    setModSession({ instanceId: libraryRequest })
    clearLibraryRequest()
  }, [libraryRequest, clearLibraryRequest])

  // Свёрнутые группы переживают перезапуск лаунчера.
  useEffect(() => {
    persistCollapsedGroups(collapsedGroups)
  }, [collapsedGroups])

  useEffect(() => {
    const clear = (): void => {
      setFileTargetId(null)
      setFileDropActive(false)
    }
    window.addEventListener('drop', clear)
    window.addEventListener('dragend', clear)
    return () => {
      window.removeEventListener('drop', clear)
      window.removeEventListener('dragend', clear)
    }
  }, [])

  const visible = useMemo(
    () => sortInstances(instances, settings.instancesSort),
    [instances, settings.instancesSort],
  )

  const entries = useMemo(
    () => buildGroupEntries(settings.groups, settings.ungroupedOrder, t('groups.ungrouped')),
    [settings.groups, settings.ungroupedOrder, t],
  )

  const sections = useMemo<GroupSectionData[]>(() => {
    const known = new Set(entries.map((entry) => entry.key))
    const buckets = new Map<string, Instance[]>()

    for (const instance of visible) {
      const key = instance.groupId && known.has(instance.groupId) ? instance.groupId : ''
      const bucket = buckets.get(key)
      if (bucket) bucket.push(instance)
      else buckets.set(key, [instance])
    }

    return entries.map((entry) => ({
      key: entry.key,
      name: entry.name,
      ungrouped: entry.ungrouped,
      instances: buckets.get(entry.key) ?? [],
    }))
  }, [entries, visible])

  const handleContextMenu = (event: MouseEvent<HTMLElement>, id: string): void => {
    event.preventDefault()
    event.stopPropagation()
    setGridMenu(null)
    setGroupMenu(null)
    select(id)
    setContext({ instanceId: id, x: event.clientX, y: event.clientY })
  }

  const handleGridContextMenu = (event: MouseEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement
    if (target.closest('article[role="button"]') || target.closest('[role="menu"]')) return
    event.preventDefault()
    setContext(null)
    setGroupMenu(null)
    setGridMenu({ x: event.clientX, y: event.clientY })
  }

  const handleGroupContextMenu = (
    event: MouseEvent<HTMLElement>,
    section: GroupSectionData,
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    setContext(null)
    setGridMenu(null)
    // «Без группы» — служебная группа: переименовывать и удалять её нельзя.
    if (section.ungrouped) {
      setGroupMenu(null)
      return
    }
    setGroupMenu({
      key: section.key,
      name: section.name,
      ungrouped: section.ungrouped,
      x: event.clientX,
      y: event.clientY,
    })
  }

  const toggleGroup = (key: string): void => {
    setCollapsedGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleRefresh = async (): Promise<void> => {
    try {
      await refresh()
      notify.success(
        t('instances.refreshed'),
        t('instances.refreshedDesc', { count: useInstancesStore.getState().instances.length }),
      )
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  /**
   * Окна с предупреждениями при установке в несколько версий показываем по
   * очереди: иначе следующая версия перезаписала бы ещё не закрытое окно.
   */
  const enqueueDropPrompt = (prompt: DropPrompt): void => {
    if (dropPromptRef.current) {
      dropPromptQueueRef.current.push(prompt)
      return
    }
    dropPromptRef.current = prompt
    setDropPrompt(prompt)
  }

  const shiftDropPrompt = (): void => {
    const next = dropPromptQueueRef.current.shift() ?? null
    dropPromptRef.current = next
    setDropPrompt(next)
  }

  /**
   * Умная установка файлов: полностью совместимые копируются сразу, окно
   * показывается только для конфликтов (версия, загрузчик, дубликат).
   */
  const handleFileDrop = async (
    instance: Instance,
    files: FileList | File[],
    options: { taskId?: string } = {},
  ): Promise<void> => {
    setFileTargetId(null)
    const dropped = Array.from(files)
    if (dropped.length === 0) {
      if (options.taskId) useBuildProgressStore.getState().complete(options.taskId)
      return
    }

    const ownsJob = !options.taskId
    const taskId = options.taskId ?? createBuildTaskId()
    if (ownsJob) useBuildProgressStore.getState().enqueue([buildJobMeta(taskId, instance)])
    let jobFinished = false
    const finishJob = (error?: string): void => {
      if (jobFinished) return
      jobFinished = true
      useBuildProgressStore.getState().complete(taskId, error)
    }

    try {
      // Карты (папки миров и ZIP с level.dat) добавляем сразу в saves.
      let remaining = dropped
      const droppedPaths = dropped.map((file) => ipc.instances.pathForFile(file))
      if (droppedPaths.some(Boolean)) {
        const classified = await ipc.instances.worldsClassify(droppedPaths).catch(() => null)
        if (classified && classified.worlds.length > 0) {
          const result = await ipc.instances.worldsImport(instance.id, classified.worlds)
          notify.success(
            t('instanceSettings.worldAddedTitle'),
            t('instanceSettings.worldAddedDesc', { count: result.imported.length }),
          )
          const worldPaths = new Set(classified.worlds)
          remaining = dropped.filter((file) => !worldPaths.has(ipc.instances.pathForFile(file)))
          if (remaining.length === 0) {
            finishJob()
            return
          }
        }
      }

      // Сначала проверяем, не сборка ли это. Папка или набор с папками
      // раскладывается по .minecraft и сохраняется отдельной сборкой.
      // Прогресс подготовки показывает уже сама установка сборки — так для
      // всех выбранных версий открывается одно окно, а не цепочка окон.
      const inspection = await ipc.instances
        .smartDropInspect(instance.id, remaining, taskId)
        .catch(() => null)
      if (inspection?.isBuild) {
        await importBuildFiles(instance, remaining, false, [], taskId)
        finishJob()
        return
      }
      finishJob()

      let inspected = await ipc.instances.inspectDrops(instance.id, remaining)
      if (inspected.length === 0) {
        notify.info(t('drop.noneTitle'), t('drop.noneDesc'))
        return
      }

      // Шейдеры не работают без Iris/OptiFine: при первом шейдерпаке
      // автоматически ставим подходящий шейдерный мод. Если его нет для
      // этой версии — показываем окно и не устанавливаем шейдерпак.
      const shaderFiles = inspected.filter((file) => file.kind === 'shader')
      if (shaderFiles.length > 0) {
        let supportReason: string | undefined
        let supportOk = false
        try {
          const support = await ipc.resources.ensureShaderLoader(instance.id)
          supportOk = support.ok
          if (!support.ok) supportReason = support.reason
        } catch (cause) {
          supportReason = describeError(cause, t)
        }
        if (!supportOk) {
          setShaderSupportError({ instance, reason: supportReason })
          inspected = inspected.filter((file) => file.kind !== 'shader')
          if (inspected.length === 0) return
        }
      }

      const texturepacks = inspected.filter((file) => file.kind === 'resourcepack')
      const others = inspected.filter((file) => file.kind !== 'resourcepack')

      if (texturepacks.length > 0) {
        const result = await ipc.instances.importFiles(
          instance.id,
          texturepacks.map((file) => ({
            path: file.path,
            kind: 'resourcepack' as const,
          })),
        )
        notify.success(
          t('drop.texturepackAddedTitle'),
          t('drop.texturepackAddedDesc', { count: result.items.length }),
        )
        await refresh().catch(() => undefined)
      }

      const plain = others.filter((file) => !hasDropProblem(file))
      const problematic = others.filter((file) => hasDropProblem(file))

      if (plain.length > 0) {
        const result = await ipc.instances.importFiles(
          instance.id,
          plain.map((file) => ({
            path: file.path,
            kind: file.kind as ImportFileEntry['kind'],
          })),
        )
        notify.success(t('drop.addedTitle'), t('drop.addedDesc', { count: result.items.length }))
        await refresh().catch(() => undefined)
      }

      if (problematic.length > 0) {
        enqueueDropPrompt({ instance, files: problematic })
      }
    } catch (error) {
      // Отменённая пользователем сборка уже убрана из окна и фоновых
      // загрузок — это не ошибка, не показываем уведомление.
      if (isBuildCancelledError(error)) {
        finishJob()
        return
      }
      finishJob(describeError(error, t))
      notify.error(t('drop.failed'), describeError(error, t))
    }
  }

  const importBuildFiles = async (
    instance: Instance,
    files: File[],
    force = false,
    skip: string[] = [],
    taskId = createBuildTaskId(),
  ): Promise<void> => {
    const build = await ipc.instances.smartDropImport(instance.id, files, force, skip, taskId)
    await refresh().catch(() => undefined)
    notify.success(
      t('builds.importedTitle'),
      t('builds.importedDesc', { name: build.name, version: instance.name }),
    )
  }

  const confirmFileDrop = async (entries: ImportFileEntry[]): Promise<void> => {
    if (!dropPrompt) return
    const result = await ipc.instances.importFiles(dropPrompt.instance.id, entries)
    notify.success(t('drop.addedTitle'), t('drop.addedDesc', { count: result.items.length }))
    await refresh().catch(() => undefined)
    shiftDropPrompt()
  }

  /** Установка файлов, сброшенных на пустое место, в выбранные версии. */
  const installResourceToInstances = async (instanceIds: string[]): Promise<void> => {
    const files = resourceDrop
    setResourceDrop(null)
    if (!files || files.length === 0) return
    const targets = instanceIds
      .map((instanceId) =>
        useInstancesStore.getState().instances.find((item) => item.id === instanceId),
      )
      .filter((instance): instance is Instance => Boolean(instance))
    if (targets.length === 0) return

    // Все выбранные версии регистрируются в одном окне прогресса и ставятся
    // параллельно: каждая сборка и каждый ресурс получают свой контрол
    // паузы/отмены, а установка продолжается в фоне, даже если окно закрыть.
    const tasks = targets.map((instance) => ({ instance, taskId: createBuildTaskId() }))
    useBuildProgressStore
      .getState()
      .enqueue(tasks.map(({ instance, taskId }) => buildJobMeta(taskId, instance)))
    await Promise.all(
      tasks.map(({ instance, taskId }) => handleFileDrop(instance, files, { taskId })),
    )
  }

  const handleCardDrop = async (sectionKey: string, targetId: string | null): Promise<void> => {
    const draggedId = draggingId ?? draggingIdRef.current
    setDraggingId(null)
    draggingIdRef.current = null
    setCardDrop(null)
    if (!draggedId || targetId === draggedId) return

    const dragged = instances.find((item) => item.id === draggedId)
    if (!dragged) return

    const target = targetId ? instances.find((item) => item.id === targetId) : null
    const visibleIds = sections.flatMap((section) =>
      section.instances.map((instance) => instance.id),
    )
    const hiddenIds = instances
      .filter((instance) => !visibleIds.includes(instance.id))
      .sort((a, b) => a.order - b.order)
      .map((instance) => instance.id)
    const orderedVisible = [...visibleIds]

    if (target) {
      const from = orderedVisible.indexOf(draggedId)
      const to = orderedVisible.indexOf(target.id)
      if (from < 0 || to < 0) return

      // Меняем карточки местами. Если группы разные, меняются и группы:
      // перетаскиваемая уходит на место целевой, целевая — на её место.
      ;[orderedVisible[from], orderedVisible[to]] = [
        orderedVisible[to] as string,
        orderedVisible[from] as string,
      ]
      const sameGroup = (dragged.groupId ?? '') === (target.groupId ?? '')
      const groupAssignments = sameGroup
        ? undefined
        : {
            [draggedId]: target.groupId ?? '',
            [target.id]: dragged.groupId ?? '',
          }

      try {
        await reorderInstances(
          [...orderedVisible, ...hiddenIds],
          draggedId,
          target.groupId ?? sectionKey,
          groupAssignments,
        )
        if (settings.instancesSort !== 'custom') {
          await updateSettings({ instancesSort: 'custom' })
        }
      } catch (error) {
        notify.error(t('groups.moveFailed'), describeError(error, t))
      }
      return
    }

    // Пустая группа или пустое место: вставляем в конец выбранной группы.
    {
      const withoutDragged = orderedVisible.filter((id) => id !== draggedId)
      const sectionIndex = sections.findIndex((section) => section.key === sectionKey)
      let insertAt = withoutDragged.length
      if (sectionIndex >= 0) {
        insertAt = 0
        for (let index = 0; index <= sectionIndex; index += 1) {
          insertAt += sections[index]?.instances.filter((item) => item.id !== draggedId).length ?? 0
        }
      }
      orderedVisible.length = 0
      orderedVisible.push(...withoutDragged)
      orderedVisible.splice(insertAt, 0, draggedId)
    }

    try {
      await reorderInstances([...orderedVisible, ...hiddenIds], draggedId, sectionKey)
      if (settings.instancesSort !== 'custom') {
        await updateSettings({ instancesSort: 'custom' })
      }
    } catch (error) {
      notify.error(t('groups.moveFailed'), describeError(error, t))
    }
  }

  const handleGroupDragStart = (event: DragEvent<HTMLElement>, key: string): void => {
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', key)
    setDraggingGroupKey(key)
    draggingGroupRef.current = key
    setDraggingId(null)
    draggingIdRef.current = null
    setCardDrop(null)
    setGroupDropKey(null)
  }

  /**
   * Перестановка не зависит от направления: группа встаёт на место целевой.
   * Раньше при движении снизу вверх курсор попадал в нижнюю половину цели,
   * позиция «после» возвращала группу на место — теперь это исправлено.
   */
  const handleGroupDrop = async (targetKey: string): Promise<void> => {
    const draggedKey = draggingGroupKey ?? draggingGroupRef.current
    setDraggingGroupKey(null)
    draggingGroupRef.current = null
    setGroupDropKey(null)
    if (draggedKey === null || draggedKey === targetKey) return

    const draggedIndex = entries.findIndex((entry) => entry.key === draggedKey)
    const targetIndex = entries.findIndex((entry) => entry.key === targetKey)
    if (draggedIndex < 0 || targetIndex < 0) return

    // Именно обмен местами: направление курсора (сверху/снизу) не важно.
    const next = [...entries]
    const draggedEntry = next[draggedIndex]
    const targetEntry = next[targetIndex]
    if (!draggedEntry || !targetEntry) return
    next[draggedIndex] = targetEntry
    next[targetIndex] = draggedEntry
    const result = normalizeGroupEntries(next)

    try {
      await updateSettings({
        groups: result.groups,
        ungroupedOrder: result.ungroupedOrder,
      })
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  /** Удаляет группу сразу, без окна подтверждения. */
  const deleteGroup = async (state: {
    key: string
    name: string
    ungrouped: boolean
  }): Promise<void> => {
    if (state.ungrouped) return
    try {
      const affected = instances.filter((instance) => instance.groupId === state.key)
      await Promise.all(affected.map((instance) => moveToGroup(instance.id, '')))
      const result = normalizeGroupEntries(
        buildGroupEntries(
          settings.groups.filter((group) => group.id !== state.key),
          settings.ungroupedOrder,
          t('groups.ungrouped'),
        ),
      )
      await updateSettings({
        groups: result.groups,
        ungroupedOrder: result.ungroupedOrder,
      })
      notify.success(t('groups.deletedTitle'), t('groups.deletedDesc', { name: state.name }))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const handleCardDragOver = (sectionKey: string, targetId: string | null): void => {
    setCardDrop({ sectionKey, targetId })
  }

  const moveCardToEnd = (): void => {
    if (!draggingId && !draggingIdRef.current) return
    const last = sections.at(-1)
    if (last) void handleCardDrop(last.key, null)
  }

  const moveGroupToEnd = (): void => {
    if (draggingGroupKey === null && draggingGroupRef.current === null) return
    const last = entries.at(-1)
    if (last) void handleGroupDrop(last.key)
  }

  /** Нижнее пустое пространство под последней группой тоже принимает карточку. */
  const isBottomSpace = (event: DragEvent<HTMLDivElement>): boolean => {
    const target = event.target as HTMLElement
    if (target.closest('section') || target.closest('[data-pinned-mods]')) return false
    const last = event.currentTarget.querySelector('section:last-of-type')
    return Boolean(last && event.clientY > last.getBoundingClientRect().bottom)
  }

  const handleBottomDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (draggingGroupKey === null && draggingId === null) return
    if (!isBottomSpace(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (draggingId !== null) setCardDrop(null)
    if (draggingGroupKey !== null) setGroupDropKey(null)
  }

  const handleBottomDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!isBottomSpace(event)) return
    event.preventDefault()
    if (draggingGroupKey !== null) moveGroupToEnd()
    else if (draggingId !== null) moveCardToEnd()
  }

  /**
   * Файлы, брошенные на пустое место (не на карточку версии), открывают
   * окно выбора версий. Карточки перехватывают свои drop-события сами.
   */
  const handleGridDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (isFileDrag(event)) {
      const target = event.target as HTMLElement | null
      if (target?.closest?.('article[data-instance-id]')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setFileDropActive(true)
      return
    }
    handleBottomDragOver(event)
  }

  const handleGridDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget as Node | null
    if (!next || !event.currentTarget.contains(next)) setFileDropActive(false)
  }

  const handleGridDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (isFileDrag(event)) {
      event.preventDefault()
      setFileDropActive(false)
      const target = event.target as HTMLElement | null
      if (target?.closest?.('article[data-instance-id]')) return
      const files = Array.from(event.dataTransfer.files)
      if (files.length > 0) setResourceDrop(files)
      return
    }
    handleBottomDrop(event)
  }

  const openModTargets = (mod: ModrinthSearchHit, initialInstanceIds: string[] = []): void => {
    setPinnedMenu(null)
    setModTargets({ project: mod, initialInstanceIds })
  }

  const handlePinnedDragStart = (event: DragEvent<HTMLElement>, mod: ModrinthSearchHit): void => {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/x-elite-mod', mod.projectId)
    event.dataTransfer.setData('text/plain', mod.projectId)
    setDraggingMod(mod)
    draggingModRef.current = mod
    setDraggingId(null)
    draggingIdRef.current = null
    setDraggingGroupKey(null)
    draggingGroupRef.current = null
    setCardDrop(null)
    setModDropTargetId(null)
  }

  const handlePinnedDragEnd = (): void => {
    setDraggingMod(null)
    draggingModRef.current = null
    setModDropTargetId(null)
  }

  const handleModDropOnInstance = async (instance: Instance): Promise<void> => {
    const mod = draggingModRef.current
    setDraggingMod(null)
    draggingModRef.current = null
    setModDropTargetId(null)
    if (!mod) return

    try {
      const result = await ipc.mods.install(instance.id, mod.projectId)
      await refresh().catch(() => undefined)
      if (result.installed.length > 0) {
        notify.success(t('mods.installSuccess'), mod.title)
      } else {
        notify.info(
          t('mods.installSkipped'),
          result.skipped[0]?.reason ?? t('mods.installSkippedDesc'),
        )
      }
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const handlePinnedContextMenu = (
    event: MouseEvent<HTMLElement>,
    mod: ModrinthSearchHit,
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    setContext(null)
    setGridMenu(null)
    setGroupMenu(null)
    setPinnedMenu({ projectId: mod.projectId, x: event.clientX, y: event.clientY })
  }

  const removePinnedMod = async (mod: ModrinthSearchHit): Promise<void> => {
    try {
      await toggledPinned(mod)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const renamePinnedMod = async (projectId: string, title: string): Promise<void> => {
    await renamePinned(projectId, title)
    notify.success(t('mods.renamed'), title)
  }

  const renameInstance = async (instanceId: string, name: string): Promise<void> => {
    const trimmed = name.trim().slice(0, INSTANCE_NAME_MAX_LENGTH)
    if (!trimmed) return
    try {
      await updateInstance(instanceId, { name: trimmed })
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  return (
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          className={cn(
            'min-h-0 flex-1 overflow-y-auto px-3 py-2',
            fileDropActive && 'bg-control/[0.03] ring-1 ring-inset ring-control/50',
          )}
          onContextMenu={handleGridContextMenu}
          onDragOver={handleGridDragOver}
          onDragLeave={handleGridDragLeave}
          onDrop={handleGridDrop}
        >
          {scanning && instances.length === 0 ? (
            <div className={cardStyle.skeletonGrid}>
              {Array.from({ length: 12 }).map((_, index) => (
                <div key={index} className="skeleton aspect-square rounded border border-border" />
              ))}
            </div>
          ) : instances.length === 0 ? (
            <EmptyState
              title={t('instances.emptyTitle')}
              description={t('instances.emptyDesc')}
              action={
                <Button variant="primary" size="md" onClick={openCreate}>
                  <Plus size={13} />
                  {t('instances.create')}
                </Button>
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState
              title={t('instances.emptySearchTitle')}
              description={t('instances.emptySearchDesc')}
            />
          ) : (
            <div className="flex min-h-full flex-col gap-3">
              {sections.map((section) => (
                <GroupSection
                  key={section.key || 'ungrouped'}
                  section={section}
                  size={settings.cardSize}
                  draggedId={draggingId}
                  dropActive={cardDrop?.sectionKey === section.key}
                  dragActive={Boolean(draggingId) || draggingGroupKey !== null}
                  cardDragging={draggingId !== null}
                  groupDragging={draggingGroupKey !== null}
                  groupHighlighted={
                    groupDropKey === section.key && draggingGroupKey !== section.key
                  }
                  collapsed={collapsedGroups.has(section.key)}
                  onToggleCollapse={() => toggleGroup(section.key)}
                  onGroupDragOver={() => setGroupDropKey(section.key)}
                  onGroupDragLeave={() =>
                    setGroupDropKey((current) => (current === section.key ? null : current))
                  }
                  onGroupDrop={() => void handleGroupDrop(section.key)}
                  onCardDragOver={(targetId) => handleCardDragOver(section.key, targetId)}
                  onCardDrop={(targetId) => void handleCardDrop(section.key, targetId)}
                  onDragLeave={() => setCardDrop(null)}
                  onHeaderContextMenu={(event) => handleGroupContextMenu(event, section)}
                  onHeaderDragStart={(event) => handleGroupDragStart(event, section.key)}
                  onHeaderDragEnd={() => {
                    setDraggingGroupKey(null)
                    draggingGroupRef.current = null
                    setGroupDropKey(null)
                  }}
                >
                  {section.instances.map((instance) => (
                    <InstanceCard
                      key={instance.id}
                      instance={instance}
                      selected={instance.id === selectedId}
                      launching={
                        installingIds.includes(instance.id) ||
                        (runningId === instance.id && !instance.running)
                      }
                      progress={progressMap[instance.id] ?? 0}
                      showLoader={settings.showLoaderOnCards}
                      size={settings.cardSize}
                      dragging={draggingId === instance.id}
                      fileHover={fileTargetId === instance.id}
                      modHover={modDropTargetId === instance.id}
                      modDragActive={draggingMod !== null}
                      renaming={renamingId === instance.id}
                      dropIndicator={
                        cardDrop?.sectionKey === section.key && cardDrop.targetId === instance.id
                      }
                      onSelect={() => select(instance.id)}
                      onPlay={() => play(instance.id)}
                      onContextMenu={(event) => handleContextMenu(event, instance.id)}
                      onFileDragOver={() => {
                        setFileDropActive(false)
                        setFileTargetId(instance.id)
                      }}
                      onFileDragLeave={() =>
                        setFileTargetId((current) => (current === instance.id ? null : current))
                      }
                      onFileDrop={(files) => void handleFileDrop(instance, files)}
                      onModDragOver={() => setModDropTargetId(instance.id)}
                      onModDragLeave={() =>
                        setModDropTargetId((current) => (current === instance.id ? null : current))
                      }
                      onModDrop={() => void handleModDropOnInstance(instance)}
                      onRenameSubmit={(name) => {
                        setRenamingId(null)
                        void renameInstance(instance.id, name)
                      }}
                      onRenameCancel={() => setRenamingId(null)}
                      onDragStart={() => {
                        setDraggingGroupKey(null)
                        draggingGroupRef.current = null
                        setCardDrop(null)
                        setDraggingId(instance.id)
                        draggingIdRef.current = instance.id
                      }}
                      onDragEnd={() => {
                        setDraggingId(null)
                        draggingIdRef.current = null
                        setCardDrop(null)
                      }}
                    />
                  ))}
                </GroupSection>
              ))}

              {pinnedMods.length > 0 && (
                <div data-pinned-mods className="rounded border border-border bg-bg/30 p-2">
                  <div className="mb-1.5 flex items-center gap-2">
                    <Package size={12} className="shrink-0 text-accent-soft" />
                    <h2 className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted">
                      {t('mods.pinnedTitle')}
                    </h2>
                  </div>
                  <div className="grid grid-cols-[repeat(auto-fill,96px)] gap-2">
                    {pinnedMods.map((mod) => (
                      <PinnedModCard
                        key={mod.projectId}
                        mod={mod}
                        dragging={draggingMod?.projectId === mod.projectId}
                        onOpen={() => openModTargets(mod)}
                        onContextMenu={(event) => handlePinnedContextMenu(event, mod)}
                        onDragStart={(event) => handlePinnedDragStart(event, mod)}
                        onDragEnd={handlePinnedDragEnd}
                      />
                    ))}
                  </div>
                </div>
              )}

              {(draggingGroupKey !== null || draggingId !== null) && (
                <div
                  onDragOver={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    event.dataTransfer.dropEffect = 'move'
                    if (draggingId !== null) setCardDrop(null)
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    if (draggingGroupKey !== null) moveGroupToEnd()
                    else if (draggingId !== null) moveCardToEnd()
                  }}
                  className="min-h-8 flex-1 rounded"
                  aria-label={t('groups.dropAtEnd')}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <InstancePanel />
      {fileDropActive && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
          <div className="rounded-full border border-control/50 bg-elevated/95 px-3 py-1.5 text-[11px] font-medium text-fg shadow-lg">
            {t('drop.targetsDropHint')}
          </div>
        </div>
      )}
      <InstanceContextMenu
        state={context}
        onClose={() => setContext(null)}
        onInstallMods={(instanceId) => setModSession({ instanceId })}
        onRename={(instanceId) => setRenamingId(instanceId)}
      />
      <GridContextMenu
        state={gridMenu}
        refreshing={scanning}
        onClose={() => setGridMenu(null)}
        onCreate={openCreate}
        onCreateGroup={openGroups}
        onRefresh={() => void handleRefresh()}
      />
      <GroupContextMenu
        state={groupMenu}
        onClose={() => setGroupMenu(null)}
        onRename={(state) =>
          setGroupAction({
            mode: 'rename',
            key: state.key,
            name: state.name,
            ungrouped: state.ungrouped,
          })
        }
        onDelete={(state) => {
          const count = instances.filter((instance) => instance.groupId === state.key).length
          if (count > 0) {
            setGroupAction({
              mode: 'delete',
              key: state.key,
              name: state.name,
              ungrouped: state.ungrouped,
            })
          } else {
            void deleteGroup(state)
          }
        }}
      />
      <GroupActionModal state={groupAction} onClose={() => setGroupAction(null)} />
      <FileDropModal prompt={dropPrompt} onClose={shiftDropPrompt} onInstall={confirmFileDrop} />
      {resourceDrop && (
        <ResourceTargetsModal
          files={resourceDrop}
          onClose={() => setResourceDrop(null)}
          onConfirm={(instanceIds) => void installResourceToInstances(instanceIds)}
        />
      )}
      <ShaderSupportModal
        instance={shaderSupportError?.instance ?? null}
        reason={shaderSupportError?.reason}
        onClose={() => setShaderSupportError(null)}
      />
      <ResourceLibraryModal
        open={modSession !== null}
        instanceId={modSession?.instanceId ?? null}
        onClose={() => setModSession(null)}
        onInstalled={() => refresh()}
      />
      <ModTargetsModal
        project={modTargets?.project ?? null}
        initialInstanceIds={modTargets?.initialInstanceIds ?? []}
        onClose={() => setModTargets(null)}
        onConfirm={(instanceIds) => {
          if (!modTargets) return
          setModConfirm({ project: modTargets.project, instanceIds })
          setModTargets(null)
        }}
      />
      <ModInstallModal
        project={modConfirm?.project ?? null}
        instanceIds={modConfirm?.instanceIds ?? []}
        onClose={() => setModConfirm(null)}
        onInstalled={() => refresh()}
      />
      <PinnedModContextMenu
        state={pinnedMenu}
        onClose={() => setPinnedMenu(null)}
        onInstall={(mod) => openModTargets(mod)}
        onRename={(mod) => setRenameMod(mod)}
        onRemove={(mod) => void removePinnedMod(mod)}
      />
      <PinnedModRenameModal
        mod={renameMod}
        onClose={() => setRenameMod(null)}
        onSubmit={renamePinnedMod}
      />
    </div>
  )
}

function GroupSection({
  section,
  size,
  draggedId,
  dropActive,
  dragActive,
  cardDragging,
  groupDragging,
  groupHighlighted,
  collapsed,
  onToggleCollapse,
  onGroupDragOver,
  onGroupDragLeave,
  onGroupDrop,
  onCardDragOver,
  onCardDrop,
  onDragLeave,
  onHeaderContextMenu,
  onHeaderDragStart,
  onHeaderDragEnd,
  children,
}: {
  section: GroupSectionData
  size: CardSize
  draggedId?: string | null
  dropActive: boolean
  dragActive: boolean
  cardDragging: boolean
  groupDragging: boolean
  groupHighlighted: boolean
  collapsed: boolean
  onToggleCollapse: () => void
  onGroupDragOver: () => void
  onGroupDragLeave: () => void
  onGroupDrop: () => void
  onCardDragOver: (targetId: string | null) => void
  onCardDrop: (targetId: string | null) => void
  onDragLeave: () => void
  onHeaderContextMenu: (event: MouseEvent<HTMLElement>) => void
  onHeaderDragStart: (event: DragEvent<HTMLElement>) => void
  onHeaderDragEnd: () => void
  children: ReactNode
}) {
  const { t } = useI18n()
  const style = CARD_SIZE_STYLES[size]
  const cardTargetFor = (event: DragEvent<HTMLElement>): string | null => {
    const hovered = (event.target as HTMLElement | null)?.closest?.(
      'article[data-instance-id]',
    ) as HTMLElement | null
    const hoveredId = hovered?.getAttribute('data-instance-id')
    if (!hoveredId || hoveredId === draggedId) return null
    return hoveredId
  }

  /**
   * Ловим перетаскивание группы на фазе захвата: так работает наведение
   * на заголовок, карточки и пустое место внутри любой группы.
   */
  const handleGroupDragOverCapture = (event: DragEvent<HTMLElement>): void => {
    if (!groupDragging) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    onGroupDragOver()
  }

  const handleDragOver = (event: DragEvent<HTMLElement>): void => {
    if (!dragActive || groupDragging) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'

    if (cardDragging) {
      onCardDragOver(cardTargetFor(event))
    }
  }

  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    if (groupDragging) {
      onGroupDrop()
      return
    }
    if (cardDragging) {
      const hoveredCard = (event.target as HTMLElement | null)?.closest?.(
        'article[data-instance-id]',
      ) as HTMLElement | null
      // Отпустили на самой перетаскиваемой карточке — ничего не делаем.
      if (hoveredCard?.getAttribute('data-instance-id') === draggedId) return
      onCardDrop(cardTargetFor(event))
    }
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>): void => {
    const next = event.relatedTarget as Node | null
    if (!next || !event.currentTarget.contains(next)) {
      if (groupDragging) onGroupDragLeave()
      onDragLeave()
    }
  }

  return (
    <section
      onDragOverCapture={handleGroupDragOverCapture}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        'relative -m-1 rounded border p-1 transition-colors',
        groupHighlighted ? 'border-control/60 bg-control/[0.06]' : 'border-transparent',
      )}
    >
      <div
        draggable
        onDragStart={onHeaderDragStart}
        onDragEnd={onHeaderDragEnd}
        onContextMenu={onHeaderContextMenu}
        className={cn(
          'flex cursor-grab items-center gap-1.5 select-none active:cursor-grabbing',
          collapsed || section.instances.length === 0 ? 'mb-0' : style.groupMargin,
        )}
        title={groupDragging ? undefined : section.name}
      >
        <button
          type="button"
          draggable={false}
          onClick={(event) => {
            event.stopPropagation()
            onToggleCollapse()
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onDragStart={(event) => event.preventDefault()}
          aria-label={collapsed ? t('groups.expand') : t('groups.collapse')}
          title={collapsed ? t('groups.expand') : t('groups.collapse')}
          className="focus-ring grid h-5 w-5 shrink-0 place-items-center rounded text-subtle transition-colors hover:bg-fg/[0.07] hover:text-fg"
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </button>
        <h2
          className={cn(
            'min-w-0 truncate font-semibold uppercase tracking-wide text-muted',
            style.groupTitle,
          )}
        >
          {section.name}
        </h2>
        <span aria-hidden className="h-px min-w-4 flex-1 bg-border/60" />
      </div>

      {!collapsed && section.instances.length > 0 && (
        <div className={cn('grid', style.grid)}>{children}</div>
      )}

      {/* Пустое место при наведении показываем только для пустой группы. */}
      {!collapsed && cardDragging && dropActive && section.instances.length === 0 && (
        <div className="h-10" aria-hidden />
      )}
    </section>
  )
}

function PinnedModCard({
  mod,
  dragging,
  onOpen,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: {
  mod: ModrinthSearchHit
  dragging: boolean
  onOpen: () => void
  onContextMenu: (event: MouseEvent<HTMLElement>) => void
  onDragStart: (event: DragEvent<HTMLElement>) => void
  onDragEnd: () => void
}) {
  const { t } = useI18n()

  return (
    <article
      role="button"
      tabIndex={0}
      draggable
      title={mod.title}
      data-pinned-mod
      data-project-id={mod.projectId}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen()
      }}
      className={cn(
        'focus-ring group relative flex aspect-square w-full cursor-grab select-none flex-col items-center gap-0.5 overflow-hidden rounded border border-border bg-card p-1 text-left transition-colors hover:border-muted/50 hover:bg-elevated/70 active:cursor-grabbing',
        dragging && 'opacity-40',
      )}
    >
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {mod.iconUrl ? (
          <img
            src={mod.iconUrl}
            alt=""
            draggable={false}
            className="h-11 w-11 rounded object-cover"
            loading="lazy"
            onError={(event) => {
              event.currentTarget.style.display = 'none'
            }}
          />
        ) : (
          <Package size={28} className="text-accent-soft" />
        )}
      </div>

      <h3
        className="line-clamp-2 w-full shrink-0 break-words text-center text-[11px] font-medium leading-[1.12] text-ellipsis text-fg/90 [overflow-wrap:anywhere]"
        title={`${mod.title} — ${t('mods.pinnedHint')}`}
      >
        {mod.title}
      </h3>
    </article>
  )
}

function EmptyState({
  title,
  description,
  action,
}: {
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 px-6 text-center">
      <SearchX size={28} className="text-subtle" />
      <p className="text-sm font-medium text-fg">{title}</p>
      <p className="max-w-sm text-[11px] leading-relaxed text-muted">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
