import { useEffect, useRef, useState } from 'react'
import { Check, FolderOpen, Link2, Search } from 'lucide-react'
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
import { renderIconPng } from '../../lib/iconPng'
import { ipc } from '../../lib/ipc'
import { cn } from '../../lib/utils'
import { useAccountStore } from '../../store/account'
import { useCustomIconsStore } from '../../store/customIcons'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { SelectInput, TextInput } from '../ui/TextInput'
import { InstanceIcon } from './InstanceIcon'

const ICON_TABS = [
  { id: 'all', label: 'icon.tab.all' },
  { id: 'block', label: 'icon.tab.blocks' },
  { id: 'head', label: 'icon.tab.heads' },
  { id: 'custom', label: 'icon.tab.custom' },
] as const

type IconTabId = (typeof ICON_TABS)[number]['id']

const ALL_ICON_OPTIONS: IconOption[] = TEXTURE_ICON_OPTIONS

export function CreateShortcutModal() {
  const { t, language } = useI18n()
  const id = useUiStore((state) => state.shortcutInstanceId)
  const close = useUiStore((state) => state.closeShortcut)
  const instances = useInstancesStore((state) => state.instances)
  const accounts = useAccountStore((state) => state.accounts)
  const current = useAccountStore((state) => state.current)

  const instance = instances.find((item) => item.id === id) ?? null

  const [name, setName] = useState('')
  const [directory, setDirectory] = useState<string | null>(null)
  const [overrideAccount, setOverrideAccount] = useState(false)
  const [accountId, setAccountId] = useState('')
  const [server, setServer] = useState('')
  const [shortcutIcon, setShortcutIcon] = useState<string>(DEFAULT_INSTANCE_ICON)
  const [iconTab, setIconTab] = useState<IconTabId>('all')
  const [iconOpen, setIconOpen] = useState(false)
  const [iconQuery, setIconQuery] = useState('')
  const [choosingFolder, setChoosingFolder] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const initializedFor = useRef<string | null>(null)
  const iconPreviewRef = useRef<HTMLDivElement>(null)
  const customIcons = useCustomIconsStore((state) => state.icons)

  useEffect(() => {
    if (!instance) {
      initializedFor.current = null
      return
    }
    if (initializedFor.current === instance.id) return
    initializedFor.current = instance.id
    setName(instance.name)
    setDirectory(null)
    setOverrideAccount(false)
    setAccountId(current?.id ?? accounts[0]?.id ?? '')
    setServer('')
    const normalizedIcon = normalizeInstanceIcon(instance.iconKey)
    setShortcutIcon(normalizedIcon)
    setIconTab('all')
    setIconOpen(false)
    setIconQuery('')
    setError(null)
    setCreating(false)
    if (!useCustomIconsStore.getState().loaded) {
      void useCustomIconsStore.getState().load()
    }
  }, [instance, current, accounts])

  if (!instance) return null

  const baseIconOptions =
    iconTab === 'block'
      ? BLOCK_ICON_OPTIONS
      : iconTab === 'head'
        ? HEAD_ICON_OPTIONS
        : iconTab === 'custom'
          ? []
          : ALL_ICON_OPTIONS
  const iconNeedle = iconQuery.trim().toLowerCase()
  const iconOptions = baseIconOptions.filter((option) => {
    if (!iconNeedle) return true
    return (
      iconOptionLabel(option, language, t).toLowerCase().includes(iconNeedle) ||
      option.key.toLowerCase().includes(iconNeedle)
    )
  })
  const showCustomIcons = iconTab === 'all' || iconTab === 'custom'
  const visibleCustomIcons = iconNeedle
    ? customIcons.filter((icon) => icon.name.toLowerCase().includes(iconNeedle))
    : customIcons
  const selectedOption = ALL_ICON_OPTIONS.find((option) => option.key === shortcutIcon)
  const selectedCustom = isCustomIconKey(shortcutIcon)
    ? customIcons.find((icon) => icon.key === shortcutIcon)
    : undefined
  const selectedIconLabel = selectedCustom
    ? selectedCustom.name
    : selectedOption
      ? iconOptionLabel(selectedOption, language, t)
      : t('icon.grass')

  const chooseFolder = async (): Promise<void> => {
    setChoosingFolder(true)
    setError(null)
    try {
      const selected = await ipc.instances.chooseShortcutFolder()
      if (selected) setDirectory(selected)
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setChoosingFolder(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (!name.trim()) {
      setError(t('shortcut.nameRequired'))
      return
    }
    setCreating(true)
    setError(null)
    try {
      const iconElement = iconPreviewRef.current?.querySelector('svg, img') ?? null
      const iconDataUrl = await renderIconPng(shortcutIcon, iconElement)
      const target = await ipc.instances.createShortcut({
        instanceId: instance.id,
        name: name.trim(),
        directory: directory ?? undefined,
        accountId: overrideAccount && accountId ? accountId : undefined,
        server: server.trim() || undefined,
        iconDataUrl,
      })
      notify.success(t('shortcut.createdTitle'), t('shortcut.createdDesc', { path: target }))
      close()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setCreating(false)
    }
  }

  const renderIconTile = (key: string, label: string) => {
    const active = key === shortcutIcon
    return (
      <button
        key={key}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        onClick={() => {
          setShortcutIcon(key)
          setError(null)
        }}
        disabled={creating}
        className={cn(
          'focus-ring relative grid h-[54px] w-full place-items-center rounded border p-0.5 transition-colors disabled:opacity-60',
          active
            ? 'border-control bg-control/15'
            : 'border-border bg-card hover:border-muted/50 hover:bg-elevated',
        )}
      >
        <InstanceIcon iconKey={key} size={36} />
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
      title={t('shortcut.title')}
      description={t('shortcut.desc')}
      onClose={close}
      width="max-w-lg"
      busy={creating}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={creating}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={creating}>
            <Link2 size={13} />
            {creating ? t('shortcut.creating') : t('shortcut.create')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded border border-border bg-card p-2.5">
          <InstanceIcon size={52} iconKey={shortcutIcon} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-medium text-fg" title={instance.name}>
              {instance.name}
            </p>
            <p className="mt-0.5 text-[10px] text-subtle">
              {instance.loader === 'vanilla'
                ? `${t('loader.vanilla')} · Minecraft ${instance.mcVersion}`
                : `${instance.loader} · Minecraft ${instance.mcVersion}`}
            </p>
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-[11px] font-medium text-muted">{t('shortcut.saveTo')}</span>
          <div className="flex items-center gap-1.5">
            <div className="flex h-8 min-w-0 flex-1 items-center truncate rounded border border-border bg-bg/60 px-2.5 text-[11px] text-fg">
              {directory ? (
                <span className="truncate" title={directory}>
                  {directory}
                </span>
              ) : (
                t('shortcut.desktop')
              )}
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void chooseFolder()}
              disabled={creating || choosingFolder}
            >
              <FolderOpen size={12} />
              {choosingFolder ? t('shortcut.choosingFolder') : t('shortcut.chooseFolder')}
            </Button>
          </div>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-muted">{t('shortcut.name')}</span>
          <TextInput
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
            maxLength={80}
            disabled={creating}
          />
        </label>

        <div className="space-y-2 rounded border border-border bg-card p-2.5">
          <div className="flex items-center gap-2">
            <InstanceIcon iconKey={shortcutIcon} size={32} />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-fg">{t('shortcut.icon')}</p>
              <p className="mt-0.5 truncate text-[10px] text-subtle" title={selectedIconLabel}>
                {selectedIconLabel}
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0"
              onClick={() => setIconOpen((value) => !value)}
              disabled={creating}
            >
              {iconOpen ? t('shortcut.iconHide') : t('shortcut.iconChange')}
            </Button>
          </div>

          {iconOpen && (
            <div className="space-y-2 border-t border-border pt-2">
              <div className="flex flex-wrap gap-1.5">
                {ICON_TABS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={creating}
                    onClick={() => {
                      setIconTab(item.id)
                      setIconQuery('')
                    }}
                    className={cn(
                      'focus-ring rounded border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-60',
                      iconTab === item.id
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
                  value={iconQuery}
                  onChange={(event) => setIconQuery(event.target.value)}
                  placeholder={t('icon.search')}
                  aria-label={t('icon.search')}
                  className="!pl-7"
                  disabled={creating}
                />
              </div>

              <div className="grid max-h-[234px] auto-rows-[54px] grid-cols-8 gap-1.5 overflow-y-auto pr-1">
                {showCustomIcons &&
                  visibleCustomIcons.map((icon) => renderIconTile(icon.key, icon.name))}
                {iconOptions.map((option) =>
                  renderIconTile(option.key, iconOptionLabel(option, language, t)),
                )}
              </div>

              {iconOptions.length === 0 &&
                (!showCustomIcons || visibleCustomIcons.length === 0) && (
                  <p className="rounded border border-border bg-card px-2.5 py-2 text-center text-[10px] text-subtle">
                    {t('icon.notFound')}
                  </p>
                )}

              {iconTab === 'custom' && customIcons.length === 0 && (
                <p className="rounded border border-border bg-card px-2.5 py-2 text-center text-[10px] text-subtle">
                  {t('icon.customEmpty')}
                </p>
              )}

              <p className="text-[10px] leading-relaxed text-subtle">{t('shortcut.iconHint')}</p>
            </div>
          )}
        </div>

        <div className="space-y-2 rounded border border-border bg-card p-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-fg">
            <input
              type="checkbox"
              checked={overrideAccount}
              onChange={(event) => setOverrideAccount(event.target.checked)}
              disabled={creating}
              className="h-3.5 w-3.5 accent-[rgb(var(--control))]"
            />
            {t('shortcut.overrideAccount')}
          </label>
          <SelectInput
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            disabled={!overrideAccount || creating || accounts.length === 0}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </SelectInput>
        </div>

        <div className="space-y-1.5 rounded border border-border bg-card p-2.5">
          <p className="text-[11px] font-medium text-fg">{t('shortcut.serverSection')}</p>
          <TextInput
            value={server}
            onChange={(event) => {
              setServer(event.target.value)
              setError(null)
            }}
            placeholder={t('shortcut.serverPlaceholder')}
            disabled={creating}
          />
        </div>

        {error && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            {error}
          </p>
        )}

        <p className="text-[10px] leading-relaxed text-subtle">{t('shortcut.note')}</p>

        <div
          ref={iconPreviewRef}
          aria-hidden
          className="pointer-events-none fixed -left-[9999px] top-0 opacity-0"
        >
          <InstanceIcon iconKey={shortcutIcon} size={256} />
        </div>
      </div>
    </Modal>
  )
}
