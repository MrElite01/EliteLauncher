import { useEffect, useMemo, useState } from 'react'
import { Check, Search } from 'lucide-react'
import { isCustomIconKey } from '@shared/types/icon'
import { useI18n, type TranslationKey } from '../../i18n'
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
import { InstanceIcon } from '../instances/InstanceIcon'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'

const TABS = [
  { id: 'all', label: 'icon.tab.all' },
  { id: 'block', label: 'icon.tab.blocks' },
  { id: 'head', label: 'icon.tab.heads' },
  { id: 'custom', label: 'icon.tab.custom' },
] as const

type TabId = (typeof TABS)[number]['id']

const ALL_OPTIONS: IconOption[] = TEXTURE_ICON_OPTIONS

/**
 * Выбор значка, который получают новые версии. Это отдельная модалка от
 * выбора значка конкретной версии: здесь значение сохраняется в настройках.
 */
export function DefaultIconModal({
  open,
  value,
  onClose,
  onSelect,
}: {
  open: boolean
  value: string
  onClose: () => void
  onSelect: (key: string) => Promise<boolean>
}) {
  const { t, language } = useI18n()
  const customIcons = useCustomIconsStore((state) => state.icons)

  const [selected, setSelected] = useState<string>(DEFAULT_INSTANCE_ICON)
  const [tab, setTab] = useState<TabId>('all')
  const [saving, setSaving] = useState(false)
  const [query, setQuery] = useState('')
  const customIconsLoaded = useCustomIconsStore((state) => state.loaded)

  useEffect(() => {
    if (!open) return
    const normalized = normalizeInstanceIcon(value)
    setSelected(normalized)
    setTab('all')
    setSaving(false)
    setQuery('')
    void useCustomIconsStore.getState().load()
  }, [open, value])

  // Значение по умолчанию могло ссылаться на удалённый пользовательский значок:
  // после загрузки списка не оставляем «висячий» выбор и не сохраняем его снова.
  useEffect(() => {
    if (!open || !customIconsLoaded) return
    if (isCustomIconKey(selected) && !customIcons.some((icon) => icon.key === selected)) {
      setSelected(DEFAULT_INSTANCE_ICON)
    }
  }, [open, customIconsLoaded, customIcons, selected])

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
    // Если выбранный пользовательский значок успели удалить, сохраняем
    // встроенный значок по умолчанию, а не висячий ключ.
    const next =
      isCustomIconKey(selected) && !customIcons.some((icon) => icon.key === selected)
        ? DEFAULT_INSTANCE_ICON
        : selected
    setSelected(next)
    setSaving(true)
    try {
      if (await onSelect(next)) onClose()
    } finally {
      setSaving(false)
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
        onClick={() => setSelected(option.key)}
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
      open={open}
      title={t('settings.defaultIcon')}
      description={t('settings.defaultIconDesc')}
      onClose={onClose}
      width="max-w-lg"
      busy={saving}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => setSelected(DEFAULT_INSTANCE_ICON)}
            disabled={saving || selected === DEFAULT_INSTANCE_ICON}
          >
            {t('icon.reset')}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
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
            <p className="truncate text-[12px] font-medium text-fg">
              {t('settings.defaultIconCurrent')}
            </p>
            <p className="mt-0.5 truncate text-[10px] text-subtle">
              {t('icon.selected')}: {selectedLabel}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id)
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
                <button
                  key={icon.key}
                  type="button"
                  title={icon.name}
                  aria-label={icon.name}
                  aria-pressed={active}
                  onClick={() => setSelected(icon.key)}
                  className={cn(tileClass(active), 'w-full')}
                >
                  <InstanceIcon iconKey={icon.key} size={36} />
                  {active && (
                    <span className="absolute -right-1 -top-1 grid h-4 w-4 place-items-center rounded-full bg-control text-[9px] text-bg">
                      <Check size={10} />
                    </span>
                  )}
                </button>
              )
            })}
          {options.map(renderTile)}
        </div>

        {options.length === 0 && (!showCustom || visibleCustomIcons.length === 0) && (
          <p className="rounded border border-border bg-card px-2.5 py-2 text-center text-[10px] text-subtle">
            {t('icon.notFound')}
          </p>
        )}
      </div>
    </Modal>
  )
}
