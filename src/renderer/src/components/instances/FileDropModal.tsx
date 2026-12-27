import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown, FileArchive, RotateCcw, Search, Trash2 } from 'lucide-react'
import type { Language } from '@shared/constants'
import type {
  ContentKind,
  ImportFileEntry,
  InspectedDropFile,
  Instance,
} from '@shared/types/instance'
import { useI18n } from '../../i18n'
import { dropFileLoaderCompatibility, type CompatibilityCheck } from '../../lib/compatibility'
import { describeError } from '../../lib/errors'
import { formatDropKindWord } from '../../lib/format'
import { cn } from '../../lib/utils'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { SelectInput, TextInput } from '../ui/TextInput'

export interface DropPrompt {
  instance: Instance
  files: InspectedDropFile[]
}

interface ListEntry {
  id: string
  title: string
  subtitle?: string
  /** Показывать кнопку «убрать из установки» / «вернуть». */
  toggle?: boolean
  /** Файл уже убран из установки. */
  removed?: boolean
}

interface ListModalState {
  title: string
  entries: ListEntry[]
}

const KIND_KEYS: Record<
  ContentKind,
  'drop.kind.mod' | 'drop.kind.shader' | 'drop.kind.resourcepack'
> = {
  mod: 'drop.kind.mod',
  shader: 'drop.kind.shader',
  resourcepack: 'drop.kind.resourcepack',
}

const FOLDERS: Record<ContentKind, string> = {
  mod: 'mods',
  shader: 'shaderpacks',
  resourcepack: 'resourcepacks',
}

function kindWord(kind: ContentKind | null, count: number, language: Language): string {
  return formatDropKindWord(kind ?? 'file', count, language)
}

