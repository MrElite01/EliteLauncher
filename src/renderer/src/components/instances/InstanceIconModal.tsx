import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ImagePlus, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { isCustomIconKey } from '@shared/types/icon'
import { useI18n, type TranslationKey } from '../../i18n'
import { describeError } from '../../lib/errors'
import {
  BLOCK_ICON_OPTIONS,
  DEFAULT_INSTANCE_ICON,
  HEAD_ICON_OPTIONS,
  TEXTURE_ICON_OPTIONS,
  iconOptionLabel,
  normalizeInstanceIcon,
  type IconOption,
} from '../../lib/iconCatalog'
import { cn } from '../../lib/utils'
import { useCustomIconsStore } from '../../store/customIcons'
import { useInstancesStore } from '../../store/instances'
import { useSettingsStore } from '../../store/settings'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'
import { InstanceIcon } from './InstanceIcon'

const TABS = [
  { id: 'all', label: 'icon.tab.all' },
  { id: 'block', label: 'icon.tab.blocks' },
  { id: 'head', label: 'icon.tab.heads' },
  { id: 'custom', label: 'icon.tab.custom' },
] as const

type TabId = (typeof TABS)[number]['id']

const ALL_OPTIONS: IconOption[] = TEXTURE_ICON_OPTIONS

