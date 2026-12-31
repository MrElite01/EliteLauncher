import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import type { Language } from '@shared/constants'
import { HOTKEY_ACTIONS, normalizeHotkey } from '@shared/hotkeys'
import {
  Boxes,
  Camera,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  Package,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  LOADER_ORDER,
  type ContentKind,
  type ImportFileEntry,
  type ImportWorldsResult,
  type Instance,
  type InstanceBuild,
  type InstanceContentFile,
  type InstanceContentListing,
  type InstanceScreenshot,
  type InstanceServer,
  type InstanceWorld,
  type LoaderInstallProgress,
  type LoaderSupportInfo,
  type LoaderType,
} from '@shared/types/instance'
import { useI18n, type TranslationKey } from '../../i18n'
import { describeError, isBuildCancelledError } from '../../lib/errors'
import { formatBytes, formatDate } from '../../lib/format'
import { fuzzyScore } from '../../lib/fuzzy'
import { isLoaderUnsupportedByVersion, LOADER_LABELS } from '../../lib/loaders'
import { ipc } from '../../lib/ipc'
import { cn } from '../../lib/utils'
import { buildJobMeta, createBuildTaskId, useBuildProgressStore } from '../../store/buildProgress'
import { useInstancesStore } from '../../store/instances'
import { useLaunchStore } from '../../store/launch'
import { notify } from '../../store/notifications'
import { useSettingsStore } from '../../store/settings'
import { useUiStore } from '../../store/ui'
import { HotkeyInput } from '../settings/HotkeyInput'
import { Badge } from '../ui/Badge'
import { Button, IconButton } from '../ui/Button'
import { FloatingSelect } from '../ui/FloatingSelect'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { Switch } from '../ui/Switch'
import { TextInput, inputClass } from '../ui/TextInput'
import { LoaderIcon } from './LoaderIcon'
import { ShaderSupportModal } from './ShaderSupportModal'

type Tab = 'resources' | 'modloader' | 'worlds' | 'servers' | 'screenshots' | 'params'
type ResourceTab = ContentKind | 'builds'

interface Draft {
  minMemory: string
  maxMemory: string
  javaPath: string
  jvmArgs: string
  gameArgs: string
}

const EMPTY: Draft = {
  minMemory: '1024',
  maxMemory: '4096',
  javaPath: '',
  jvmArgs: '',
  gameArgs: '',
}

const SETTINGS_TABS: Array<{ tab: Tab; label: TranslationKey; icon: typeof Package }> = [
  { tab: 'resources', label: 'instanceSettings.tabResources', icon: Package },
  { tab: 'modloader', label: 'instanceSettings.tabModloader', icon: Boxes },
  { tab: 'worlds', label: 'instanceSettings.tabWorlds', icon: Globe },
  { tab: 'servers', label: 'instanceSettings.tabServers', icon: Server },
  { tab: 'screenshots', label: 'instanceSettings.tabScreenshots', icon: Camera },
  { tab: 'params', label: 'instanceSettings.tabAdvanced', icon: SlidersHorizontal },
]
const MODLOADERS = LOADER_ORDER.filter(
  (loader): loader is Exclude<LoaderType, 'vanilla'> => loader !== 'vanilla',
)

const RESOURCE_TABS: Array<{ kind: ResourceTab; label: TranslationKey; icon: typeof Package }> = [
  { kind: 'mod', label: 'instanceSettings.tabMods', icon: Package },
  { kind: 'shader', label: 'instanceSettings.tabShaders', icon: Sparkles },
  { kind: 'resourcepack', label: 'instanceSettings.tabResourcepacks', icon: ImageIcon },
  { kind: 'builds', label: 'instanceSettings.tabBuilds', icon: Layers },
]

const LOADER_STAGE_LABELS: Record<LoaderInstallProgress['stage'], TranslationKey> = {
  preparing: 'loader.stage.preparing',
  downloading: 'loader.stage.downloading',
  installing: 'loader.stage.installing',
  finalizing: 'loader.stage.finalizing',
}

