import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, Download, Loader2, Package, Palette, Search, Sparkles } from 'lucide-react'
import {
  RESOURCE_KINDS,
  RESOURCE_SOURCES,
  type ResourceInstallSelection,
  type ResourceKind,
  type ResourceSearchHit,
  type ResourceSearchResponse,
  type ResourceSource,
  type ResourceVersion,
  type ShaderLoaderKind,
  type ShaderLoaderOption,
} from '@shared/types/modrinth'
import { useI18n, type Translate, type TranslationKey } from '../../i18n'
import { resourceVersionCompatibility, type CompatibilitySubject } from '../../lib/compatibility'
import { downloadByteText } from '../../lib/downloadProgress'
import { describeError } from '../../lib/errors'
import { formatDownloads } from '../../lib/format'
import { ipc } from '../../lib/ipc'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { resourceDownloadKey, useResourceDownloadsStore } from '../../store/resourceDownloads'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { SegmentedControl } from '../ui/SegmentedControl'
import { SelectInput, TextInput } from '../ui/TextInput'

/**
 * Библиотека ресурсов конкретной версии: моды, ресурспаки, шейдеры и сборки
 * из Modrinth и CurseForge. Ресурсы отмечаются галочками, для каждого можно
 * выбрать версию; установка идёт без дополнительных окон.
 */

interface PickedEntry {
  hit: ResourceSearchHit
  versions: ResourceVersion[]
  versionId: string
  loading: boolean
  error?: string
}

const KIND_LABEL: Record<ResourceKind, TranslationKey> = {
  mod: 'resources.kindMod',
  resourcepack: 'resources.kindResourcepack',
  shader: 'resources.kindShader',
  modpack: 'resources.kindModpack',
}

const SOURCE_LABEL: Record<ResourceSource, TranslationKey> = {
  modrinth: 'resources.sourceModrinth',
  curseforge: 'resources.sourceCurseforge',
}

const SHADER_LOADER_LABEL: Record<ShaderLoaderKind, string> = {
  iris: 'Iris',
  oculus: 'Oculus',
  optifine: 'OptiFine',
}

function resourceKey(hit: Pick<ResourceSearchHit, 'source' | 'projectId'>): string {
  return `${hit.source}:${hit.projectId}`
}

function KindIcon({ kind, size = 16 }: { kind: ResourceKind; size?: number }) {
  if (kind === 'resourcepack') return <Palette size={size} />
  if (kind === 'shader') return <Sparkles size={size} />
  if (kind === 'modpack') return <Boxes size={size} />
  return <Package size={size} />
}