export function FileDropModal({
  prompt,
  onClose,
  onInstall,
}: {
  prompt: DropPrompt | null
  onClose: () => void
  onInstall: (entries: ImportFileEntry[]) => Promise<void>
}) {
  const { t, language } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedKinds, setSelectedKinds] = useState<Record<string, ContentKind>>({})
  const [listModal, setListModal] = useState<ListModalState | null>(null)
  const [removed, setRemoved] = useState<Set<string>>(new Set())

  useEffect(() => {
    const initial: Record<string, ContentKind> = {}
    for (const file of prompt?.files ?? []) {
      if (file.kind === 'unknown') initial[file.path] = 'resourcepack'
    }
    setSelectedKinds(initial)
    setBusy(false)
    setError(null)
    setListModal(null)
    setRemoved(new Set())
  }, [prompt])

  const effectiveKind = (file: InspectedDropFile): ContentKind =>
    file.kind === 'unknown' ? (selectedKinds[file.path] ?? 'resourcepack') : file.kind

  // Убранные файлы не участвуют ни в проверке, ни в установке — источник
  // на диске при этом не трогаем.
  const activeFiles = useMemo(
    () => (prompt ? prompt.files.filter((file) => !removed.has(file.path)) : []),
    [prompt, removed],
  )

  // Неизвестные архивы не считаем несовместимыми: для них пользователь сам
  // выбирает папку установки в блоке «Неизвестные архивы». Дубликаты сюда не
  // попадают: они пропускаются до открытия окна. Проверяем только загрузчик
  // модов, чтобы несовпадение версии Minecraft не показывало предупреждение.
  const compatibility = useMemo(() => {
    const map = new Map<string, CompatibilityCheck>()
    if (!prompt) return map
    for (const file of activeFiles) {
      if (file.kind === 'unknown') continue
      if (file.inspectionError) {
        map.set(file.path, { compatible: false, reason: file.inspectionError })
        continue
      }
      map.set(file.path, dropFileLoaderCompatibility(file, prompt.instance, t))
    }
    return map
  }, [prompt, activeFiles, t])

  const primaryFiles = useMemo(
    () =>
      activeFiles.filter(
        (file) => file.kind === 'unknown' || compatibility.get(file.path)?.compatible !== false,
      ),
    [activeFiles, compatibility],
  )

  if (!prompt) return null

  const { instance } = prompt
  const files = activeFiles
  const removedFiles = prompt.files.filter((file) => removed.has(file.path))
  const incompatibleFiles = files.filter(
    (file) => file.kind !== 'unknown' && compatibility.get(file.path)?.compatible === false,
  )
  const hasUnknown = files.some((file) => file.kind === 'unknown')
  const uniqueKinds = new Set(files.map((file) => effectiveKind(file)))
  const commonKind =
    !hasUnknown && uniqueKinds.size === 1
      ? files[0]?.kind === 'unknown'
        ? null
        : (files[0]?.kind ?? null)
      : null
  const titleWord = kindWord(commonKind, files.length, language)
  const hasIncompatible = incompatibleFiles.length > 0

  const title = t('drop.batchTitle', {
    count: files.length,
    kind: titleWord,
    version: instance.name,
  })

  const primaryLabel = hasIncompatible ? t('drop.installCompatible') : t('drop.install')

  const warningReason = (file: InspectedDropFile): string | undefined => {
    if (file.kind === 'unknown') return undefined
    const check = compatibility.get(file.path)
    return check && !check.compatible ? check.reason : undefined
  }

  const makeEntry = (file: InspectedDropFile, forced = false): ImportFileEntry => {
    const reason = forced ? warningReason(file) : undefined
    return {
      path: file.path,
      kind: effectiveKind(file),
      ...(reason ? { forced: true, reason } : {}),
    }
  }

  const install = async (mode: 'primary' | 'all'): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const entries =
        mode === 'all'
          ? files.map((file) => makeEntry(file, true))
          : primaryFiles.map((file) => makeEntry(file))
      await onInstall(entries)
      // Окно закрывает или заменяет на следующее сам родитель после установки.
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  const fileEntries: ListEntry[] = files.map((file) => ({
    id: file.path,
    title: file.fileName,
    subtitle: t(KIND_KEYS[effectiveKind(file)]),
  }))

  const expand = (title: string, entries: ListEntry[]): void => {
    setListModal({ title, entries })
  }

  const toggleFile = (id: string): void => {
    setRemoved((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const unknownFiles = files.filter((file) => file.kind === 'unknown')
  const canInstall = primaryFiles.length > 0
  const showInstallAnyway = incompatibleFiles.length > 0

  return (
    <>
      <Modal
        open
        title={title}
        description={t('drop.destination', {
          folder: commonKind ? FOLDERS[commonKind] : 'mods / shaderpacks / resourcepacks',
        })}
        onClose={onClose}
        width="max-w-xl"
        busy={busy}
        footer={
          <>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            {showInstallAnyway && (
              <Button
                variant={canInstall ? 'secondary' : 'primary'}
                className="whitespace-nowrap"
                onClick={() => void install('all')}
                disabled={busy}
              >
                {t('drop.installAll')}
              </Button>
            )}
            <Button
              variant={canInstall ? 'primary' : 'secondary'}
              className="whitespace-nowrap"
              onClick={() => void install('primary')}
              disabled={busy || !canInstall}
              title={canInstall ? undefined : t('drop.noCompatibleFiles')}
            >
              <FileArchive size={13} />
              {primaryLabel}
            </Button>
          </>
        }
      >
        <div className="max-h-[65vh] space-y-2.5 overflow-y-auto pr-1">
          <SmartGroup
            title={t('drop.filesSummary', { count: files.length })}
            icon={<FileArchive size={16} />}
            tone="neutral"
            entries={fileEntries}
            onExpand={() => expand(t('drop.filesSummary', { count: files.length }), fileEntries)}
          />

          {removedFiles.length > 0 && (
            <SmartGroup
              title={t('drop.removedTitle', { count: removedFiles.length })}
              icon={<Trash2 size={14} />}
              tone="neutral"
              entries={removedFiles.map((file) => ({
                id: file.path,
                title: file.fileName,
                subtitle: t('drop.removedHint'),
                toggle: true,
                removed: true,
              }))}
              onToggle={toggleFile}
              onExpand={() =>
                expand(
                  t('drop.removedTitle', { count: removedFiles.length }),
                  removedFiles.map((file) => ({
                    id: file.path,
                    title: file.fileName,
                    subtitle: t('drop.removedHint'),
                    toggle: true,
                    removed: true,
                  })),
                )
              }
            />
          )}

          {unknownFiles.length > 0 && (
            <div className="rounded border border-border bg-card p-2.5">
              <p className="text-[11px] font-medium text-fg">{t('drop.unknownTitle')}</p>
              <p className="mt-0.5 text-[10px] text-subtle">{t('drop.unknownHint')}</p>
              <div className="mt-2 space-y-1.5">
                {unknownFiles.map((file) => (
                  <div key={file.path} className="flex items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate text-[10px] text-fg"
                      title={file.fileName}
                    >
                      {file.fileName}
                    </span>
                    <SelectInput
                      value={selectedKinds[file.path] ?? 'resourcepack'}
                      onChange={(event) =>
                        setSelectedKinds((current) => ({
                          ...current,
                          [file.path]: event.target.value as ContentKind,
                        }))
                      }
                      className="!w-40 text-[10px]"
                      aria-label={t('drop.chooseFolder')}
                    >
                      <option value="mod">{t('drop.installToMods')}</option>
                      <option value="resourcepack">{t('drop.installToPacks')}</option>
                    </SelectInput>
                  </div>
                ))}
              </div>
            </div>
          )}

          {files.length === 0 && removedFiles.length > 0 && (
            <p className="rounded border border-border bg-card px-2.5 py-2 text-[11px] leading-relaxed text-muted">
              {t('drop.allRemoved')}
            </p>
          )}

          {incompatibleFiles.length > 0 && (
            <SmartGroup
              title={t('drop.incompatibleTitle', { count: incompatibleFiles.length })}
              icon={<AlertTriangle size={14} />}
              tone="warning"
              entries={incompatibleFiles.map((file) => ({
                id: file.path,
                title: file.fileName,
                subtitle: compatibility.get(file.path)?.reason,
              }))}
              onExpand={() =>
                expand(
                  t('drop.incompatibleTitle', { count: incompatibleFiles.length }),
                  incompatibleFiles.map((file) => ({
                    id: file.path,
                    title: file.fileName,
                    subtitle: compatibility.get(file.path)?.reason,
                  })),
                )
              }
            />
          )}

          {!canInstall && showInstallAnyway && (
            <p className="rounded border border-warning/35 bg-warning/[0.07] px-2.5 py-2 text-[10px] leading-relaxed text-warning">
              {t('drop.noCompatibleHint')}
            </p>
          )}

          {error && (
            <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
              {error}
            </p>
          )}
        </div>
      </Modal>

      {listModal && (
        <ListModal
          state={listModal}
          removed={removed}
          onToggle={toggleFile}
          onClose={() => setListModal(null)}
        />
      )}
    </>
  )
}

function SmartGroup({
  title,
  icon,
  tone,
  entries,
  onExpand,
  onToggle,
}: {
  title: string
  icon: ReactNode
  tone: 'neutral' | 'warning'
  entries: ListEntry[]
  onExpand: () => void
  onToggle?: (id: string) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const expandable = entries.length > 10

  return (
    <div
      className={cn(
        'overflow-hidden rounded border',
        tone === 'warning' ? 'border-warning/35 bg-warning/[0.06]' : 'border-border bg-card',
      )}
    >
      <button
        type="button"
        aria-expanded={expandable ? undefined : open}
        onClick={() => {
          if (expandable) onExpand()
          else setOpen((value) => !value)
        }}
        className="focus-ring flex w-full items-center gap-2 px-2.5 py-2 text-left transition-colors hover:bg-fg/[0.04]"
      >
        <span className={cn('shrink-0', tone === 'warning' ? 'text-warning' : 'text-accent-soft')}>
          {icon}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 text-[11px] font-medium',
            tone === 'warning' ? 'text-warning' : 'text-fg',
          )}
        >
          {title}
        </span>
        <ChevronDown
          size={13}
          className={cn(
            'shrink-0 text-subtle transition-transform duration-150',
            !expandable && open && 'rotate-180',
          )}
        />
      </button>

      {!expandable && open && (
        <ul className="max-h-36 space-y-1 overflow-y-auto border-t border-border/70 px-2.5 py-2">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-1.5 text-[10px] leading-relaxed">
              <div className="min-w-0 flex-1">
                <p className="truncate text-fg" title={entry.title}>
                  {entry.title}
                </p>
                {entry.subtitle && <p className="text-subtle">{entry.subtitle}</p>}
              </div>
              {entry.toggle && onToggle && (
                <ToggleButton
                  removed={Boolean(entry.removed)}
                  title={entry.removed ? t('drop.restoreFile') : t('drop.removeFile')}
                  onClick={() => onToggle(entry.id)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ToggleButton({
  removed,
  title,
  onClick,
}: {
  removed: boolean
  title: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={cn(
        'focus-ring shrink-0 rounded p-1 transition-colors',
        removed
          ? 'text-subtle hover:bg-fg/[0.06] hover:text-fg'
          : 'text-danger/80 hover:bg-danger/10 hover:text-danger',
      )}
    >
      {removed ? <RotateCcw size={12} /> : <Trash2 size={12} />}
    </button>
  )
}

function ListModal({
  state,
  removed,
  onToggle,
  onClose,
}: {
  state: ListModalState
  removed: Set<string>
  onToggle: (id: string) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')

  useEffect(() => {
    setQuery('')
  }, [state])

  const filtered = state.entries.filter((entry) =>
    `${entry.title} ${entry.subtitle ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()),
  )

  return (
    <Modal
      open
      title={state.title}
      onClose={onClose}
      width="max-w-lg"
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="space-y-2">
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-subtle"
          />
          <TextInput
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('drop.searchPlaceholder')}
            className="!pl-7"
          />
        </div>
        <ul className="max-h-[50vh] space-y-1 overflow-y-auto pr-1">
          {filtered.map((entry) => {
            const isRemoved = removed.has(entry.id)
            return (
              <li
                key={entry.id}
                className="flex items-start gap-1.5 rounded border border-border/70 bg-card px-2.5 py-1.5 text-[10px] leading-relaxed"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-fg" title={entry.title}>
                    {entry.title}
                  </p>
                  {entry.subtitle && <p className="text-subtle">{entry.subtitle}</p>}
                </div>
                {entry.toggle && (
                  <ToggleButton
                    removed={isRemoved}
                    title={isRemoved ? t('drop.restoreFile') : t('drop.removeFile')}
                    onClick={() => onToggle(entry.id)}
                  />
                )}
              </li>
            )
          })}
          {filtered.length === 0 && (
            <li className="py-4 text-center text-[11px] text-subtle">{t('drop.listEmpty')}</li>
          )}
        </ul>
      </div>
    </Modal>
  )
}