export function InstanceSettingsModal() {
  const { t } = useI18n()
  const id = useUiStore((state) => state.settingsInstanceId)
  const close = useUiStore((state) => state.closeInstanceSettings)
  const instances = useInstancesStore((state) => state.instances)
  const updateInstance = useInstancesStore((state) => state.updateInstance)
  const installLoader = useInstancesStore((state) => state.installLoader)

  const instance = instances.find((item) => item.id === id) ?? null
  const [tab, setTab] = useState<Tab>('resources')
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [busyLoader, setBusyLoader] = useState<LoaderType | null>(null)
  const [loaderProgress, setLoaderProgress] = useState<LoaderInstallProgress | null>(null)
  const [loaderSupport, setLoaderSupport] = useState<LoaderSupportInfo | null>(null)
  const [showLoaders, setShowLoaders] = useState(false)
  const [pendingLoader, setPendingLoader] = useState<Exclude<LoaderType, 'vanilla'> | null>(null)
  const [loaderVersions, setLoaderVersions] = useState<string[]>([])
  const [loaderVersion, setLoaderVersion] = useState('')
  const [loadingLoaderVersions, setLoadingLoaderVersions] = useState(false)
  const [removeArmed, setRemoveArmed] = useState(false)
  const loaderRequestRef = useRef(0)

  useEffect(() => {
    if (!removeArmed) return
    const timer = window.setTimeout(() => setRemoveArmed(false), 4000)
    return () => window.clearTimeout(timer)
  }, [removeArmed])

  useEffect(() => {
    setTab('resources')
    loaderRequestRef.current += 1
    setShowLoaders(false)
    setPendingLoader(null)
    setLoaderVersions([])
    setLoaderVersion('')
    setLoadingLoaderVersions(false)
    setRemoveArmed(false)
    setLoaderProgress(null)
    setError(null)
  }, [id])

  useEffect(() => {
    if (!id) return
    return ipc.instances.onLoaderProgress((progress) => {
      if (progress.taskId === id) setLoaderProgress(progress)
    })
  }, [id])

  useEffect(() => {
    setLoaderSupport(null)
    const mcVersion = instance?.mcVersion
    if (!mcVersion) return

    let active = true
    ipc.instances
      .loaderSupport(mcVersion)
      .then((info) => {
        if (active) setLoaderSupport(info)
      })
      .catch(() => {
        if (active) setLoaderSupport(null)
      })

    return () => {
      active = false
    }
  }, [id, instance?.mcVersion])

  const draftInstanceId = useRef<string | null>(null)

  useEffect(() => {
    if (!instance) {
      draftInstanceId.current = null
      setDraft(EMPTY)
      return
    }
    // Черновик сбрасываем только при открытии другой версии. Обновления стора
    // (перезагрузка сборок/ресурсов, статус запуска) не должны терять
    // несохранённые правки на вкладке «Параметры».
    if (draftInstanceId.current === instance.id) return
    draftInstanceId.current = instance.id
    // Глобальные настройки применяются к параметрам окна и поведения лаунчера,
    // здесь остаются только настройки, специфичные для версии.
    const next: Draft = {
      minMemory: String(instance.minMemoryMb ?? 1024),
      maxMemory: String(instance.maxMemoryMb ?? 4096),
      javaPath: instance.javaPath ?? '',
      jvmArgs: instance.jvmArgs ?? '',
      gameArgs: instance.gameArgs ?? '',
    }
    setDraft(next)
  }, [instance])

  // Автосохранение вкладки «Параметры»: изменения применяются сами через
  // короткую паузу, без кнопок «Сохранить» и «Отмена».
  useEffect(() => {
    if (!instance || draftInstanceId.current !== instance.id) return
    const min = Number(draft.minMemory)
    const max = Number(draft.maxMemory)
    const invalid =
      !Number.isInteger(min) || !Number.isInteger(max) || min < 512 || max > 65536 || min > max
    const unchanged =
      !invalid &&
      instance.minMemoryMb === min &&
      instance.maxMemoryMb === max &&
      (instance.javaPath ?? '') === draft.javaPath.trim() &&
      (instance.jvmArgs ?? '') === draft.jvmArgs.trim() &&
      (instance.gameArgs ?? '') === draft.gameArgs.trim()
    if (unchanged) return

    const timer = window.setTimeout(() => {
      if (invalid) {
        setError(t('instanceSettings.invalidMemory'))
        return
      }
      setError(null)
      void updateInstance(instance.id, {
        minMemoryMb: min,
        maxMemoryMb: max,
        javaPath: draft.javaPath.trim(),
        jvmArgs: draft.jvmArgs.trim(),
        gameArgs: draft.gameArgs.trim(),
      }).catch((cause: unknown) => {
        setError(describeError(cause, t))
      })
    }, 500)
    return () => window.clearTimeout(timer)
  }, [draft, instance, updateInstance, t])

  if (!instance) return null

  const patch = (next: Partial<Draft>): void => {
    setDraft((current) => ({ ...current, ...next }))
    setError(null)
  }

  /** Закрытие: не теряем правки, если они ещё не успели автосохраниться. */
  const closeWithFlush = (): void => {
    const min = Number(draft.minMemory)
    const max = Number(draft.maxMemory)
    const valid =
      Number.isInteger(min) && Number.isInteger(max) && min >= 512 && max <= 65536 && min <= max
    if (valid) {
      const changed =
        instance.minMemoryMb !== min ||
        instance.maxMemoryMb !== max ||
        (instance.javaPath ?? '') !== draft.javaPath.trim() ||
        (instance.jvmArgs ?? '') !== draft.jvmArgs.trim() ||
        (instance.gameArgs ?? '') !== draft.gameArgs.trim()
      if (changed) {
        void updateInstance(instance.id, {
          minMemoryMb: min,
          maxMemoryMb: max,
          javaPath: draft.javaPath.trim(),
          jvmArgs: draft.jvmArgs.trim(),
          gameArgs: draft.gameArgs.trim(),
        }).catch((cause: unknown) => {
          // Окно уже закрывается — ошибку сохранения показываем уведомлением,
          // а не теряем молча.
          notify.error(t('common.error'), describeError(cause, t))
        })
      }
    }
    close()
  }

  const chooseLoader = (loader: Exclude<LoaderType, 'vanilla'>): void => {
    if (
      isLoaderUnsupportedByVersion(loader, instance.mcVersion) ||
      (loaderSupport?.mcVersion === instance.mcVersion && loaderSupport.supported[loader] === false)
    ) {
      notify.info(t('create.loaderUnsupportedTitle'), t('create.loaderUnsupported'))
      return
    }
    if (pendingLoader === loader) {
      loaderRequestRef.current += 1
      setPendingLoader(null)
      setLoadingLoaderVersions(false)
      return
    }

    setPendingLoader(loader)
    setLoaderVersions([])
    setLoaderVersion('')
    setLoadingLoaderVersions(true)
    const requestId = ++loaderRequestRef.current
    void ipc.instances
      .loaderVersions(loader, instance.mcVersion)
      .then((list) => {
        if (requestId !== loaderRequestRef.current) return
        setLoaderVersions(list)
        setLoaderVersion(list[0] ?? '')
      })
      .catch(() => {
        if (requestId !== loaderRequestRef.current) return
        setLoaderVersions([])
        setLoaderVersion('')
      })
      .finally(() => {
        if (requestId === loaderRequestRef.current) setLoadingLoaderVersions(false)
      })
  }

  const applyLoader = async (loader: LoaderType, version?: string): Promise<void> => {
    if (
      loader !== 'vanilla' &&
      (isLoaderUnsupportedByVersion(loader, instance.mcVersion) ||
        (loaderSupport?.mcVersion === instance.mcVersion &&
          loaderSupport.supported[loader] === false))
    ) {
      notify.info(t('create.loaderUnsupportedTitle'), t('create.loaderUnsupported'))
      return
    }

    setBusy(true)
    setBusyLoader(loader)
    setLoaderProgress(null)
    try {
      const updated = await installLoader(instance.id, loader, version)
      setShowLoaders(false)
      setPendingLoader(null)
      setLoaderVersions([])
      setLoaderVersion('')
      setRemoveArmed(false)
      if (loader === 'vanilla') {
        notify.success(
          t('instanceSettings.loaderRemovedTitle'),
          t('instanceSettings.loaderRemovedDesc', { name: updated.name }),
        )
      } else {
        notify.success(
          t('instanceSettings.loaderInstalledTitle'),
          t('instanceSettings.loaderInstalledDesc', {
            loader: t(LOADER_LABELS[loader]),
            version: updated.loaderVersion ?? version ?? '',
          }),
        )
      }
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    } finally {
      setBusy(false)
      setBusyLoader(null)
      setLoaderProgress(null)
    }
  }

  return (
    <Modal
      open
      title={`${t('instanceSettings.title')} · ${instance.name}`}
      description={t('instanceSettings.desc')}
      onClose={closeWithFlush}
      width="max-w-[675px]"
      busy={busy}
      dialogClassName="h-[480px] max-h-[calc(100vh-2rem)]"
      bodyClassName="min-h-0 flex-1 overflow-hidden"
    >
      <div className="flex h-full min-h-0">
        <nav
          role="tablist"
          aria-orientation="vertical"
          className="flex w-40 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-surface/40 p-2"
        >
          {SETTINGS_TABS.map((item) => {
            const Icon = item.icon
            const selected = tab === item.tab
            return (
              <button
                key={item.tab}
                type="button"
                role="tab"
                onClick={() => setTab(item.tab)}
                aria-selected={selected}
                className={cn(
                  'focus-ring flex w-full shrink-0 items-center gap-2 rounded border px-2.5 py-2 text-left text-[11px] font-medium transition-colors',
                  selected
                    ? 'border-accent-border bg-accent text-accent-fg shadow-sm'
                    : 'border-transparent text-muted hover:bg-fg/[0.06] hover:text-fg',
                )}
              >
                <Icon size={14} className="shrink-0" />
                <span className="min-w-0 truncate">{t(item.label)}</span>
              </button>
            )
          })}
        </nav>

        <div
          role="tabpanel"
          className={cn(
            'min-h-0 min-w-0 flex-1',
            tab === 'resources' ? 'overflow-hidden' : 'overflow-y-auto px-4 py-4',
          )}
        >
          {tab === 'resources' && <ResourcesPanel instance={instance} />}

          {tab === 'worlds' && <WorldsPanel instance={instance} />}

          {tab === 'servers' && <ServersPanel instance={instance} />}

          {tab === 'screenshots' && <ScreenshotsPanel instance={instance} />}

          {tab === 'params' && (
            <div className="space-y-4">
              <section className="space-y-2">
                <SectionTitle>{t('instanceSettings.sectionMemory')}</SectionTitle>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-muted">
                      {t('instanceSettings.minMemory')}
                    </span>
                    <TextInput
                      type="number"
                      min={512}
                      max={65536}
                      value={draft.minMemory}
                      onChange={(event) => patch({ minMemory: event.target.value })}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-muted">
                      {t('instanceSettings.maxMemory')}
                    </span>
                    <TextInput
                      type="number"
                      min={512}
                      max={65536}
                      value={draft.maxMemory}
                      onChange={(event) => patch({ maxMemory: event.target.value })}
                    />
                  </label>
                </div>
              </section>

              <section className="space-y-2">
                <SectionTitle>{t('instanceSettings.sectionJava')}</SectionTitle>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-muted">
                    {t('instanceSettings.javaPath')}
                  </span>
                  <TextInput
                    value={draft.javaPath}
                    onChange={(event) => patch({ javaPath: event.target.value })}
                    placeholder={t('instanceSettings.javaPathPlaceholder')}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-muted">
                    {t('instanceSettings.jvmArgs')}
                  </span>
                  <textarea
                    value={draft.jvmArgs}
                    onChange={(event) => patch({ jvmArgs: event.target.value })}
                    placeholder={t('instanceSettings.jvmArgsPlaceholder')}
                    rows={3}
                    className={cn(inputClass, 'h-auto resize-none py-2')}
                  />
                </label>
              </section>

              <section className="space-y-2">
                <SectionTitle>{t('instanceSettings.sectionLaunchArgs')}</SectionTitle>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-muted">
                    {t('instanceSettings.gameArgs')}
                  </span>
                  <textarea
                    value={draft.gameArgs}
                    onChange={(event) => patch({ gameArgs: event.target.value })}
                    placeholder={t('instanceSettings.gameArgsPlaceholder')}
                    rows={2}
                    className={cn(inputClass, 'h-auto resize-none py-2')}
                  />
                </label>
              </section>

              {error && (
                <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
                  {error}
                </p>
              )}
            </div>
          )}

          {tab === 'modloader' && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 rounded border border-border bg-card p-3">
                <LoaderIcon loader={instance.loader} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] uppercase tracking-wide text-subtle">
                    {t('instanceSettings.currentLoader')}
                  </p>
                  <p className="truncate text-sm font-semibold text-fg">
                    {t(LOADER_LABELS[instance.loader])}
                  </p>
                  <p className="truncate text-[11px] text-muted">
                    {instance.loaderVersion
                      ? `${instance.loaderVersion} · Minecraft ${instance.mcVersion}`
                      : t('instanceSettings.vanillaNote')}
                  </p>
                </div>
                <Badge tone={instance.loader === 'vanilla' ? 'muted' : 'accent'}>
                  {instance.mcVersion}
                </Badge>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setShowLoaders((value) => !value)}
                  disabled={busy}
                >
                  <Download size={12} />
                  {instance.loader === 'vanilla'
                    ? t('instanceSettings.installLoader')
                    : t('instanceSettings.changeLoader')}
                </Button>

                {instance.loader !== 'vanilla' && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      if (removeArmed) {
                        setRemoveArmed(false)
                        void applyLoader('vanilla')
                      } else {
                        setRemoveArmed(true)
                      }
                    }}
                    disabled={busy}
                  >
                    <Trash2 size={12} />
                    {removeArmed
                      ? t('instanceSettings.removeLoaderConfirm')
                      : t('instanceSettings.removeLoader')}
                  </Button>
                )}
              </div>

              {busy && loaderProgress && (
                <div className="space-y-1.5 rounded border border-border bg-card p-2.5">
                  <ProgressBar value={loaderProgress.percent} />
                  <p className="text-[10px] text-muted">
                    {t(LOADER_STAGE_LABELS[loaderProgress.stage])} · {loaderProgress.percent}%
                  </p>
                  {loaderProgress.detail && (
                    <p className="truncate text-[9px] text-subtle" title={loaderProgress.detail}>
                      {loaderProgress.detail}
                    </p>
                  )}
                </div>
              )}

              {showLoaders && (
                <div className="space-y-1.5 rounded border border-border bg-card p-2">
                  <p className="px-0.5 text-[10px] uppercase tracking-wide text-subtle">
                    {t('instanceSettings.chooseLoader')}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {MODLOADERS.map((loader) => {
                      const supported =
                        !isLoaderUnsupportedByVersion(loader, instance.mcVersion) &&
                        !(
                          loaderSupport?.mcVersion === instance.mcVersion &&
                          loaderSupport.supported[loader] === false
                        )

                      const selected = pendingLoader === loader

                      return (
                        <button
                          key={loader}
                          type="button"
                          disabled={busy || !supported}
                          title={supported ? undefined : t('create.loaderUnsupported')}
                          onClick={() => chooseLoader(loader)}
                          className={cn(
                            'focus-ring flex items-center gap-2 rounded border px-2 py-1.5 text-left text-[11px] transition-colors',
                            selected
                              ? 'border-control/70 bg-control/15 text-fg'
                              : !pendingLoader && instance.loader === loader
                                ? 'border-control/60 bg-control/10 text-fg'
                                : 'border-border bg-bg/40 text-muted hover:border-control/50 hover:text-fg',
                            (busy || !supported) && 'pointer-events-none opacity-50',
                          )}
                        >
                          <LoaderIcon loader={loader} size={26} />
                          <span className="min-w-0 flex-1 truncate font-medium">
                            {t(LOADER_LABELS[loader])}
                          </span>
                          {!supported && (
                            <span className="shrink-0 text-[9px] uppercase tracking-wide text-subtle">
                              {t('instanceSettings.loaderUnsupported')}
                            </span>
                          )}
                          {busyLoader === loader && (
                            <span className="h-3 w-3 shrink-0 animate-spin rounded-full border border-control border-t-transparent" />
                          )}
                        </button>
                      )
                    })}
                  </div>

                  {pendingLoader && (
                    <div className="space-y-1.5 rounded border border-border bg-bg/40 p-2">
                      <span className="text-[11px] font-medium text-muted">
                        {t('instanceSettings.loaderVersion')}
                      </span>
                      {loadingLoaderVersions ? (
                        <p className="text-[11px] text-subtle">
                          {t('create.loaderVersionLoading')}
                        </p>
                      ) : loaderVersions.length === 0 ? (
                        <p className="text-[11px] text-subtle">{t('create.loaderVersionEmpty')}</p>
                      ) : (
                        <FloatingSelect
                          value={loaderVersion}
                          options={loaderVersions.map((value) => ({ value, label: value }))}
                          onChange={setLoaderVersion}
                          placeholder={t('create.loaderVersion')}
                          ariaLabel={t('instanceSettings.loaderVersion')}
                          disabled={busy}
                        />
                      )}
                      <div className="flex justify-end gap-2 pt-0.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPendingLoader(null)
                            setLoaderVersions([])
                            setLoaderVersion('')
                          }}
                          disabled={busy}
                        >
                          {t('common.cancel')}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() =>
                            void applyLoader(pendingLoader, loaderVersion || undefined)
                          }
                          disabled={
                            busy ||
                            loadingLoaderVersions ||
                            loaderVersions.length === 0 ||
                            !loaderVersion
                          }
                        >
                          {busyLoader === pendingLoader ? (
                            <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
                          ) : (
                            <Download size={12} />
                          )}
                          {t('instanceSettings.installLoader')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <p className="rounded border border-border bg-bg/50 px-2.5 py-2 text-[10px] leading-relaxed text-subtle">
                {t('instanceSettings.loaderNote')}
              </p>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <p className="text-[10px] font-semibold uppercase tracking-wide text-subtle">{children}</p>
}

/** Кнопка удаления с подтверждением по повторному нажатию. */
function useArmedRemove(): [string | null, (value: string | null) => void] {
  const [armed, setArmed] = useState<string | null>(null)

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(null), 4000)
    return () => window.clearTimeout(timer)
  }, [armed])

  return [armed, setArmed]
}