export function InstanceIconModal() {
  const { t, language } = useI18n()
  const id = useUiStore((state) => state.iconInstanceId)
  const close = useUiStore((state) => state.closeIcon)
  const instances = useInstancesStore((state) => state.instances)
  const updateInstance = useInstancesStore((state) => state.updateInstance)
  const refreshInstances = useInstancesStore((state) => state.refresh)
  const customIcons = useCustomIconsStore((state) => state.icons)
  const addCustomIcon = useCustomIconsStore((state) => state.add)
  const removeCustomIcon = useCustomIconsStore((state) => state.remove)

  const instance = instances.find((item) => item.id === id) ?? null
  const instanceId = instance?.id
  const instanceIcon = instance?.iconKey

  const [selected, setSelected] = useState<string>(DEFAULT_INSTANCE_ICON)
  const [tab, setTab] = useState<TabId>('all')
  const [saving, setSaving] = useState(false)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const confirmRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!instanceId) return
    const normalized = normalizeInstanceIcon(instanceIcon)
    setSelected(normalized)
    setTab('all')
    setConfirmKey(null)
    setError(null)
    setSaving(false)
    setQuery('')
    void useCustomIconsStore.getState().load()
  }, [instanceId, instanceIcon])

  useEffect(() => {
    if (!confirmKey) return
    confirmRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [confirmKey])

  const options = useMemo(() => {
    const source =
      tab === 'block'
        ? BLOCK_ICON_OPTIONS
        : tab === 'head'
          ? HEAD_ICON_OPTIONS
          : tab === 'all'
            ? ALL_OPTIONS
            : []
    const needle = query.trim().toLowerCase()
    if (!needle) return source
    return source.filter(
      (option) =>
        iconOptionLabel(option, language, t).toLowerCase().includes(needle) ||
        option.key.toLowerCase().includes(needle),
    )
  }, [tab, query, language, t])

  const showCustom = tab === 'all' || tab === 'custom'
  const visibleCustomIcons = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return customIcons
    return customIcons.filter((icon) => icon.name.toLowerCase().includes(needle))
  }, [customIcons, query])

  if (!instance) return null

  const selectedOption = ALL_OPTIONS.find((option) => option.key === selected)
  const selectedCustom = isCustomIconKey(selected)
    ? customIcons.find((icon) => icon.key === selected)
    : undefined
  const selectedLabel = selectedCustom
    ? selectedCustom.name
    : selectedOption
      ? iconOptionLabel(selectedOption, language, t)
      : t('icon.grass')

  const submit = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await updateInstance(instance.id, { iconKey: selected })
      close()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setSaving(false)
    }
  }

  const handleAdd = async (): Promise<void> => {
    setAdding(true)
    setError(null)
    try {
      const icon = await addCustomIcon()
      if (icon) {
        setSelected(icon.key)
        setTab('custom')
        setQuery('')
      }
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setAdding(false)
    }
  }

  const handleDelete = async (key: string): Promise<void> => {
    setDeleting(true)
    setError(null)
    try {
      await removeCustomIcon(key)
      if (selected === key) setSelected(DEFAULT_INSTANCE_ICON)
      // Если удалённый значок был выбран значком новых версий, сразу убираем
      // висячую ссылку и в локальном сторе настроек (main тоже её сбрасывает).
      const settingsState = useSettingsStore.getState()
      if (settingsState.settings.defaultInstanceIcon === key) {
        settingsState.applyRemote({
          ...settingsState.settings,
          defaultInstanceIcon: DEFAULT_INSTANCE_ICON,
        })
      }
      setConfirmKey(null)
      await refreshInstances()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setDeleting(false)
    }
  }

  const tileClass = (active: boolean): string =>
    cn(
      'focus-ring relative grid h-[54px] w-full place-items-center rounded border p-0.5 transition-colors',
      active
        ? 'border-control bg-control/15'
        : 'border-border bg-card hover:border-muted/50 hover:bg-elevated',
    )

  const renderTile = (option: IconOption) => {
    const active = option.key === selected
    const label = iconOptionLabel(option, language, t)
    return (
      <button
        key={option.key}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        onClick={() => {
          setSelected(option.key)
          setError(null)
        }}
        className={tileClass(active)}
      >
        <InstanceIcon iconKey={option.key} size={36} />
        {active && (
          <span className="absolute -right-1 -top-1 grid h-4 w-4 place-items-center rounded-full bg-control text-[9px] text-bg">
            <Check size={10} />
          </span>
        )}
      </button>
    )
  }

  return (
    <Modal
      open
      title={t('icon.title')}
      description={t('icon.desc')}
      onClose={close}
      width="max-w-lg"
      busy={saving}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => setSelected(DEFAULT_INSTANCE_ICON)}
            disabled={saving || selected === DEFAULT_INSTANCE_ICON}
          >
            <RotateCcw size={13} />
            {t('icon.reset')}
          </Button>
          <Button variant="ghost" onClick={close} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={saving}>
            <Check size={13} />
            {saving ? t('icon.saving') : t('icon.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded border border-border bg-card p-2.5">
          <InstanceIcon iconKey={selected} size={52} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-medium text-fg" title={instance.name}>
              {instance.name}
            </p>
            <p className="mt-0.5 truncate text-[10px] text-subtle">
              {t('icon.selected')}: {selectedLabel}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id)
                  setConfirmKey(null)
                  setQuery('')
                }}
                className={cn(
                  'focus-ring rounded border px-2.5 py-1 text-[11px] font-medium transition-colors',
                  tab === item.id
                    ? 'border-control bg-control/15 text-fg'
                    : 'border-border bg-card text-muted hover:border-muted/50 hover:text-fg',
                )}
              >
                {t(item.label as TranslationKey)}
              </button>
            ))}
          </div>

          {showCustom && (
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0"
              disabled={adding || saving}
              onClick={() => void handleAdd()}
            >
              <ImagePlus size={12} />
              {adding ? t('icon.adding') : t('icon.add')}
            </Button>
          )}
        </div>

        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle"
          />
          <TextInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('icon.search')}
            aria-label={t('icon.search')}
            className="!pl-7"
          />
        </div>

        {confirmKey && (
          <div
            ref={confirmRef}
            className="flex items-center justify-between gap-2 rounded border border-danger/30 bg-danger/10 px-2.5 py-2"
          >
            <p className="text-[10px] leading-snug text-danger">{t('icon.deleteConfirm')}</p>
            <div className="flex shrink-0 gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                disabled={deleting}
                onClick={() => setConfirmKey(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={deleting}
                onClick={() => void handleDelete(confirmKey)}
              >
                <Trash2 size={11} />
                {t('icon.deleteYes')}
              </Button>
            </div>
          </div>
        )}

        {tab === 'custom' && customIcons.length === 0 && (
          <p className="rounded border border-border bg-card px-2.5 py-2 text-center text-[10px] text-subtle">
            {t('icon.customEmpty')}
          </p>
        )}

        <div className="grid max-h-[294px] auto-rows-[54px] grid-cols-8 gap-1.5 overflow-y-auto pr-1">
          {showCustom &&
            visibleCustomIcons.map((icon) => {
              const active = icon.key === selected
              return (
                <div key={icon.key} className="relative">
                  <button
                    type="button"
                    title={icon.name}
                    aria-label={icon.name}
                    aria-pressed={active}
                    onClick={() => {
                      setSelected(icon.key)
                      setError(null)
                    }}
                    className={cn(tileClass(active), 'w-full')}
                  >
                    <InstanceIcon iconKey={icon.key} size={36} />
                    {active && (
                      <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full bg-control text-[9px] text-bg">
                        <Check size={10} />
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    title={t('icon.delete')}
                    aria-label={t('icon.delete')}
                    disabled={deleting}
                    onClick={() => {
                      setConfirmKey(icon.key)
                      setError(null)
                    }}
                    className="focus-ring absolute -right-1 -top-1 z-10 grid h-4 w-4 place-items-center rounded-full bg-danger text-white transition-transform hover:scale-110 disabled:pointer-events-none disabled:opacity-40"
                  >
                    <X size={10} />
                  </button>
                </div>
              )
            })}
          {options.map(renderTile)}
        </div>

        {options.length === 0 && (!showCustom || visibleCustomIcons.length === 0) && (
          <p className="rounded border border-border bg-card px-2.5 py-2 text-center text-[10px] text-subtle">
            {t('icon.notFound')}
          </p>
        )}

        {error && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
