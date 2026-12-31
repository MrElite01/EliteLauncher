import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Check, ChevronDown, FileArchive, Plus, RefreshCw, Sparkles, Upload, X } from 'lucide-react'
import { INSTANCE_NAME_MAX_LENGTH, LANGUAGE_LOCALES, type Language } from '@shared/constants'
import {
  defaultInstanceName,
  LOADER_ORDER,
  type LoaderInstallProgress,
  type LoaderSupportInfo,
  type LoaderType,
} from '@shared/types/instance'
import type {
  MinecraftVersionCategory,
  MinecraftVersionList,
  MinecraftVersionSummary,
} from '@shared/types/minecraft'
import { useI18n, type TranslationKey } from '../../i18n'
import { describeError } from '../../lib/errors'
import { DEFAULT_INSTANCE_ICON, TEXTURE_ICON_OPTIONS } from '../../lib/iconCatalog'
import { ipc } from '../../lib/ipc'
import { isLoaderUnsupportedByVersion, LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { useSettingsStore } from '../../store/settings'
import { useUiStore } from '../../store/ui'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { FloatingSelect } from '../ui/FloatingSelect'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { SegmentedControl, type SegmentOption } from '../ui/SegmentedControl'
import { TextInput, inputClass } from '../ui/TextInput'

const RECOMMENDED = [
  { slug: 'sodium', name: 'Sodium' },
  { slug: 'lithium', name: 'Lithium' },
  { slug: 'krypton', name: 'Krypton' },
  { slug: 'ferrite-core', name: 'FerriteCore' },
]

const ADDITIONAL = [
  { slug: 'iris', name: 'Iris Shaders' },
  { slug: 'immediatelyfast', name: 'ImmediatelyFast' },
  { slug: 'entityculling', name: 'Entity Culling' },
]

const RECOMMENDED_SLUGS = RECOMMENDED.map((mod) => mod.slug)

const CATEGORIES: MinecraftVersionCategory[] = ['release', 'snapshot', 'old']

type CategoryFilter = MinecraftVersionCategory | 'all'

const CATEGORY_FILTERS: CategoryFilter[] = ['all', ...CATEGORIES]

const CATEGORY_LABELS: Record<CategoryFilter, TranslationKey> = {
  all: 'create.allVersions',
  release: 'create.releases',
  snapshot: 'create.snapshots',
  old: 'create.oldVersions',
}

const TYPE_LABELS: Record<MinecraftVersionCategory, TranslationKey> = {
  release: 'create.type.release',
  snapshot: 'create.type.snapshot',
  old: 'create.type.old',
}

const LOADER_STAGE_LABELS: Record<LoaderInstallProgress['stage'], TranslationKey> = {
  preparing: 'loader.stage.preparing',
  downloading: 'loader.stage.downloading',
  installing: 'loader.stage.installing',
  finalizing: 'loader.stage.finalizing',
}

type CreateMode = 'new' | 'import'

/** Встроенные значки, из которых выбирается случайный для новой версии. */
const RANDOM_ICON_KEYS = TEXTURE_ICON_OPTIONS.map((option) => option.key)

function randomIconKey(): string {
  return (
    RANDOM_ICON_KEYS[Math.floor(Math.random() * RANDOM_ICON_KEYS.length)] ?? DEFAULT_INSTANCE_ICON
  )
}

/** Последний полученный список версий: модалка открывается без ожидания IPC. */
let cachedVersions: MinecraftVersionList | null = null

export function CreateInstanceModal() {
  const { t, language } = useI18n()
  const open = useUiStore((state) => state.createOpen)
  const close = useUiStore((state) => state.closeCreate)
  const addInstance = useInstancesStore((state) => state.addInstance)
  const randomDefaultIcon = useSettingsStore((state) => state.settings.randomDefaultIcon)

  const [mode, setMode] = useState<CreateMode>('new')
  const [importPath, setImportPath] = useState('')
  const [importing, setImporting] = useState(false)
  const [importDrag, setImportDrag] = useState(false)
  const [importPicking, setImportPicking] = useState(false)

  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [version, setVersion] = useState('')
  const [versions, setVersions] = useState<MinecraftVersionSummary[]>(
    cachedVersions?.versions ?? [],
  )
  const [latestRelease, setLatestRelease] = useState(cachedVersions?.latest.release ?? '')
  const [versionsLoading, setVersionsLoading] = useState(!cachedVersions)
  const [versionsError, setVersionsError] = useState(false)
  const [versionsReload, setVersionsReload] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('release')
  const [loader, setLoader] = useState<LoaderType>('vanilla')
  const [loaderVersion, setLoaderVersion] = useState('')
  const [loaderVersions, setLoaderVersions] = useState<string[]>([])
  const [loaderSupport, setLoaderSupport] = useState<LoaderSupportInfo | null>(null)
  const [loadingVersions, setLoadingVersions] = useState(false)
  const [loaderProgress, setLoaderProgress] = useState<LoaderInstallProgress | null>(null)
  const [optimizationEnabled, setOptimizationEnabled] = useState(false)
  const [selectedMods, setSelectedMods] = useState<string[]>(RECOMMENDED_SLUGS)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setMode('new')
    setImportPath('')
    setImporting(false)
    setImportDrag(false)
    setImportPicking(false)
    setName('')
    setNameTouched(false)
    setVersion('')
    setVersions(cachedVersions?.versions ?? [])
    setLatestRelease(cachedVersions?.latest.release ?? '')
    setVersionsLoading(!cachedVersions)
    setVersionsError(false)
    setVersionsReload(0)
    setPickerOpen(false)
    setCategoryFilter('release')
    setLoader('vanilla')
    setLoaderVersion('')
    setLoaderVersions([])
    setLoaderSupport(null)
    setLoadingVersions(false)
    setLoaderProgress(null)
    setOptimizationEnabled(false)
    setSelectedMods(RECOMMENDED_SLUGS)
    setCreating(false)
    setError(null)
  }, [open])

  useEffect(() => {
    if (!open || mode !== 'new') return
    let active = true
    setVersionsLoading(!cachedVersions)
    setVersionsError(false)

    ipc.instances
      .minecraftVersions()
      .then((list) => {
        cachedVersions = list
        if (!active) return
        setVersions(list.versions)
        setLatestRelease(list.latest.release)
        setVersion((current) =>
          current && list.versions.some((item) => item.id === current)
            ? current
            : list.latest.release,
        )
      })
      .catch(() => {
        if (active && !cachedVersions) setVersionsError(true)
      })
      .finally(() => {
        if (active) setVersionsLoading(false)
      })

    return () => {
      active = false
    }
  }, [open, mode, versionsReload])

  // Название подставляется из версии и загрузчика, пока пользователь не изменил его вручную.
  // При смене загрузчика суффикс в названии обновляется или убирается.
  useEffect(() => {
    if (!open || !version || nameTouched) return
    setName(defaultInstanceName(version, loader))
  }, [open, version, loader, nameTouched])

  useEffect(() => {
    if (!open) return
    return ipc.instances.onLoaderProgress((progress) => {
      if (progress.taskId === 'create') setLoaderProgress(progress)
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    if (!version.trim()) {
      setLoaderSupport(null)
      return
    }

    let active = true
    setLoaderSupport(null)
    ipc.instances
      .loaderSupport(version.trim())
      .then((info) => {
        if (active) setLoaderSupport(info)
      })
      .catch(() => {
        if (active) setLoaderSupport(null)
      })

    return () => {
      active = false
    }
  }, [open, version])

  useEffect(() => {
    if (loader !== 'vanilla' && isLoaderUnsupportedByVersion(loader, version)) {
      setLoader('vanilla')
      setLoaderVersion('')
      setLoaderVersions([])
    }
  }, [loader, version])

  useEffect(() => {
    if (!loaderSupport || loaderSupport.mcVersion !== version) return
    if (loader !== 'vanilla' && loaderSupport.supported[loader] === false) {
      setLoader('vanilla')
      setLoaderVersion('')
      setLoaderVersions([])
    }
  }, [loaderSupport, version, loader])

  useEffect(() => {
    if (!open) return

    const unsupported =
      loader !== 'vanilla' &&
      (isLoaderUnsupportedByVersion(loader, version) ||
        (loaderSupport?.mcVersion === version && loaderSupport.supported[loader] === false))

    if (loader === 'vanilla' || !version.trim() || unsupported) {
      setLoaderVersions([])
      setLoaderVersion('')
      setLoadingVersions(false)
      return
    }

    let active = true
    setLoadingVersions(true)

    const timer = window.setTimeout(() => {
      ipc.instances
        .loaderVersions(loader, version.trim())
        .then((list) => {
          if (!active) return
          setLoaderVersions(list)
          setLoaderVersion(list[0] ?? '')
        })
        .catch(() => {
          if (!active) return
          setLoaderVersions([])
          setLoaderVersion('')
        })
        .finally(() => {
          if (active) setLoadingVersions(false)
        })
    }, 250)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [open, loader, version, loaderSupport])

  const selectedVersion = versions.find((item) => item.id === version) ?? null
  const isOptimizable = loader === 'fabric' || loader === 'quilt'

  const filteredVersions = useMemo(() => {
    if (categoryFilter === 'all') return versions
    return versions.filter((item) => item.category === categoryFilter)
  }, [versions, categoryFilter])

  const toggleOptimization = (checked: boolean): void => {
    setOptimizationEnabled(checked)
    if (checked && selectedMods.length === 0) setSelectedMods(RECOMMENDED_SLUGS)
  }

  const toggleMod = (slug: string): void => {
    setSelectedMods((current) =>
      current.includes(slug) ? current.filter((item) => item !== slug) : [...current, slug],
    )
  }

  const pickImportArchive = async (): Promise<void> => {
    setImportPicking(true)
    setError(null)
    try {
      const path = await ipc.instances.pickImportArchive()
      if (path) setImportPath(path)
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setImportPicking(false)
    }
  }

  const submitImport = async (): Promise<void> => {
    if (!importPath.trim()) {
      setError(t('create.importMissing'))
      return
    }
    setImporting(true)
    setError(null)
    try {
      const instance = await ipc.instances.importArchive(importPath.trim())
      await useInstancesStore.getState().refresh()
      useInstancesStore.getState().select(instance.id)
      notify.success(
        t('create.importSuccessTitle'),
        t('create.importSuccessDesc', { name: instance.name }),
      )
      close()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setImporting(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (mode === 'import') {
      await submitImport()
      return
    }
    if (!name.trim()) {
      setError(t('create.validationName'))
      return
    }
    if (name.trim().length > INSTANCE_NAME_MAX_LENGTH) {
      setError(t('create.validationNameLength'))
      return
    }
    if (!version.trim()) {
      setError(t('create.validationVersion'))
      return
    }
    if (loader !== 'vanilla' && !loaderVersion) {
      setError(t('create.validationLoaderVersion'))
      return
    }

    setCreating(true)
    setError(null)
    setLoaderProgress(null)
    try {
      const result = await addInstance({
        name: name.trim(),
        mcVersion: version.trim(),
        loader,
        loaderVersion: loader === 'vanilla' ? undefined : loaderVersion || undefined,
        optimizationMods: isOptimizable && optimizationEnabled ? selectedMods : [],
        iconKey: randomDefaultIcon ? randomIconKey() : undefined,
      })

      notify.success(
        t('create.successTitle'),
        t('create.successDesc', { name: result.instance.name }),
      )
      if (result.skippedMods.length > 0) {
        notify.info(
          t('create.skippedTitle'),
          t('create.skippedDesc', { mods: result.skippedMods.join(', ') }),
        )
      }
      close()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setCreating(false)
      setLoaderProgress(null)
    }
  }

  const loaderOptions: SegmentOption<LoaderType>[] = LOADER_ORDER.map((value) => {
    const unsupported =
      value !== 'vanilla' &&
      (isLoaderUnsupportedByVersion(value, version) ||
        (loaderSupport?.mcVersion === version && loaderSupport.supported[value] === false))

    return {
      value,
      label: t(LOADER_LABELS[value]),
      disabled: unsupported,
      title: unsupported ? t('create.loaderUnsupported') : undefined,
    }
  })

  return (
    <Modal
      open={open}
      title={t('create.title')}
      description={t('create.desc')}
      onClose={close}
      width="max-w-lg"
      busy={creating || importing}
      footer={
        mode === 'new' ? (
          <>
            <Button variant="ghost" onClick={close} disabled={creating}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form="create-instance-form"
              variant="primary"
              disabled={
                creating ||
                (loader !== 'vanilla' && (loadingVersions || loaderVersions.length === 0))
              }
            >
              <Plus size={13} />
              {creating ? t('create.creating') : t('create.submit')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={close} disabled={importing}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={() => void submitImport()}
              disabled={importing || importPicking || !importPath.trim()}
            >
              <Upload size={13} />
              {importing ? t('create.importing') : t('create.importSubmit')}
            </Button>
          </>
        )
      }
    >
      <div className="mb-3 flex gap-1 rounded border border-border bg-bg/40 p-1">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'new'}
          onClick={() => {
            setMode('new')
            setError(null)
          }}
          className={cn(
            'focus-ring flex h-8 flex-1 items-center justify-center gap-1.5 rounded text-[11px] font-medium transition-colors',
            mode === 'new'
              ? 'bg-control/15 text-fg'
              : 'text-muted hover:bg-fg/[0.05] hover:text-fg',
          )}
        >
          <Plus size={13} />
          {t('create.tabNew')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'import'}
          onClick={() => {
            setMode('import')
            setError(null)
          }}
          className={cn(
            'focus-ring flex h-8 flex-1 items-center justify-center gap-1.5 rounded text-[11px] font-medium transition-colors',
            mode === 'import'
              ? 'bg-control/15 text-fg'
              : 'text-muted hover:bg-fg/[0.05] hover:text-fg',
          )}
        >
          <FileArchive size={13} />
          {t('create.tabImport')}
        </button>
      </div>

      {mode === 'import' ? (
        <div className="space-y-2.5">
          <div
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.types).includes('Files')) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
                setImportDrag(true)
              }
            }}
            onDragLeave={(event) => {
              const next = event.relatedTarget as Node | null
              if (!next || !event.currentTarget.contains(next)) setImportDrag(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setImportDrag(false)
              const file = event.dataTransfer.files[0]
              if (!file) return
              if (!file.name.toLowerCase().endsWith('.zip')) {
                setError(t('create.importNotZip'))
                return
              }
              setError(null)
              void ipc.instances
                .pathForFile(file)
                .then((path) => setImportPath(path))
                .catch((cause) => setError(describeError(cause, t)))
            }}
            className={cn(
              'flex flex-col items-center justify-center gap-2 rounded border border-dashed px-4 py-7 text-center transition-colors',
              importDrag
                ? 'border-control bg-control/10'
                : 'border-border bg-bg/40 hover:border-muted/60',
            )}
          >
            <FileArchive size={26} className="text-subtle" />
            <p className="text-[11px] font-medium text-fg">{t('create.importDrop')}</p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void pickImportArchive()}
              disabled={importing || importPicking}
            >
              <Upload size={12} />
              {importPicking ? t('create.importPicking') : t('create.importChoose')}
            </Button>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-muted">{t('create.importFile')}</span>
            <div className="flex items-center gap-1.5">
              <TextInput
                value={importPath}
                readOnly
                placeholder={t('create.importFilePlaceholder')}
                aria-label={t('create.importFile')}
                title={importPath}
              />
              {importPath && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setImportPath('')}
                  disabled={importing}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
          </label>

          <p className="text-[10px] leading-relaxed text-subtle">{t('create.importNote')}</p>
        </div>
      ) : (
        <form
          id="create-instance-form"
          onSubmit={(event) => void submit(event)}
          className="space-y-3"
        >
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-muted">{t('create.name')}</span>
            <TextInput
              autoFocus
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setNameTouched(true)
                setError(null)
              }}
              placeholder={t('create.namePlaceholder')}
              maxLength={INSTANCE_NAME_MAX_LENGTH}
              disabled={creating}
            />
          </label>

          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted">{t('create.version')}</span>
            <button
              type="button"
              onClick={() => setPickerOpen((value) => !value)}
              disabled={creating}
              aria-expanded={pickerOpen}
              className={cn(
                inputClass,
                'flex items-center justify-between gap-2 text-left',
                creating && 'cursor-not-allowed opacity-60',
              )}
            >
              <span className={cn('min-w-0 truncate', version ? 'text-fg' : 'text-subtle')}>
                {versionsLoading
                  ? t('create.versionLoading')
                  : version || t('create.versionPlaceholder')}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {selectedVersion && (
                  <Badge tone="muted">{t(TYPE_LABELS[selectedVersion.category])}</Badge>
                )}
                <ChevronDown
                  size={13}
                  className={cn('text-subtle transition-transform', pickerOpen && 'rotate-180')}
                />
              </span>
            </button>

            {versionsError && (
              <button
                type="button"
                onClick={() => setVersionsReload((value) => value + 1)}
                className="flex items-center gap-1 text-[10px] text-danger hover:underline"
              >
                <RefreshCw size={10} />
                {t('create.versionLoadError')} · {t('common.retry')}
              </button>
            )}

            {pickerOpen && (
              <div className="rounded border border-border bg-card p-2">
                <div className="flex flex-wrap gap-1.5">
                  {CATEGORY_FILTERS.map((category) => {
                    const active = categoryFilter === category
                    return (
                      <button
                        key={category}
                        type="button"
                        aria-pressed={active}
                        data-category={category}
                        onClick={() => setCategoryFilter(category)}
                        className={cn(
                          'rounded-full border px-2.5 py-1 text-[10px] font-medium transition-colors',
                          active
                            ? 'border-control/70 bg-control/15 text-fg'
                            : 'border-border bg-bg/40 text-muted hover:border-muted/50 hover:text-fg',
                        )}
                      >
                        {t(CATEGORY_LABELS[category])}
                      </button>
                    )
                  })}
                </div>
                <p className="mt-1.5 text-[9px] leading-relaxed text-subtle">
                  {t('create.versionFilterHint')}
                </p>

                <div className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-1">
                  {versionsLoading ? (
                    <p className="py-5 text-center text-[10px] text-subtle">
                      {t('create.versionLoading')}
                    </p>
                  ) : versionsError ? (
                    <div className="space-y-2 py-4 text-center">
                      <p className="text-[10px] text-danger">{t('create.versionLoadError')}</p>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setVersionsReload((value) => value + 1)}
                      >
                        <RefreshCw size={11} />
                        {t('common.retry')}
                      </Button>
                    </div>
                  ) : filteredVersions.length === 0 ? (
                    <p className="py-5 text-center text-[10px] text-subtle">
                      {t('create.versionEmpty')}
                    </p>
                  ) : (
                    filteredVersions.map((item) => {
                      const selected = item.id === version
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-version-id={item.id}
                          data-version-category={item.category}
                          onClick={() => {
                            setVersion(item.id)
                            setPickerOpen(false)
                            setError(null)
                          }}
                          className={cn(
                            'focus-ring flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left transition-colors',
                            selected
                              ? 'border-control/60 bg-control/10'
                              : 'border-transparent bg-bg/40 hover:border-border hover:bg-fg/[0.04]',
                          )}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate font-mono text-[11px] text-fg">
                                {item.id}
                              </span>
                              {item.id === latestRelease && (
                                <Badge tone="success">{t('create.versionLatest')}</Badge>
                              )}
                            </span>
                            <span className="mt-0.5 block text-[9px] text-subtle">
                              {t(TYPE_LABELS[item.category])}
                              {item.releaseTime
                                ? ` · ${formatVersionDate(item.releaseTime, language)}`
                                : ''}
                            </span>
                          </span>
                          {selected && <Check size={13} className="shrink-0 text-accent-soft" />}
                        </button>
                      )
                    })
                  )}
                </div>
                <p className="mt-1.5 text-right text-[9px] text-subtle">
                  {t('create.versionCount', { count: filteredVersions.length })}
                </p>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted">{t('create.loader')}</span>
            <SegmentedControl
              value={loader}
              options={loaderOptions}
              onChange={setLoader}
              ariaLabel={t('create.loader')}
              className="w-full justify-between"
            />
          </div>

          {loader !== 'vanilla' && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-muted">
                {t('create.loaderVersion')}
              </span>
              <FloatingSelect
                value={loaderVersion}
                options={loaderVersions.map((value) => ({
                  value,
                  label: `${t(LOADER_LABELS[loader])} ${value}`,
                }))}
                onChange={setLoaderVersion}
                disabled={creating || loadingVersions || loaderVersions.length === 0}
                placeholder={
                  loadingVersions
                    ? t('create.loaderVersionLoading')
                    : t('create.loaderVersionEmpty')
                }
                ariaLabel={t('create.loaderVersion')}
              />
            </label>
          )}

          {creating && loader !== 'vanilla' && (
            <div className="space-y-1.5 rounded border border-border bg-card p-2.5">
              <ProgressBar value={loaderProgress?.percent ?? 2} />
              <p className="text-[10px] text-muted">
                {t(LOADER_STAGE_LABELS[loaderProgress?.stage ?? 'preparing'])}
                {loaderProgress ? ` · ${loaderProgress.percent}%` : ''}
              </p>
              {loaderProgress?.detail && (
                <p className="truncate text-[9px] text-subtle" title={loaderProgress.detail}>
                  {loaderProgress.detail}
                </p>
              )}
            </div>
          )}

          {isOptimizable && (
            <div className="overflow-hidden rounded border border-border bg-card">
              <div
                role="checkbox"
                aria-checked={optimizationEnabled}
                aria-label={t('create.optimization')}
                tabIndex={0}
                onClick={() => {
                  if (!creating) toggleOptimization(!optimizationEnabled)
                }}
                onKeyDown={(event) => {
                  if ((event.key === ' ' || event.key === 'Enter') && !creating) {
                    event.preventDefault()
                    toggleOptimization(!optimizationEnabled)
                  }
                }}
                className="flex cursor-pointer items-start gap-2 px-2.5 py-2"
              >
                <span
                  className={cn(
                    'mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
                    optimizationEnabled
                      ? 'border-control bg-control text-white'
                      : 'border-border bg-bg/60',
                    creating && 'opacity-50',
                  )}
                >
                  {optimizationEnabled && <Check size={10} strokeWidth={3} />}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-[11px] font-medium text-fg">
                    <Sparkles size={12} className="text-accent-soft" />
                    {t('create.optimization')}
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-subtle">
                    {t('create.optimizationDesc')}
                  </span>
                </span>
                <ChevronDown
                  size={13}
                  className={cn(
                    'ml-auto mt-0.5 shrink-0 text-subtle transition-transform',
                    optimizationEnabled && 'rotate-180',
                  )}
                />
              </div>

              {optimizationEnabled && (
                <div className="space-y-2 border-t border-border px-2.5 py-2">
                  <ModGroup
                    title={t('create.recommended')}
                    mods={RECOMMENDED}
                    selected={selectedMods}
                    onToggle={toggleMod}
                    disabled={creating}
                  />
                  <ModGroup
                    title={t('create.additional')}
                    mods={ADDITIONAL}
                    selected={selectedMods}
                    onToggle={toggleMod}
                    disabled={creating}
                  />
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {error && (
        <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
          {error}
        </p>
      )}
    </Modal>
  )
}

function formatVersionDate(value: string, language: Language): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(LANGUAGE_LOCALES[language], {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date)
}

function ModGroup({
  title,
  mods,
  selected,
  onToggle,
  disabled,
}: {
  title: string
  mods: { slug: string; name: string }[]
  selected: string[]
  onToggle: (slug: string) => void
  disabled: boolean
}) {
  return (
    <div>
      <p className="mb-1 text-[10px] uppercase tracking-wide text-subtle">{title}</p>
      <div className="grid grid-cols-2 gap-1">
        {mods.map((mod) => {
          const checked = selected.includes(mod.slug)
          return (
            <button
              key={mod.slug}
              type="button"
              role="checkbox"
              aria-checked={checked}
              disabled={disabled}
              onClick={() => onToggle(mod.slug)}
              className={cn(
                'flex items-center gap-1.5 rounded border px-1.5 py-1 text-left text-[10px] transition-colors',
                checked
                  ? 'border-control/70 bg-control/15 text-fg'
                  : 'border-border/70 bg-bg/40 text-muted hover:border-muted/60 hover:text-fg',
                disabled && 'pointer-events-none opacity-50',
              )}
            >
              <span
                className={cn(
                  'grid h-3 w-3 shrink-0 place-items-center rounded-[2px] border transition-colors',
                  checked ? 'border-control bg-control text-white' : 'border-border bg-transparent',
                )}
              >
                {checked && <Check size={8} strokeWidth={3} />}
              </span>
              <span className="truncate">{mod.name}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