function WorldsPanel({ instance }: { instance: Instance }) {
  const { t, language } = useI18n()
  const [worlds, setWorlds] = useState<InstanceWorld[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [armedRemove, setArmedRemove] = useArmedRemove()
  const [dragOver, setDragOver] = useState(false)
  const dragDepthRef = useRef(0)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const addMenuRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setWorlds(await ipc.instances.worlds(instance.id))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setLoading(false)
    }
  }, [instance.id, t])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!addMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!addMenuRef.current?.contains(event.target as Node)) setAddMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        setAddMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [addMenuOpen])

  const openFolder = async (): Promise<void> => {
    setBusy('folder')
    try {
      await ipc.instances.worldsOpenFolder(instance.id)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const remove = async (world: InstanceWorld): Promise<void> => {
    setBusy(world.folder)
    try {
      setWorlds(await ipc.instances.worldsRemove(instance.id, world.folder))
      setArmedRemove(null)
      notify.success(
        t('instanceSettings.worldRemovedTitle'),
        t('instanceSettings.worldRemovedDesc', { name: world.name }),
      )
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const notifyWorldsImported = (result: ImportWorldsResult): void => {
    if (result.imported.length > 0) {
      notify.success(
        t('instanceSettings.worldAddedTitle'),
        t('instanceSettings.worldAddedDesc', { count: result.imported.length }),
      )
    }
    if (result.failed && result.failed.length > 0) {
      notify.error(
        t('instanceSettings.worldAddFailedTitle'),
        t('instanceSettings.worldAddFailedDesc', {
          count: result.failed.length,
          reason: result.failed[0]?.reason ?? '',
        }),
      )
    }
  }

  const addWorlds = async (mode: 'archive' | 'folder'): Promise<void> => {
    setBusy('add')
    try {
      const paths =
        mode === 'archive'
          ? await ipc.instances.worldsPickArchives()
          : await ipc.instances.worldsPickFolders()
      if (paths.length === 0) return
      const result = await ipc.instances.worldsImport(instance.id, paths)
      setWorlds(result.worlds)
      setArmedRemove(null)
      notifyWorldsImported(result)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const importDroppedWorlds = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    setBusy('add')
    try {
      const paths = (
        await Promise.all(files.map((file) => ipc.instances.pathForFile(file).catch(() => '')))
      ).filter(Boolean)
      const classified = await ipc.instances.worldsClassify(paths)
      if (classified.worlds.length === 0) {
        notify.info(
          t('instanceSettings.worldDropNoneTitle'),
          t('instanceSettings.worldDropNoneDesc'),
        )
        return
      }
      const result = await ipc.instances.worldsImport(instance.id, classified.worlds)
      setWorlds(result.worlds)
      setArmedRemove(null)
      notifyWorldsImported(result)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const hasFiles = (event: ReactDragEvent<HTMLDivElement>): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files')

  const onDragEnter = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const onDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }

  const onDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const onDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setDragOver(false)
    void importDroppedWorlds(Array.from(event.dataTransfer.files))
  }

  return (
    <div
      className={cn(
        'relative flex min-h-full flex-col gap-2 rounded-md transition-shadow',
        dragOver && 'ring-2 ring-inset ring-control/60',
      )}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="space-y-2 rounded border border-border bg-bg/40 px-2.5 py-2">
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-fg">{t('instanceSettings.worldsTitle')}</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-subtle">
            {t('instanceSettings.worldsDesc')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div ref={addMenuRef} className="relative">
            <Button
              size="sm"
              variant="secondary"
              className="whitespace-nowrap"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen((value) => !value)}
              disabled={busy !== null}
            >
              <Plus size={12} />
              {t('instanceSettings.worldAdd')}
            </Button>
            {addMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full z-50 mt-1 w-44 rounded-md border border-border bg-elevated p-1 shadow-xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false)
                    void addWorlds('archive')
                  }}
                  className="focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] text-fg transition-colors hover:bg-fg/[0.07]"
                >
                  <span className="grid w-4 shrink-0 place-items-center text-muted">
                    <Package size={12} />
                  </span>
                  {t('instanceSettings.worldAddZip')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false)
                    void addWorlds('folder')
                  }}
                  className="focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] text-fg transition-colors hover:bg-fg/[0.07]"
                >
                  <span className="grid w-4 shrink-0 place-items-center text-muted">
                    <FolderPlus size={12} />
                  </span>
                  {t('instanceSettings.worldAddFolder')}
                </button>
              </div>
            )}
          </div>
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            onClick={() => void openFolder()}
            disabled={busy !== null}
          >
            <FolderOpen size={12} />
            {t('instanceSettings.openFolder')}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="flex items-center justify-center gap-2 py-8 text-[11px] text-muted">
          <Loader2 size={13} className="animate-spin" />
          {t('common.loading')}
        </p>
      ) : worlds.length === 0 ? (
        <p className="rounded border border-dashed border-border/70 px-3 py-6 text-center text-[11px] text-muted">
          {t('instanceSettings.worldsEmpty')}
        </p>
      ) : (
        <div className="max-h-[52vh] space-y-1.5 overflow-y-auto pr-1">
          {worlds.map((world) => {
            const armed = armedRemove === world.folder
            return (
              <div
                key={world.folder}
                className="flex items-center gap-2.5 rounded border border-border bg-card px-2.5 py-2"
              >
                <div className="grid h-8 w-8 shrink-0 place-items-center rounded border border-border bg-bg/50 text-accent-soft">
                  <Layers size={15} />
                </div>
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[11px] font-medium text-fg"
                    title={`${world.name} · ${world.folder}`}
                  >
                    {world.name}
                  </p>
                  <p className="mt-0.5 truncate text-[10px] text-subtle">
                    {world.lastPlayed
                      ? t('instanceSettings.worldLastPlayed', {
                          date: formatDate(world.lastPlayed, language),
                        })
                      : t('instanceSettings.worldNeverPlayed')}
                    {' · '}
                    {formatBytes(world.sizeBytes, language)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={armed ? 'danger' : 'ghost'}
                  disabled={busy === world.folder}
                  onClick={() => {
                    if (armed) void remove(world)
                    else setArmedRemove(world.folder)
                  }}
                >
                  <Trash2 size={12} />
                  {armed
                    ? t('instanceSettings.worldDeleteConfirm')
                    : t('instanceSettings.worldDelete')}
                </Button>
              </div>
            )
          })}
        </div>
      )}

      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-control bg-bg/85 px-4 text-center text-[11px] font-medium text-fg">
          {t('instanceSettings.worldDrop')}
        </div>
      )}
    </div>
  )
}