export function ResourceLibraryModal({
  open,
  instanceId,
  onClose,
  onInstalled,
}: {
  open: boolean
  instanceId: string | null
  onClose: () => void
  onInstalled: () => void | Promise<void>
}) {
  const { t, language } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const instance = useMemo(
    () => instances.find((item) => item.id === instanceId) ?? null,
    [instances, instanceId],
  )

  const [source, setSource] = useState<ResourceSource>('modrinth')
  const [kind, setKind] = useState<ResourceKind>('mod')
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<ResourceSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, PickedEntry>>({})
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [installing, setInstalling] = useState(false)
  const [shaderLoaderPending, setShaderLoaderPending] = useState<ShaderLoaderKind | null>(null)
  const [shaderLoaderOptions, setShaderLoaderOptions] = useState<ShaderLoaderOption[] | null>(null)
  const downloadItems = useResourceDownloadsStore((state) => state.items)
  const requestId = useRef(0)

  const instanceDownloads = useMemo(
    () =>
      Object.values(downloadItems)
        .filter((item) => item.instanceId === instanceId)
        .sort((a, b) => a.updatedAt - b.updatedAt),
    [downloadItems, instanceId],
  )
  const progress = instanceDownloads[instanceDownloads.length - 1] ?? null
  const busy = installing || instanceDownloads.length > 0

  const loader = instance?.loader ?? 'vanilla'
  const mcVersion = instance?.mcVersion ?? ''

  const canSearch = Boolean(instance)
  // Ресурсы ищем строго под версию Minecraft и загрузчик этой версии:
  // для ресурспаков и шейдеров загрузчик не важен.
  const searchMcVersions = useMemo(() => (mcVersion ? [mcVersion] : []), [mcVersion])
  const searchLoaders = useMemo(
    () => ((kind === 'mod' || kind === 'modpack') && loader !== 'vanilla' ? [loader] : []),
    [kind, loader],
  )
  const subject = useMemo<CompatibilitySubject>(() => ({ loader, mcVersion }), [loader, mcVersion])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setResult(null)
    setError(null)
    setPicked({})
    setActiveKey(null)
  }, [open, instanceId])

  // Шейдерный мод уже установлен — список доступных для сборки не нужен.
  const obviousShaderLoaderInstalled = Boolean(
    instance?.optifineVersion ||
    (instance &&
      instance.loader !== 'vanilla' &&
      ((instance.modFiles ?? []).some((file) => /iris|oculus/i.test(file)) ||
        (instance.loader !== 'forge' &&
          (instance.modFiles ?? []).some((file) => /optifine/i.test(file))))),
  )

  // OptiFine, Oculus или Iris: предлагаем только то, что есть для версии и загрузчика.
  useEffect(() => {
    setShaderLoaderOptions(null)
    if (!open || !instanceId || !canSearch || kind !== 'shader' || obviousShaderLoaderInstalled) {
      return
    }
    let cancelled = false
    ipc.resources
      .shaderLoaderOptions(instanceId)
      .then((options) => {
        if (!cancelled) setShaderLoaderOptions(options)
      })
      .catch(() => {
        // Не смогли проверить наличие шейдерного мода: не показываем ложное «не найден».
        if (!cancelled) setShaderLoaderOptions(null)
      })
    return () => {
      cancelled = true
    }
  }, [open, instanceId, canSearch, kind, obviousShaderLoaderInstalled])

  useEffect(() => {
    if (!open || !canSearch) return
    const currentRequest = ++requestId.current
    const timer = window.setTimeout(
      () => {
        setLoading(true)
        setLoadingMore(false)
        setError(null)
        ipc.resources
          .search({
            source,
            kind,
            query,
            mcVersions: searchMcVersions,
            loaders: searchLoaders,
            language,
            limit: 30,
            offset: 0,
          })
          .then((data) => {
            if (requestId.current !== currentRequest) return
            setResult(data)
          })
          .catch((cause: unknown) => {
            if (requestId.current !== currentRequest) return
            setResult(null)
            setError(describeError(cause, t))
          })
          .finally(() => {
            if (requestId.current === currentRequest) setLoading(false)
          })
      },
      query.trim() ? 350 : 0,
    )

    return () => window.clearTimeout(timer)
  }, [
    open,
    canSearch,
    source,
    kind,
    query,
    language,
    mcVersion,
    loader,
    searchMcVersions,
    searchLoaders,
    t,
  ])

  useEffect(() => {
    if (!open || canSearch) return
    setResult(null)
    setError(null)
    setLoading(false)
  }, [open, canSearch])

  const hits = canSearch ? (result?.hits ?? []) : []
  const pickedEntries = useMemo(() => Object.values(picked), [picked])
  const pickedCount = pickedEntries.length
  const hasMore = Boolean(result && result.hits.length < result.totalHits)

  const entryReady = (entry: PickedEntry): boolean => {
    if (!entry.versionId) return false
    const version = entry.versions.find((item) => item.id === entry.versionId)
    return Boolean(
      version && resourceVersionCompatibility(version, subject, entry.hit.kind, t).compatible,
    )
  }

  const loadMore = async (): Promise<void> => {
    if (!result || loading || loadingMore || !hasMore || busy) return
    const currentRequest = requestId.current
    const offset = result.hits.length
    setLoadingMore(true)
    try {
      const data = await ipc.resources.search({
        source,
        kind,
        query,
        mcVersions: searchMcVersions,
        loaders: searchLoaders,
        language,
        limit: 30,
        offset,
      })
      if (requestId.current !== currentRequest) return
      setResult((prev) => {
        if (!prev) return data
        const seen = new Set(prev.hits.map((hit) => resourceKey(hit)))
        const extra = data.hits.filter((hit) => !seen.has(resourceKey(hit)))
        return { ...data, hits: [...prev.hits, ...extra], offset: prev.offset }
      })
    } catch (cause) {
      if (requestId.current !== currentRequest) return
      setError(describeError(cause, t))
    } finally {
      if (requestId.current === currentRequest) setLoadingMore(false)
    }
  }

  const loadVersions = useCallback(
    async (hit: ResourceSearchHit): Promise<void> => {
      const key = resourceKey(hit)
      setPicked((prev) => {
        if (prev[key]) return prev
        return {
          ...prev,
          [key]: { hit, versions: [], versionId: '', loading: true },
        }
      })

      try {
        const versionLoader =
          (hit.kind === 'mod' || hit.kind === 'modpack') && loader !== 'vanilla'
            ? loader
            : undefined
        const allVersions = await ipc.resources.versions({
          source: hit.source,
          projectId: hit.projectId,
          ...(mcVersion ? { mcVersion } : {}),
          ...(versionLoader ? { loader: versionLoader } : {}),
        })
        const compatibleVersions = allVersions.filter(
          (version) => resourceVersionCompatibility(version, subject, hit.kind, t).compatible,
        )
        setPicked((prev) => {
          const entry = prev[key]
          if (!entry) return prev
          const keep =
            entry.versionId && compatibleVersions.some((version) => version.id === entry.versionId)
          return {
            ...prev,
            [key]: {
              ...entry,
              versions: compatibleVersions,
              versionId: keep ? entry.versionId : chooseVersion(allVersions, subject, hit.kind, t),
              loading: false,
              error:
                compatibleVersions.length === 0
                  ? t(
                      allVersions.length === 0
                        ? 'resources.noVersions'
                        : 'resources.noCompatibleVersion',
                    )
                  : undefined,
            },
          }
        })
      } catch (cause) {
        setPicked((prev) => {
          const entry = prev[key]
          if (!entry) return prev
          return {
            ...prev,
            [key]: { ...entry, loading: false, error: describeError(cause, t) },
          }
        })
      }
    },
    [t, mcVersion, loader, subject],
  )

  const toggle = (hit: ResourceSearchHit): void => {
    if (busy) return
    const key = resourceKey(hit)
    if (picked[key]) {
      setPicked((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      if (activeKey === key) setActiveKey(null)
      return
    }
    setActiveKey(key)
    void loadVersions(hit)
  }

  const setEntryVersion = (key: string, versionId: string): void => {
    if (busy) return
    setPicked((prev) => {
      const entry = prev[key]
      if (!entry) return prev
      return { ...prev, [key]: { ...entry, versionId } }
    })
  }

  const removeEntry = (key: string): void => {
    if (busy) return
    setPicked((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    if (activeKey === key) setActiveKey(null)
  }

  const installSelected = async (): Promise<void> => {
    if (!instance || busy) return
    const instanceIdForDismiss = instance.id
    const selections: ResourceInstallSelection[] = pickedEntries
      .filter(entryReady)
      .map((entry) => ({
        source: entry.hit.source,
        kind: entry.hit.kind,
        projectId: entry.hit.projectId,
        title: entry.hit.title,
        versionId: entry.versionId,
        ...(entry.hit.iconUrl ? { iconUrl: entry.hit.iconUrl } : {}),
      }))
    if (selections.length === 0) return

    setInstalling(true)
    setError(null)
    try {
      const outcome = await ipc.resources.install(instanceIdForDismiss, selections)
      try {
        await onInstalled()
      } catch {
        // Ошибка обновления списка не должна превращать установку в ошибку.
      }
      if (outcome.installed.length === 0) {
        notify.info(
          t('resources.installSkipped'),
          outcome.skipped[0]?.reason ?? t('resources.installSkippedDesc'),
        )
      } else {
        notify.success(
          t('resources.installedTitle'),
          t('resources.installedDesc', {
            count: outcome.installed.length,
            skipped: outcome.skipped.length,
          }),
        )
        setPicked({})
        setActiveKey(null)
      }
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    } finally {
      const downloads = useResourceDownloadsStore.getState()
      for (const selection of selections) {
        downloads.dismiss(resourceDownloadKey(instanceIdForDismiss, selection.projectId))
      }
      setInstalling(false)
    }
  }

  if (!open) return null

  const active = activeKey ? (picked[activeKey] ?? null) : null
  const anyLoading = pickedEntries.some((entry) => entry.loading)
  const readyCount = pickedEntries.filter(entryReady).length
  const installDisabled = busy || anyLoading || readyCount === 0
  const progressBytes = progress ? downloadByteText(progress, language) : null

  // OptiFine-мод на Forge считаем загрузчиком, только если сборка для Forge
  // существует: сборка для NeoForge на Forge не запустится.
  const optifineOption = shaderLoaderOptions?.find((option) => option.loader === 'optifine')
  const optifineModInstalled = (instance?.modFiles ?? []).some((file) => /optifine/i.test(file))
  const optifineModUsable =
    optifineModInstalled && !(instance?.loader === 'forge' && optifineOption?.available === false)
  const shaderLoaderInstalled = Boolean(
    instance?.optifineVersion ||
    (instance &&
      instance.loader !== 'vanilla' &&
      ((instance.modFiles ?? []).some((file) => /iris|oculus/i.test(file)) || optifineModUsable)),
  )
  const availableLoaderOptions = (shaderLoaderOptions ?? []).filter((option) => option.available)
  const shaderLoaderMissing =
    kind === 'shader' &&
    Boolean(instance) &&
    !shaderLoaderInstalled &&
    shaderLoaderOptions !== null &&
    availableLoaderOptions.length === 0
  const optifineMissing =
    shaderLoaderMissing && (instance?.loader === 'vanilla' || instance?.loader === 'forge')
  const hasOptifineOption = availableLoaderOptions.some((option) => option.loader === 'optifine')
  const hasOculusOption = availableLoaderOptions.some((option) => option.loader === 'oculus')
  const shaderHint =
    kind !== 'shader' || !instance || shaderLoaderInstalled || shaderLoaderOptions === null
      ? null
      : availableLoaderOptions.length > 0
        ? hasOptifineOption && hasOculusOption
          ? t('resources.shaderAutoOptifineOculus')
          : hasOptifineOption
            ? t('resources.shaderAutoOptifine')
            : hasOculusOption
              ? t('resources.shaderAutoOculus')
              : t('resources.shaderAuto')
        : instance.loader === 'vanilla' || instance.loader === 'forge'
          ? t('resources.shaderOptifineMissing')
          : t('resources.shaderIrisMissing')

  const installShaderLoader = async (loader: ShaderLoaderKind): Promise<void> => {
    if (!instance || busy || shaderLoaderPending) return
    setShaderLoaderPending(loader)
    try {
      const result = await ipc.resources.ensureShaderLoader(instance.id, loader)
      if (result.ok) {
        notify.success(
          t('resources.shaderLoaderInstalled'),
          t('resources.shaderLoaderInstalledDesc'),
        )
        try {
          await onInstalled()
        } catch {
          // Ошибка обновления списка не должна считаться ошибкой установки.
        }
        return
      }
      notify.error(
        t('resources.installSkipped'),
        result.reason ?? t('resources.shaderLoaderFailed'),
      )
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    } finally {
      setShaderLoaderPending(null)
    }
  }

  return (
    <Modal
      open
      title={instance ? t('mods.libraryFor', { name: instance.name }) : t('mods.libraryTitle')}
      description={
        instance ? `${t(LOADER_LABELS[instance.loader])} · Minecraft ${instance.mcVersion}` : ''
      }
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <span className="mr-auto text-[10px] text-subtle">
            {pickedCount > 0 ? t('resources.selected', { count: pickedCount }) : ''}
          </span>
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            variant="primary"
            onClick={() => void installSelected()}
            disabled={installDisabled}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
            {busy
              ? t('resources.installing')
              : t('resources.installSelected', { count: readyCount })}
          </Button>
        </>
      }
    >
      {!instance ? (
        <p className="rounded border border-border px-3 py-6 text-center text-[11px] text-muted">
          {t('common.error')}
        </p>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              value={source}
              options={RESOURCE_SOURCES.map((value) => ({
                value,
                label: t(SOURCE_LABEL[value]),
                disabled: busy,
              }))}
              onChange={(value) => {
                if (busy) return
                setSource(value)
                setActiveKey(null)
              }}
              ariaLabel={t('resources.source')}
            />
            <SegmentedControl
              value={kind}
              options={RESOURCE_KINDS.map((value) => ({
                value,
                label: t(KIND_LABEL[value]),
                disabled: busy,
              }))}
              onChange={(value) => {
                if (busy) return
                setKind(value)
                setActiveKey(null)
                // Версии модов, ресурспаков и шейдеров несовместимы между
                // собой: не переносим выбранные ресурсы в другую вкладку.
                setPicked({})
              }}
              ariaLabel={t('resources.kind')}
            />
          </div>

          <div className="relative">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle"
            />
            <TextInput
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t(
                source === 'curseforge' ? 'resources.searchCurseforge' : 'resources.searchModrinth',
              )}
              className="!pl-8 !pr-8"
            />
            {loading && (
              <Loader2
                size={14}
                aria-hidden
                className="pointer-events-none absolute right-2.5 top-1/2 -mt-[7px] animate-spin text-control"
              />
            )}
          </div>

          {loader === 'vanilla' && (kind === 'mod' || kind === 'modpack') && (
            <p className="rounded border border-warning/35 bg-warning/[0.07] px-2.5 py-1.5 text-[10px] leading-relaxed text-warning">
              {t('resources.vanillaLoaderWarning')}
            </p>
          )}

          {shaderHint && (
            <div
              className={cn(
                'flex items-center gap-2 rounded border px-2.5 py-1.5 text-[10px] leading-relaxed',
                shaderLoaderMissing
                  ? 'border-warning/35 bg-warning/[0.07] text-warning'
                  : 'border-border bg-bg/40 text-subtle',
              )}
            >
              <span className={cn('min-w-0 flex-1', shaderLoaderMissing && 'space-y-0.5')}>
                <span className="block">{shaderHint}</span>
                {optifineMissing && (
                  <span className="block">{t('shader.optifineAlternativeHint')}</span>
                )}
              </span>
              {!shaderLoaderMissing &&
                availableLoaderOptions.map((option) => (
                  <Button
                    key={option.loader}
                    size="sm"
                    variant="secondary"
                    className="shrink-0"
                    disabled={shaderLoaderPending !== null || busy}
                    onClick={() => void installShaderLoader(option.loader)}
                  >
                    {shaderLoaderPending === option.loader ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : null}
                    {t('resources.shaderInstallLoader', {
                      name: SHADER_LOADER_LABEL[option.loader],
                    })}
                  </Button>
                ))}
            </div>
          )}

          {error && (
            <p className="rounded border border-danger/30 bg-danger/10 px-2.5 py-2 text-[11px] text-danger">
              {error}
            </p>
          )}

          {progress && (
            <div className="space-y-1 rounded border border-border bg-bg/40 px-2.5 py-1.5">
              <div className="flex items-baseline justify-between gap-2 text-[10px]">
                <span className="truncate text-muted" title={progress.detail ?? progress.title}>
                  {t('resources.installingFile', {
                    name: progress.title,
                    percent: Math.round(progress.percent),
                  })}
                </span>
                {progressBytes && (
                  <span className="shrink-0 text-subtle">
                    {progressBytes.total
                      ? t('resources.downloadedOf', {
                          downloaded: progressBytes.downloaded,
                          total: progressBytes.total,
                        })
                      : t('resources.downloadedOnly', {
                          downloaded: progressBytes.downloaded,
                        })}
                  </span>
                )}
              </div>
              <ProgressBar value={progress.percent} />
            </div>
          )}

          <div className="grid h-[min(52vh,420px)] min-h-[280px] grid-cols-[minmax(0,1fr)_210px] gap-2.5">
            <div className="flex min-h-0 flex-col overflow-hidden rounded border border-border bg-bg/30">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-2.5 py-1.5 text-[10px] text-subtle">
                <span>
                  {loading
                    ? t('common.loading')
                    : result
                      ? t('resources.found', { count: result.totalHits })
                      : ''}
                </span>
                {pickedCount > 0 && (
                  <button
                    type="button"
                    className="focus-ring rounded px-1 text-[10px] text-muted transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={busy}
                    onClick={() => {
                      if (busy) return
                      setPicked({})
                      setActiveKey(null)
                    }}
                  >
                    {t('resources.clear')}
                  </button>
                )}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                {!loading && canSearch && hits.length === 0 && (
                  <p className="py-8 text-center text-[11px] text-subtle">{t('resources.empty')}</p>
                )}

                <div className="space-y-1">
                  {hits.map((hit) => {
                    const key = resourceKey(hit)
                    const entry = picked[key]
                    const activeRow = activeKey === key
                    return (
                      <article
                        key={key}
                        role="button"
                        tabIndex={0}
                        onClick={() => toggle(hit)}
                        onKeyDown={(event) => {
                          if (event.target !== event.currentTarget) return
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            toggle(hit)
                          }
                        }}
                        className={cn(
                          'flex cursor-pointer gap-2 rounded border px-2 py-1.5 transition-colors',
                          activeRow
                            ? 'border-accent-border bg-accent/10'
                            : 'border-transparent hover:bg-fg/[0.04]',
                          entry && !activeRow && 'bg-accent/[0.05]',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(entry)}
                          onChange={() => toggle(hit)}
                          onClick={(event) => event.stopPropagation()}
                          aria-label={hit.title}
                          className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-control"
                          style={{ accentColor: 'rgb(var(--accent))' }}
                        />

                        <div className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded border border-border bg-bg/60">
                          <KindIcon kind={hit.kind} size={15} />
                          {hit.iconUrl && (
                            <img
                              src={hit.iconUrl}
                              alt=""
                              className="col-start-1 row-start-1 h-full w-full object-cover"
                              loading="lazy"
                              onError={(event) => {
                                event.currentTarget.style.display = 'none'
                              }}
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <h3
                              className="truncate text-[11px] font-semibold text-fg"
                              title={hit.title}
                            >
                              {hit.title}
                            </h3>
                            <span className="shrink-0 text-[9px] text-subtle">
                              {formatDownloads(hit.downloads, language)}
                            </span>
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[10px] leading-relaxed text-muted">
                            {hit.description}
                          </p>
                          <p className="mt-0.5 truncate text-[9px] text-subtle">
                            {t('mods.byAuthor', { author: hit.author })}
                            {entry && !entry.loading && entry.versions.length > 0
                              ? ` · ${t('resources.versionsCount', {
                                  count: entry.versions.length,
                                })}`
                              : ''}
                          </p>
                        </div>
                      </article>
                    )
                  })}
                </div>

                {hasMore && !loading && (
                  <div className="px-1 pb-1 pt-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="w-full text-[10px]"
                      disabled={loadingMore || installing || busy}
                      onClick={() => void loadMore()}
                    >
                      {loadingMore ? <Loader2 size={11} className="animate-spin" /> : null}
                      {loadingMore ? t('common.loading') : t('resources.loadMore')}
                    </Button>
                  </div>
                )}
              </div>
            </div>

            <aside className="flex min-h-0 flex-col overflow-hidden rounded border border-border bg-bg/30">
              {!active ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                  <KindIcon kind={kind} size={20} />
                  <p className="text-[10px] leading-relaxed text-subtle">
                    {t('resources.selectHint')}
                  </p>
                </div>
              ) : (
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
                  <div className="flex items-start gap-2">
                    <div className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded border border-border bg-bg/60">
                      <KindIcon kind={active.hit.kind} size={18} />
                      {active.hit.iconUrl && (
                        <img
                          src={active.hit.iconUrl}
                          alt=""
                          className="col-start-1 row-start-1 h-full w-full object-cover"
                          loading="lazy"
                          onError={(event) => {
                            event.currentTarget.style.display = 'none'
                          }}
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-[12px] font-semibold leading-tight text-fg">
                        {active.hit.title}
                      </h3>
                      <p className="mt-0.5 text-[9px] text-subtle">
                        {t(SOURCE_LABEL[active.hit.source])} · {t(KIND_LABEL[active.hit.kind])}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-subtle">
                    <span>{t('mods.byAuthor', { author: active.hit.author })}</span>
                    <span>
                      {t('mods.downloads', {
                        count: formatDownloads(active.hit.downloads, language),
                      })}
                    </span>
                  </div>

                  <p className="whitespace-pre-line text-[10px] leading-relaxed text-muted">
                    {active.hit.description || t('resources.noDescription')}
                  </p>

                  {active.hit.categories.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {active.hit.categories.slice(0, 6).map((category) => (
                        <span
                          key={category}
                          className="rounded border border-border bg-card px-1.5 py-0.5 text-[9px] text-subtle"
                        >
                          {category}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1 border-t border-border pt-2">
                    <span className="text-[10px] font-medium text-fg">
                      {t('resources.version')}
                    </span>
                    {active.loading ? (
                      <p className="flex items-center gap-1.5 text-[10px] text-subtle">
                        <Loader2 size={11} className="animate-spin" />
                        {t('resources.versionLoading')}
                      </p>
                    ) : active.error ? (
                      <p className="text-[10px] text-danger">{active.error}</p>
                    ) : (
                      <SelectInput
                        value={active.versionId}
                        onChange={(event) =>
                          setEntryVersion(resourceKey(active.hit), event.target.value)
                        }
                        disabled={busy}
                        aria-label={t('resources.version')}
                      >
                        {!active.versionId && (
                          <option value="">
                            {active.versions.length === 0
                              ? t('resources.noVersions')
                              : t('resources.noCompatibleVersion')}
                          </option>
                        )}
                        {active.versions.map((version) => (
                          <option key={version.id} value={version.id}>
                            {versionLabel(version)}
                          </option>
                        ))}
                      </SelectInput>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => removeEntry(resourceKey(active.hit))}
                    disabled={busy}
                    className="focus-ring w-full rounded border border-border px-2 py-1 text-[10px] text-muted transition-colors hover:border-danger/40 hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {t('resources.remove')}
                  </button>
                </div>
              )}
            </aside>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Самая новая совместимая версия ресурса. */
function chooseVersion(
  versions: ResourceVersion[],
  subject: CompatibilitySubject,
  kind: ResourceKind,
  t: Translate,
): string {
  return (
    [...versions]
      .filter((version) => resourceVersionCompatibility(version, subject, kind, t).compatible)
      .sort((a, b) => publishedTime(b) - publishedTime(a))[0]?.id ?? ''
  )
}

function publishedTime(version: ResourceVersion): number {
  const time = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
  return Number.isFinite(time) ? time : 0
}

function versionLabel(version: ResourceVersion): string {
  return version.name || version.versionNumber || version.id
}