function ServersPanel({ instance }: { instance: Instance }) {
  const { t } = useI18n()
  const play = useLaunchStore((state) => state.play)
  const [servers, setServers] = useState<InstanceServer[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [hotkey, setHotkey] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [armedRemove, setArmedRemove] = useArmedRemove()
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const dragRef = useRef<{ pointerId: number; index: number; moved: boolean } | null>(null)
  const serversRef = useRef<InstanceServer[]>(servers)

  useEffect(() => {
    serversRef.current = servers
  }, [servers])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setServers(await ipc.instances.servers(instance.id))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setLoading(false)
    }
  }, [instance.id, t])

  useEffect(() => {
    void load()
  }, [load])

  const persist = async (
    next: InstanceServer[],
    success?: { title: string; desc: string },
  ): Promise<boolean> => {
    setBusy(true)
    try {
      setServers(await ipc.instances.serversSave(instance.id, next))
      if (success) notify.success(success.title, success.desc)
      return true
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
      return false
    } finally {
      setBusy(false)
    }
  }

  const openAdd = (): void => {
    setFormOpen(true)
    setEditIndex(null)
    setName('')
    setAddress('')
    setHotkey('')
    setFormError(null)
  }

  const openEdit = (server: InstanceServer, index: number): void => {
    setFormOpen(true)
    setEditIndex(index)
    setName(server.name)
    setAddress(server.ip)
    setHotkey(server.hotkey ?? '')
    setFormError(null)
  }

  const closeForm = (): void => {
    setFormOpen(false)
    setEditIndex(null)
    setFormError(null)
  }

  const submit = async (): Promise<void> => {
    const ip = address.trim()
    if (!ip) {
      setFormError(t('instanceSettings.serverInvalid'))
      return
    }

    const hotkeyValue = normalizeHotkey(hotkey)
    if (hotkeyValue) {
      const globalAction = HOTKEY_ACTIONS.find(
        (action) => useSettingsStore.getState().settings.hotkeys[action] === hotkeyValue,
      )
      if (globalAction) {
        setFormError(
          t('instanceSettings.serverHotkeyGlobalConflict', {
            hotkey: hotkeyValue,
            action: t(`settings.hotkey.${globalAction}`),
          }),
        )
        return
      }
      const duplicate = servers.find(
        (item, index) => index !== editIndex && normalizeHotkey(item.hotkey) === hotkeyValue,
      )
      if (duplicate) {
        setFormError(
          t('instanceSettings.serverHotkeyConflict', {
            hotkey: hotkeyValue,
            name: duplicate.name,
          }),
        )
        return
      }
    }

    const current = editIndex === null ? null : servers[editIndex]
    const entry: InstanceServer = {
      name: name.trim() || ip,
      ip,
      icon: current?.icon,
      hidden: current?.hidden,
      acceptTextures: current?.acceptTextures,
      hotkey: hotkeyValue || undefined,
    }
    const next =
      editIndex === null
        ? [...servers, entry]
        : servers.map((item, index) => (index === editIndex ? entry : item))
    const label = entry.name
    const saved = await persist(next, {
      title: t(
        editIndex === null
          ? 'instanceSettings.serverAddedTitle'
          : 'instanceSettings.serverSavedTitle',
      ),
      desc: t('instanceSettings.serverSavedDesc', { name: label }),
    })
    if (saved) closeForm()
  }

  const remove = async (server: InstanceServer): Promise<void> => {
    const saved = await persist(
      servers.filter((item) => item !== server),
      {
        title: t('instanceSettings.serverRemovedTitle'),
        desc: t('instanceSettings.serverRemovedDesc', { name: server.name }),
      },
    )
    if (saved) setArmedRemove(null)
  }

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>, index: number): void => {
    if (event.button !== 0 || busy) return
    const target = event.target as HTMLElement
    if (target.closest('button, a, input, textarea, select')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { pointerId: event.pointerId, index, moved: false }
    setDraggingIndex(index)
    setArmedRemove(null)
  }

  const onDragMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const under = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[data-server-index]')
    if (!under) return
    const targetIndex = Number(under.dataset.serverIndex)
    const fromIndex = drag.index
    if (!Number.isInteger(targetIndex) || targetIndex === fromIndex) return
    const current = serversRef.current
    if (
      fromIndex < 0 ||
      fromIndex >= current.length ||
      targetIndex < 0 ||
      targetIndex >= current.length
    ) {
      return
    }
    const next = [...current]
    const [item] = next.splice(fromIndex, 1)
    if (!item) return
    next.splice(targetIndex, 0, item)
    serversRef.current = next
    setServers(next)
    drag.index = targetIndex
    drag.moved = true
    setDraggingIndex(targetIndex)
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setDraggingIndex(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (drag.moved) {
      void persist(serversRef.current).then((saved) => {
        if (!saved) void load()
      })
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-3 rounded border border-border bg-bg/40 px-2.5 py-2">
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-fg">{t('instanceSettings.serversTitle')}</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-subtle">
            {t('instanceSettings.serversDesc')}
          </p>
        </div>
        <Button
          size="sm"
          variant={formOpen ? 'ghost' : 'secondary'}
          onClick={() => (formOpen ? closeForm() : openAdd())}
          disabled={busy}
        >
          <Plus size={12} />
          {t('instanceSettings.serverAdd')}
        </Button>
      </div>

      {formOpen && (
        <div className="space-y-2 rounded border border-border bg-card p-2.5">
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-muted">
                {t('instanceSettings.serverName')}
              </span>
              <TextInput
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setFormError(null)
                }}
                placeholder={t('instanceSettings.serverNamePlaceholder')}
                maxLength={64}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-muted">
                {t('instanceSettings.serverAddress')}
              </span>
              <TextInput
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value)
                  setFormError(null)
                }}
                placeholder={t('instanceSettings.serverAddressPlaceholder')}
                maxLength={255}
                autoFocus
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-muted">
                {t('instanceSettings.serverHotkey')}
              </p>
              <p className="mt-0.5 text-[10px] text-subtle">
                {t('instanceSettings.serverHotkeyDesc')}
              </p>
            </div>
            <HotkeyInput
              value={hotkey}
              onChange={(value) => {
                setHotkey(value)
                setFormError(null)
              }}
              ariaLabel={t('instanceSettings.serverHotkey')}
            />
          </div>
          {formError && <p className="text-[10px] text-danger">{formError}</p>}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={closeForm} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" variant="primary" onClick={() => void submit()} disabled={busy}>
              <Save size={12} />
              {editIndex === null
                ? t('instanceSettings.serverAdd')
                : t('instanceSettings.serverSave')}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="flex items-center justify-center gap-2 py-8 text-[11px] text-muted">
          <Loader2 size={13} className="animate-spin" />
          {t('common.loading')}
        </p>
      ) : servers.length === 0 ? (
        <p className="rounded border border-dashed border-border/70 px-3 py-6 text-center text-[11px] text-muted">
          {t('instanceSettings.serversEmpty')}
        </p>
      ) : (
        <div className="max-h-[52vh] space-y-1.5 overflow-y-auto pr-1">
          {servers.map((server, index) => {
            const armed = armedRemove === server.ip
            const dragging = draggingIndex === index
            return (
              <div
                key={`${server.ip}\u0000${server.name}`}
                data-server-index={index}
                onPointerDown={(event) => startDrag(event, index)}
                onPointerMove={onDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onDragStart={(event) => event.preventDefault()}
                className={cn(
                  'flex select-none items-center gap-2.5 rounded border px-2.5 py-2 transition-colors',
                  dragging
                    ? 'cursor-grabbing border-accent/70 bg-accent/10 opacity-80'
                    : 'cursor-grab border-border bg-card hover:border-muted/60',
                )}
              >
                {server.icon ? (
                  <img
                    src={
                      server.icon.startsWith('data:')
                        ? server.icon
                        : `data:image/png;base64,${server.icon}`
                    }
                    alt=""
                    className="h-8 w-8 shrink-0 rounded border border-border object-cover"
                    draggable={false}
                  />
                ) : (
                  <div className="grid h-8 w-8 shrink-0 place-items-center rounded border border-border bg-bg/50 text-accent-soft">
                    <Server size={15} />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[11px] font-medium text-fg" title={server.name}>
                    {server.name}
                  </p>
                  <p className="mt-0.5 truncate text-[10px] text-subtle" title={server.ip}>
                    {server.ip}
                  </p>
                </div>
                {server.hotkey && (
                  <span
                    className="shrink-0 rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent-soft"
                    title={t('instanceSettings.serverHotkeyAssigned', { hotkey: server.hotkey })}
                  >
                    {server.hotkey}
                  </span>
                )}
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton
                    label={t('instanceSettings.serverConnect')}
                    disabled={busy}
                    onClick={() => play(instance.id, { server: server.ip })}
                  >
                    <Play size={12} />
                  </IconButton>
                  <IconButton
                    label={t('instanceSettings.serverEdit')}
                    disabled={busy}
                    onClick={() => openEdit(server, index)}
                  >
                    <Pencil size={12} />
                  </IconButton>
                  <Button
                    size="sm"
                    variant={armed ? 'danger' : 'ghost'}
                    className="px-1.5"
                    disabled={busy}
                    onClick={() => {
                      if (armed) void remove(server)
                      else setArmedRemove(server.ip)
                    }}
                  >
                    <Trash2 size={12} />
                    {armed && t('instanceSettings.serverDeleteConfirm')}
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ScreenshotsPanel({ instance }: { instance: Instance }) {
  const { t, language } = useI18n()
  const [screenshots, setScreenshots] = useState<InstanceScreenshot[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [armedRemove, setArmedRemove] = useArmedRemove()

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setScreenshots(await ipc.instances.screenshots(instance.id))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setLoading(false)
    }
  }, [instance.id, t])

  useEffect(() => {
    void load()
  }, [load])

  const openFolder = async (): Promise<void> => {
    setBusy('folder')
    try {
      await ipc.instances.screenshotsOpenFolder(instance.id)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const open = async (shot: InstanceScreenshot): Promise<void> => {
    try {
      await ipc.instances.screenshotsOpen(instance.id, shot.name)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const copy = async (shot: InstanceScreenshot): Promise<void> => {
    try {
      await ipc.instances.screenshotsCopy(instance.id, shot.name)
      notify.success(
        t('instanceSettings.screenshotCopiedTitle'),
        t('instanceSettings.screenshotCopiedDesc'),
      )
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const remove = async (shot: InstanceScreenshot): Promise<void> => {
    setBusy(shot.name)
    try {
      setScreenshots(await ipc.instances.screenshotsRemove(instance.id, shot.name))
      setArmedRemove(null)
      notify.success(
        t('instanceSettings.screenshotRemovedTitle'),
        t('instanceSettings.screenshotRemovedDesc', { name: shot.name }),
      )
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-3 rounded border border-border bg-bg/40 px-2.5 py-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[11px] font-medium text-fg">
            <Camera size={12} className="text-accent-soft" />
            {t('instanceSettings.screenshotsTitle')}
          </p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-subtle">
            {t('instanceSettings.screenshotsDesc')}
          </p>
        </div>
        <div className="flex shrink-0 gap-1.5">
          <IconButton label={t('instanceSettings.refresh')} onClick={() => void load()}>
            <RefreshCw size={13} className={cn(loading && 'animate-spin')} />
          </IconButton>
          <Button size="sm" variant="secondary" onClick={() => void openFolder()}>
            <FolderOpen size={12} />
            {t('instanceSettings.openFolder')}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="flex items-center justify-center gap-2 py-8 text-[11px] text-muted">
          <Loader2 size={13} className="animate-spin" />
          {t('common.loading')}
        </p>
      ) : screenshots.length === 0 ? (
        <p className="rounded border border-dashed border-border/70 px-3 py-6 text-center text-[11px] text-muted">
          {t('instanceSettings.screenshotsEmpty')}
        </p>
      ) : (
        <div className="grid max-h-[52vh] grid-cols-3 gap-2 overflow-y-auto pr-1">
          {screenshots.map((shot) => {
            const armed = armedRemove === shot.name
            return (
              <div
                key={shot.name}
                className="group overflow-hidden rounded border border-border bg-card"
              >
                <button
                  type="button"
                  onClick={() => void open(shot)}
                  title={t('instanceSettings.screenshotOpen')}
                  className="focus-ring relative block aspect-video w-full overflow-hidden bg-bg/60"
                >
                  <img
                    src={shot.thumb}
                    alt={shot.name}
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                  <span className="absolute inset-0 grid place-items-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                    <ExternalLink size={15} className="text-white" />
                  </span>
                </button>
                <div className="space-y-1 px-2 py-1.5">
                  <p className="truncate text-[10px] font-medium text-fg" title={shot.name}>
                    {shot.name}
                  </p>
                  <p className="text-[9px] text-subtle">
                    {shot.width && shot.height ? `${shot.width} × ${shot.height} · ` : ''}
                    {formatBytes(shot.size, language)}
                  </p>
                  <div className="flex items-center justify-between gap-1 pt-0.5">
                    <div className="flex gap-0.5">
                      <IconButton
                        className="h-6 w-6"
                        label={t('instanceSettings.screenshotCopy')}
                        onClick={() => void copy(shot)}
                      >
                        <Copy size={11} />
                      </IconButton>
                      <IconButton
                        className="h-6 w-6"
                        label={t('instanceSettings.screenshotOpen')}
                        onClick={() => void open(shot)}
                      >
                        <ExternalLink size={11} />
                      </IconButton>
                    </div>
                    <Button
                      size="sm"
                      variant={armed ? 'danger' : 'ghost'}
                      className="h-6 px-1.5 text-[10px]"
                      disabled={busy === shot.name}
                      onClick={() => {
                        if (armed) void remove(shot)
                        else setArmedRemove(shot.name)
                      }}
                    >
                      <Trash2 size={11} />
                      {armed && t('instanceSettings.screenshotDeleteConfirm')}
                    </Button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function BuildIcon({ build }: { build: InstanceBuild }) {
  const [failed, setFailed] = useState(false)

  return (
    <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded border border-border bg-bg/60 text-accent-soft">
      {build.iconUrl && !failed ? (
        <img
          src={build.iconUrl}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <Layers size={15} />
      )}
    </span>
  )
}

/** Убирает верхнюю папку (.minecraft-категорию): её и так видно рядом. */
function cleanBuildFilePath(value: string): string {
  const parts = value.replaceAll('\\', '/').split('/').filter(Boolean)
  return parts.length > 1 ? parts.slice(1).join('/') : (parts[0] ?? value)
}

function BuildsPanel({
  instance,
  onChanged,
}: {
  instance: Instance
  onChanged?: () => void | Promise<void>
}) {
  const { t } = useI18n()
  const refresh = useInstancesStore((state) => state.refresh)
  const [builds, setBuilds] = useState<InstanceBuild[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [armedRemove, setArmedRemove] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setBuilds(await ipc.instances.buildsList(instance.id))
    } catch {
      setBuilds([])
    } finally {
      setLoading(false)
    }
  }, [instance.id])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!armedRemove) return
    const timer = window.setTimeout(() => setArmedRemove(null), 4000)
    return () => window.clearTimeout(timer)
  }, [armedRemove])

  const toggleBuild = async (build: InstanceBuild, enabled: boolean): Promise<void> => {
    setBusyId(build.id)
    try {
      setBuilds(await ipc.instances.buildsSetEnabled(instance.id, build.id, enabled))
      await refresh().catch(() => undefined)
      void onChanged?.()
      notify.success(
        enabled ? t('builds.enabledTitle') : t('builds.disabledTitle'),
        t(enabled ? 'builds.enabledDesc' : 'builds.disabledDesc', { name: build.name }),
      )
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusyId(null)
    }
  }

  const removeBuild = async (build: InstanceBuild): Promise<void> => {
    setBusyId(build.id)
    try {
      setBuilds(await ipc.instances.buildsRemove(instance.id, build.id))
      await refresh().catch(() => undefined)
      void onChanged?.()
      setArmedRemove(null)
      if (expanded === build.id) setExpanded(null)
      notify.success(t('builds.removedTitle'), t('builds.removedDesc', { name: build.name }))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    } finally {
      setBusyId(null)
    }
  }

  if (loading) {
    return (
      <p className="flex items-center justify-center gap-2 py-8 text-[11px] text-muted">
        <Loader2 size={13} className="animate-spin" />
        {t('common.loading')}
      </p>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2 rounded border border-border bg-bg/40 px-2.5 py-2">
        <Layers size={14} className="mt-0.5 shrink-0 text-accent-soft" />
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-fg">{t('builds.title')}</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-subtle">{t('builds.desc')}</p>
        </div>
      </div>

      {builds.length === 0 ? (
        <p className="rounded border border-dashed border-border/70 px-3 py-6 text-center text-[11px] text-muted">
          {t('builds.empty')}
        </p>
      ) : (
        <div className="max-h-[55vh] space-y-1.5 overflow-y-auto pr-1">
          {builds.map((build) => {
            const open = expanded === build.id
            const busy = busyId === build.id
            return (
              <div key={build.id} className="rounded border border-border bg-card">
                <div className="flex items-center gap-2 px-2.5 py-2">
                  <BuildIcon build={build} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] font-medium text-fg" title={build.name}>
                      {build.name}
                    </p>
                    <p className="mt-0.5 text-[10px] text-subtle">
                      {t('builds.fileCount', { count: build.files.length })}
                    </p>
                  </div>
                  <Switch
                    checked={build.enabled}
                    onCheckedChange={(value) => void toggleBuild(build, value)}
                    disabled={busy}
                    label={t('builds.toggle')}
                  />
                </div>

                <div className="flex gap-1.5 border-t border-border/70 px-2.5 py-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setExpanded(open ? null : build.id)}
                  >
                    <ChevronDown
                      size={12}
                      className={cn('transition-transform', open && 'rotate-180')}
                    />
                    {open ? t('builds.hide') : t('builds.details')}
                  </Button>
                  <Button
                    size="sm"
                    variant={armedRemove === build.id ? 'danger' : 'ghost'}
                    disabled={busy}
                    onClick={() =>
                      armedRemove === build.id ? void removeBuild(build) : setArmedRemove(build.id)
                    }
                  >
                    <Trash2 size={12} />
                    {armedRemove === build.id ? t('builds.confirmDelete') : t('builds.delete')}
                  </Button>
                </div>

                {open && (
                  <ul className="max-h-48 space-y-0.5 overflow-y-auto border-t border-border/70 px-2.5 py-2">
                    {build.files.map((file) => (
                      <li
                        key={file.path}
                        className="flex items-center gap-2 text-[10px] leading-relaxed"
                      >
                        <span className="min-w-0 flex-1 truncate text-fg" title={file.path}>
                          {cleanBuildFilePath(file.path)}
                        </span>
                        <span className="shrink-0 uppercase tracking-wide text-subtle">
                          {file.kind}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ContentFileIcon({ kind, icon }: { kind: ContentKind; icon?: string }) {
  const [failed, setFailed] = useState(false)

  if (icon && !failed) {
    return (
      <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded border border-border bg-bg/60 text-accent-soft">
        <img
          src={icon}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </span>
    )
  }

  return (
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded border border-border bg-bg/60 text-accent-soft">
      {kind === 'mod' ? (
        <Package size={15} />
      ) : kind === 'shader' ? (
        <Sparkles size={15} />
      ) : (
        <ImageIcon size={15} />
      )}
    </span>
  )
}

function ResourcesPanel({ instance }: { instance: Instance }) {
  const { t, language } = useI18n()
  const refresh = useInstancesStore((state) => state.refresh)
  const [kind, setKind] = useState<ResourceTab>('mod')
  const [listing, setListing] = useState<InstanceContentListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [query, setQuery] = useState('')
  const [shaderSupportError, setShaderSupportError] = useState<{
    instance: Instance
    reason?: string
  } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setListing(await ipc.instances.content(instance.id))
    } catch {
      setListing(null)
    } finally {
      setLoading(false)
    }
  }, [instance.id])

  useEffect(() => {
    void load()
  }, [load])

  // Поиск свой у каждой вкладки: при переключении не тащим запрос с собой.
  useEffect(() => {
    setQuery('')
  }, [kind])

  const addFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    setBusy(true)
    const importTask = createBuildTaskId()
    useBuildProgressStore.getState().enqueue([buildJobMeta(importTask, instance)])
    let jobFinished = false
    const finishJob = (error?: string): void => {
      if (jobFinished) return
      jobFinished = true
      useBuildProgressStore.getState().complete(importTask, error)
    }
    try {
      // Сначала проверяем, не сборка ли это: ZIP-сборка (CurseForge/Modrinth
      // или простой архив с mods/) распаковывается в .minecraft и сохраняется
      // в builds.json, а не копируется в выбранную папку ресурсов.
      const inspection = await ipc.instances
        .smartDropInspect(instance.id, files, importTask)
        .catch(() => null)
      if (inspection?.isBuild) {
        const build = await ipc.instances.smartDropImport(instance.id, files, false, [], importTask)
        finishJob()
        await load()
        await refresh().catch(() => undefined)
        notify.success(
          t('builds.importedTitle'),
          t('builds.importedDesc', { name: build.name, version: instance.name }),
        )
        return
      }
      finishJob()
      if (kind === 'builds') return
      const inspected = await ipc.instances.inspectDrops(instance.id, files)
      if (inspected.length === 0) {
        notify.info(t('drop.noneTitle'), t('drop.noneDesc'))
        return
      }

      let entries: ImportFileEntry[] = []
      let skipped = 0
      for (const file of inspected) {
        const targetKind: ContentKind = file.kind === 'unknown' ? kind : file.kind
        if (file.duplicate) {
          skipped += 1
          continue
        }
        entries.push({ path: file.path, kind: targetKind })
      }

      // Шейдеры не работают без Iris/OptiFine: ставим шейдерный мод
      // автоматически или показываем окно, если его нет для этой версии.
      if (entries.some((entry) => entry.kind === 'shader')) {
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
          entries = entries.filter((entry) => entry.kind !== 'shader')
        }
      }

      if (entries.length > 0) {
        const result = await ipc.instances.importFiles(instance.id, entries)
        notify.success(t('drop.addedTitle'), t('drop.addedDesc', { count: result.items.length }))
        await load()
        await refresh().catch(() => undefined)
      }
      if (skipped > 0) {
        notify.info(
          t('instanceSettings.resourcesSkippedTitle'),
          t('instanceSettings.resourcesSkippedDesc', { count: skipped }),
        )
      }
    } catch (cause) {
      // Отмена сборки пользователем — штатное завершение без уведомления.
      if (isBuildCancelledError(cause)) {
        finishJob()
        return
      }
      finishJob(describeError(cause, t))
      notify.error(t('drop.failed'), describeError(cause, t))
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const remove = async (fileName: string): Promise<void> => {
    if (kind === 'builds') return
    setBusy(true)
    try {
      setListing(await ipc.instances.removeContent(instance.id, kind, fileName))
      await refresh().catch(() => undefined)
      notify.success(t('instanceSettings.resourceRemovedTitle'), fileName)
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  const openFolder = async (): Promise<void> => {
    if (kind === 'builds') return
    try {
      await ipc.instances.openContentFolder(instance.id, kind)
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    }
  }

  const isBuilds = kind === 'builds'
  const files = isBuilds ? [] : (listing?.[kind] ?? [])
  // При поиске показываем сначала самые точные совпадения, но OptiFine
  // остаётся первым в списке модов, как и без поиска.
  const optifineFirst = (file: InstanceContentFile): number =>
    kind === 'mod' && /^optifine/i.test(file.name) ? 0 : 1
  const visibleFiles = query.trim()
    ? files
        .map((file) => ({ file, score: fuzzyScore(query, file.name) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => optifineFirst(a.file) - optifineFirst(b.file) || b.score - a.score)
        .map((item) => item.file)
    : files

  // Обычные файлы идут первыми, затем — файлы из сборок с подписью сборки.
  const plainFiles = visibleFiles.filter((file) => !file.buildId)
  const buildGroups: Array<{ id: string; name: string; files: InstanceContentFile[] }> = []
  const groupIndex = new Map<string, (typeof buildGroups)[number]>()
  for (const file of visibleFiles) {
    if (!file.buildId) continue
    let group = groupIndex.get(file.buildId)
    if (!group) {
      group = { id: file.buildId, name: file.buildName ?? '', files: [] }
      groupIndex.set(file.buildId, group)
      buildGroups.push(group)
    }
    group.files.push(file)
  }
  buildGroups.sort((a, b) => a.name.localeCompare(b.name))

  return (
    <>
      <div
        className={cn(
          'relative flex h-full min-h-0 flex-col gap-3 overflow-hidden rounded-md px-4 py-4 transition-shadow',
          dragging && 'ring-2 ring-inset ring-control/60',
        )}
        onDragEnter={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setDragging(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'copy'
          setDragging(true)
        }}
        onDragLeave={(event) => {
          const next = event.relatedTarget as Node | null
          if (!next || !event.currentTarget.contains(next)) setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setDragging(false)
          void addFiles(Array.from(event.dataTransfer.files))
        }}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <div className="flex gap-1 rounded border border-border bg-bg/40 p-1">
            {RESOURCE_TABS.map((item) => {
              const Icon = item.icon
              const active = kind === item.kind
              return (
                <button
                  key={item.kind}
                  type="button"
                  aria-selected={active}
                  onClick={() => setKind(item.kind)}
                  className={cn(
                    'focus-ring flex h-7 items-center gap-1.5 rounded px-2.5 text-[11px] font-medium transition-colors',
                    active
                      ? 'bg-control/15 text-fg'
                      : 'text-muted hover:bg-fg/[0.05] hover:text-fg',
                  )}
                >
                  <Icon size={12} />
                  {t(item.label)}
                </button>
              )
            })}
          </div>

          {kind !== 'builds' && (
            <div className="ml-auto flex items-center gap-1.5">
              <input
                ref={inputRef}
                type="file"
                multiple
                accept=".jar,.zip,.rar"
                className="hidden"
                onChange={(event) => void addFiles(Array.from(event.target.files ?? []))}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
              >
                <Plus size={12} />
                {t('instanceSettings.resourcesAdd')}
              </Button>
            </div>
          )}
        </div>

        {kind !== 'builds' && (
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search
                size={13}
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-subtle"
              />
              <TextInput
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('instanceSettings.resourcesSearch')}
                aria-label={t('instanceSettings.resourcesSearch')}
                className="!pl-7"
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0 whitespace-nowrap"
              disabled={busy}
              onClick={() => void openFolder()}
            >
              <FolderOpen size={12} />
              {t('instanceSettings.openFolder')}
            </Button>
          </div>
        )}

        {/* Ровно 5 строк ресурсов: 5×50px + 4 промежутка по 4px = 266px. */}
        <div className="min-h-0 max-h-[266px] flex-1 overflow-y-auto pr-1">
          {kind === 'builds' ? (
            <BuildsPanel instance={instance} onChanged={load} />
          ) : (
            <>
              {loading ? (
                <p className="py-6 text-center text-[11px] text-muted">{t('common.loading')}</p>
              ) : files.length === 0 ? (
                <p className="rounded border border-border/60 py-6 text-center text-[11px] text-muted">
                  {t('instanceSettings.resourcesEmpty')}
                </p>
              ) : visibleFiles.length === 0 ? (
                <p className="rounded border border-border/60 py-6 text-center text-[11px] text-muted">
                  {t('instanceSettings.resourcesNotFound')}
                </p>
              ) : (
                <div className="space-y-1">
                  {plainFiles.map((file) => (
                    <ResourceFileRow
                      key={file.name}
                      kind={kind as ContentKind}
                      file={file}
                      busy={busy}
                      language={language}
                      deleteLabel={t('instanceSettings.resourcesDelete')}
                      onRemove={remove}
                    />
                  ))}
                  {buildGroups.map((group) => (
                    <div key={group.id} className="space-y-1 pt-1">
                      <div className="flex items-center gap-2">
                        <span className="h-px flex-1 bg-border/70" />
                        <span className="flex shrink-0 items-center gap-1 text-[9px] font-medium uppercase tracking-wide text-subtle">
                          <Layers size={10} />
                          {t('instanceSettings.resourcesFromBuild', { name: group.name })}
                        </span>
                        <span className="h-px flex-1 bg-border/70" />
                      </div>
                      {group.files.map((file) => (
                        <ResourceFileRow
                          key={file.name}
                          kind={kind as ContentKind}
                          file={file}
                          busy={busy}
                          language={language}
                          deleteLabel={t('instanceSettings.resourcesDelete')}
                          onRemove={remove}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <ShaderSupportModal
        instance={shaderSupportError?.instance ?? null}
        reason={shaderSupportError?.reason}
        onClose={() => setShaderSupportError(null)}
      />
    </>
  )
}

function ResourceFileRow({
  kind,
  file,
  busy,
  language,
  deleteLabel,
  onRemove,
}: {
  kind: ContentKind
  file: InstanceContentFile
  busy: boolean
  language: Language
  deleteLabel: string
  onRemove: (fileName: string) => void
}) {
  return (
    <div className="flex items-center gap-2.5 rounded border border-border bg-card/60 px-2.5 py-2">
      <ContentFileIcon kind={kind} icon={file.icon} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[11px] font-medium text-fg" title={file.name}>
          {file.name}
        </p>
        <p className="text-[9px] text-subtle">{formatBytes(file.size, language)}</p>
      </div>
      <IconButton
        label={deleteLabel}
        disabled={busy}
        onClick={() => onRemove(file.name)}
        className="h-7 w-7 shrink-0 hover:bg-danger/10 hover:text-danger"
      >
        <Trash2 size={12} />
      </IconButton>
    </div>
  )
}
