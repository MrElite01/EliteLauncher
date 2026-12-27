import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Coffee,
  Copy,
  FolderCog,
  FolderOpen,
  Gamepad2,
  Globe,
  Image as ImageIcon,
  Info,
  Keyboard,
  Monitor,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { LANGUAGES, LANGUAGE_NATIVE_NAMES, type Language } from '@shared/constants'
import {
  DEFAULT_HOTKEYS,
  HOTKEY_ACTIONS,
  normalizeHotkey,
  type HotkeyAction,
} from '@shared/hotkeys'
import type { DownloadMirror, JavaDetectionResult } from '@shared/types/minecraft'
import type { AppInfo, CardSize, SettingsPatch } from '@shared/types/settings'
import { MAX_DOWNLOAD_CONCURRENCY, MIN_DOWNLOAD_CONCURRENCY } from '@shared/types/settings'
import { useI18n } from '../i18n'
import { describeError } from '../lib/errors'
import { ipc } from '../lib/ipc'
import { cn } from '../lib/utils'
import { useSettingsStore } from '../store/settings'
import { useInstancesStore } from '../store/instances'
import { notify } from '../store/notifications'
import { useUiStore } from '../store/ui'
import { useUpdaterStore } from '../store/updater'
import { SettingRow, SettingsSection } from '../components/settings/SettingsSection'
import { ThemePicker } from '../components/settings/ThemePicker'
import { DefaultIconModal } from '../components/settings/DefaultIconModal'
import { HotkeyInput } from '../components/settings/HotkeyInput'
import { InstanceIcon } from '../components/instances/InstanceIcon'
import { Badge } from '../components/ui/Badge'
import { Button, IconButton } from '../components/ui/Button'
import { FloatingSelect, type FloatingSelectOption } from '../components/ui/FloatingSelect'
import { Modal } from '../components/ui/Modal'
import { SegmentedControl, type SegmentOption } from '../components/ui/SegmentedControl'
import { Switch } from '../components/ui/Switch'
import { TextInput, SelectInput, inputClass } from '../components/ui/TextInput'

type Tab = 'general' | 'game' | 'java' | 'network' | 'hotkeys' | 'about'

/** Результат поиска Java кэшируется между открытиями настроек. */
let javaCache: JavaDetectionResult | null = null
/** Настройка javaPath, для которой снят javaCache: при её смене кэш невалиден. */
let javaCachePath: string | null = null

function readJavaCache(javaPath: string): JavaDetectionResult | null {
  return javaCache && javaCachePath === javaPath ? javaCache : null
}

const TABS: {
  id: Tab
  label:
    | 'settings.tabGeneral'
    | 'settings.tabGame'
    | 'settings.tabJava'
    | 'settings.tabNetwork'
    | 'settings.tabHotkeys'
    | 'settings.tabAbout'
}[] = [
  { id: 'general', label: 'settings.tabGeneral' },
  { id: 'game', label: 'settings.tabGame' },
  { id: 'java', label: 'settings.tabJava' },
  { id: 'network', label: 'settings.tabNetwork' },
  { id: 'hotkeys', label: 'settings.tabHotkeys' },
  { id: 'about', label: 'settings.tabAbout' },
]

/** Языки показываем на самих языках, чтобы их было легко узнать. */
const LANGUAGE_OPTIONS: FloatingSelectOption[] = LANGUAGES.map((code) => ({
  value: code,
  label: LANGUAGE_NATIVE_NAMES[code],
}))

export default function SettingsPage() {
  const { t } = useI18n()
  const settings = useSettingsStore((state) => state.settings)
  const update = useSettingsStore((state) => state.update)
  const reset = useSettingsStore((state) => state.reset)
  const setView = useUiStore((state) => state.setView)
  const updaterState = useUpdaterStore((state) => state.state)
  const checkUpdates = useUpdaterStore((state) => state.check)

  const [tab, setTab] = useState<Tab>('general')
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [choosingFolder, setChoosingFolder] = useState(false)
  /** Синхронная защита от гонки blur/выбора папки (state обновляется позже). */
  const folderBusyRef = useRef(false)
  const [defaultIconOpen, setDefaultIconOpen] = useState(false)
  const [resetArmed, setResetArmed] = useState(false)
  const [uninstallOpen, setUninstallOpen] = useState(false)
  const [detectingJava, setDetectingJava] = useState(false)
  const [javaInfo, setJavaInfo] = useState<JavaDetectionResult | null>(null)
  const [javaDraft, setJavaDraft] = useState({
    javaPath: '',
    minMemory: '1024',
    maxMemory: '4096',
    jvmArgs: '',
  })
  const [directoryDraft, setDirectoryDraft] = useState(settings.instancesDirectory)
  const [curseForgeDraft, setCurseForgeDraft] = useState(settings.curseForgeApiKey)
  const [gameDraft, setGameDraft] = useState({
    width: String(settings.defaultGameWidth),
    height: String(settings.defaultGameHeight),
  })

  useEffect(() => {
    let active = true
    ipc.app
      .getInfo()
      .then((data) => {
        if (active) setInfo(data)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    setJavaDraft({
      javaPath: settings.javaPath,
      minMemory: String(settings.minMemoryMb),
      maxMemory: String(settings.maxMemoryMb),
      jvmArgs: settings.jvmArgs,
    })
  }, [settings.javaPath, settings.minMemoryMb, settings.maxMemoryMb, settings.jvmArgs])

  useEffect(() => {
    setDirectoryDraft(settings.instancesDirectory)
  }, [settings.instancesDirectory])

  useEffect(() => {
    setCurseForgeDraft(settings.curseForgeApiKey)
  }, [settings.curseForgeApiKey])

  useEffect(() => {
    setGameDraft({
      width: String(settings.defaultGameWidth),
      height: String(settings.defaultGameHeight),
    })
  }, [settings.defaultGameWidth, settings.defaultGameHeight])

  useEffect(() => {
    if (!resetArmed) return
    const timer = window.setTimeout(() => setResetArmed(false), 4000)
    return () => window.clearTimeout(timer)
  }, [resetArmed])

  const applyPatch = async (patch: SettingsPatch): Promise<boolean> => {
    try {
      await update(patch)
      return true
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
      return false
    }
  }

  const setHotkey = async (action: HotkeyAction, raw: string): Promise<void> => {
    const value = normalizeHotkey(raw)
    if (value) {
      const conflict = HOTKEY_ACTIONS.find(
        (other) => other !== action && settings.hotkeys[other] === value,
      )
      if (conflict) {
        notify.error(
          t('settings.hotkeyConflictTitle'),
          t('settings.hotkeyConflictDesc', { action: t(`settings.hotkey.${conflict}`) }),
        )
        return
      }
    }
    await applyPatch({ hotkeys: { ...settings.hotkeys, [action]: value } })
  }

  const chooseFolder = async (): Promise<void> => {
    if (folderBusyRef.current) return
    folderBusyRef.current = true
    setChoosingFolder(true)
    try {
      const path = await ipc.settings.chooseInstancesDirectory()
      if (!path) return
      if (await applyPatch({ instancesDirectory: path })) {
        await useInstancesStore
          .getState()
          .refresh()
          .catch(() => undefined)
        notify.success(t('settings.folderChangedTitle'), t('settings.folderChangedDesc', { path }))
      }
    } catch (error) {
      notify.error(t('settings.folderErrorTitle'), describeError(error, t))
    } finally {
      folderBusyRef.current = false
      setChoosingFolder(false)
    }
  }

  const saveDirectory = async (): Promise<void> => {
    // Пока открыт диалог выбора папки или идёт сохранение, blur поля не должен
    // параллельно записывать устаревший черновик поверх выбранного пути.
    if (folderBusyRef.current) {
      setDirectoryDraft(settings.instancesDirectory)
      return
    }
    const next = directoryDraft.trim()
    const actual = useSettingsStore.getState().settings.instancesDirectory
    if (!next) {
      setDirectoryDraft(actual)
      return
    }
    if (next === actual) {
      setDirectoryDraft(actual)
      return
    }
    folderBusyRef.current = true
    setChoosingFolder(true)
    try {
      if (await applyPatch({ instancesDirectory: next })) {
        await useInstancesStore
          .getState()
          .refresh()
          .catch(() => undefined)
        notify.success(
          t('settings.folderChangedTitle'),
          t('settings.folderChangedDesc', { path: next }),
        )
      } else {
        setDirectoryDraft(actual)
      }
    } catch (error) {
      notify.error(t('settings.folderErrorTitle'), describeError(error, t))
    } finally {
      folderBusyRef.current = false
      setChoosingFolder(false)
    }
  }

  const openFolder = async (): Promise<void> => {
    try {
      await ipc.settings.openInstancesDirectory()
    } catch (error) {
      notify.error(t('settings.openFolderErrorTitle'), describeError(error, t))
    }
  }

  const copyPath = async (path: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(path)
      notify.success(t('settings.pathCopiedTitle'), t('settings.pathCopiedDesc', { path }))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const handleReset = async (): Promise<void> => {
    if (!resetArmed) {
      setResetArmed(true)
      return
    }
    setResetArmed(false)
    try {
      await reset()
      await useInstancesStore
        .getState()
        .refresh()
        .catch(() => undefined)
      notify.success(t('settings.resetDoneTitle'), t('settings.resetDoneDesc'))
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const saveJava = async (): Promise<void> => {
    const min = Number(javaDraft.minMemory)
    const max = Number(javaDraft.maxMemory)
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 512 || max > 65536 || min > max) {
      notify.error(t('common.error'), t('instanceSettings.invalidMemory'))
      return
    }

    const nextJavaPath = javaDraft.javaPath.trim()
    const saved = await applyPatch({
      javaPath: nextJavaPath,
      minMemoryMb: min,
      maxMemoryMb: max,
      jvmArgs: javaDraft.jvmArgs.trim(),
    })
    if (saved) {
      // Смена пути к Java делает прежний результат поиска неактуальным.
      if (useSettingsStore.getState().settings.javaPath !== javaCachePath) {
        javaCache = null
        javaCachePath = null
      }
      notify.success(t('settings.savedTitle'), t('settings.savedDesc'))
    }
  }

  const saveGameResolution = async (): Promise<void> => {
    if (settings.defaultFullscreen) return
    const width = Number(gameDraft.width)
    const height = Number(gameDraft.height)
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 320 ||
      width > 7680 ||
      height < 240 ||
      height > 4320
    ) {
      notify.error(t('common.error'), t('settings.invalidResolution'))
      setGameDraft({
        width: String(settings.defaultGameWidth),
        height: String(settings.defaultGameHeight),
      })
      return
    }
    if (width === settings.defaultGameWidth && height === settings.defaultGameHeight) return
    const saved = await applyPatch({ defaultGameWidth: width, defaultGameHeight: height })
    if (saved) notify.success(t('settings.savedTitle'), t('settings.savedDesc'))
  }

  const runUpdateCheck = async (): Promise<void> => {
    try {
      const state = await checkUpdates()
      if (state.status === 'not-available') {
        notify.success(t('settings.updateCurrent'))
        return
      }
      if (state.status === 'disabled') {
        notify.info(t('settings.updates'), t('settings.updateDisabled'))
        return
      }
      if (state.status === 'error') {
        notify.error(t('settings.updateError'), state.error ?? t('updater.errorDesc'))
      }
    } catch (error) {
      notify.error(t('settings.updateError'), describeError(error, t))
    }
  }

  const updateDescription = ((): string => {
    switch (updaterState.status) {
      case 'checking':
        return t('settings.updateChecking')
      case 'available':
        return t('settings.updateAvailable', { version: updaterState.version ?? '' })
      case 'downloading':
        return t('settings.updateDownloading', { percent: updaterState.progress ?? 0 })
      case 'downloaded':
        return t('settings.updateReady')
      case 'not-available':
        return t('settings.updateCurrent')
      case 'error':
        return t('settings.updateError')
      case 'disabled':
        return t('settings.updateDisabled')
      default:
        return t('settings.updateIdle')
    }
  })()

  const detectJava = useCallback(
    async (force = false): Promise<void> => {
      const javaPath = useSettingsStore.getState().settings.javaPath
      const cached = readJavaCache(javaPath)
      if (!force && cached) {
        setJavaInfo(cached)
        return
      }
      setDetectingJava(true)
      try {
        const result = await ipc.game.javaDetect(undefined, force)
        javaCache = result
        javaCachePath = javaPath
        setJavaInfo(result)
      } catch (error) {
        notify.error(t('common.error'), describeError(error, t))
      } finally {
        setDetectingJava(false)
      }
    },
    [t],
  )

  // Поиск Java запускается только при открытии вкладки, а не при каждом входе
  // в настройки — раньше именно это вызывало фриз при смене темы.
  useEffect(() => {
    if (tab !== 'java') return
    const cached = readJavaCache(settings.javaPath)
    if (cached) {
      setJavaInfo(cached)
      return
    }
    void detectJava()
  }, [tab, detectJava, settings.javaPath])

  const chooseJava = async (): Promise<void> => {
    try {
      const path = await ipc.settings.chooseJavaPath()
      if (!path) return
      setJavaDraft((current) => ({ ...current, javaPath: path }))
      const result = await ipc.game.javaDetect()
      javaCache = result
      javaCachePath = useSettingsStore.getState().settings.javaPath
      setJavaInfo(result)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const handleUninstall = async (): Promise<void> => {
    try {
      await ipc.app.uninstall()
      notify.info(t('settings.uninstallStarted'), t('settings.uninstallStartedDesc'))
      setUninstallOpen(false)
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const concurrencyOptions = Array.from(
    new Set([4, 6, 8, 10, 12, 16, settings.downloadConcurrency]),
  )
    .filter((value) => value >= MIN_DOWNLOAD_CONCURRENCY && value <= MAX_DOWNLOAD_CONCURRENCY)
    .sort((a, b) => a - b)

  return (
    <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div className="mx-auto w-full max-w-3xl px-4 py-4">
        <header className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-fg">{t('settings.title')}</h1>
            <p className="mt-0.5 text-[11px] text-muted">{t('settings.subtitle')}</p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setView('instances')}>
            <ArrowLeft size={13} />
            {t('settings.back')}
          </Button>
        </header>

        <div className="mb-3 flex items-center gap-0.5 border-b border-border">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-selected={tab === item.id}
              className={cn(
                'focus-ring -mb-px border-b-2 px-3 py-1.5 text-xs font-medium transition-colors',
                tab === item.id
                  ? 'border-control text-fg'
                  : 'border-transparent text-muted hover:text-fg',
              )}
            >
              {t(item.label)}
            </button>
          ))}
        </div>

        {tab === 'general' && (
          <div className="space-y-3">
            <SettingsSection
              icon={Palette}
              title={t('settings.appearance')}
              description={t('settings.appearanceDesc')}
            >
              <div className="px-3.5 py-2.5">
                <p className="text-xs font-medium text-fg">{t('settings.theme')}</p>
                <p className="mt-0.5 text-[11px] text-muted">{t('settings.themeDesc')}</p>
                <ThemePicker
                  value={settings.theme}
                  onChange={(theme) => void applyPatch({ theme })}
                />
              </div>
              <SettingRow
                title={t('settings.language')}
                control={
                  <FloatingSelect
                    value={settings.language}
                    options={LANGUAGE_OPTIONS}
                    onChange={(language) => void applyPatch({ language: language as Language })}
                    placeholder={t('settings.language')}
                    ariaLabel={t('settings.language')}
                    className="w-48"
                  />
                }
              />
              <SettingRow
                title={t('settings.minecraftLanguage')}
                description={t('settings.minecraftLanguageDesc')}
                control={
                  <Switch
                    checked={settings.syncMinecraftLanguage}
                    onCheckedChange={(value) => void applyPatch({ syncMinecraftLanguage: value })}
                    label={t('settings.minecraftLanguage')}
                  />
                }
              />
            </SettingsSection>

            <SettingsSection
              icon={FolderCog}
              title={t('settings.instances')}
              description={t('settings.instancesDesc')}
            >
              <div className="px-3.5 py-2.5">
                <p className="text-xs font-medium text-fg">{t('settings.instancesDirectory')}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <TextInput
                    value={directoryDraft}
                    onChange={(event) => setDirectoryDraft(event.target.value)}
                    onBlur={() => void saveDirectory()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.currentTarget.blur()
                      }
                      if (event.key === 'Escape') setDirectoryDraft(settings.instancesDirectory)
                    }}
                    spellCheck={false}
                    className="min-w-0 flex-1 font-mono text-[10px]"
                    aria-label={t('settings.instancesDirectory')}
                    title={settings.instancesDirectory}
                  />
                  <Button
                    size="sm"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void chooseFolder()}
                    disabled={choosingFolder}
                  >
                    <FolderCog size={12} />
                    {t('settings.changeFolder')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void openFolder()}>
                    <FolderOpen size={12} />
                    {t('settings.openFolder')}
                  </Button>
                  <IconButton
                    label={t('settings.copyPath')}
                    onClick={() => void copyPath(settings.instancesDirectory)}
                  >
                    <Copy size={13} />
                  </IconButton>
                </div>
              </div>
            </SettingsSection>

            <SettingsSection
              icon={ImageIcon}
              title={t('settings.defaultIcon')}
              description={t('settings.defaultIconDesc')}
            >
              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <InstanceIcon iconKey={settings.defaultInstanceIcon} size={36} />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-fg">
                      {t('settings.defaultIconCurrent')}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setDefaultIconOpen(true)}>
                    <ImageIcon size={12} />
                    {t('settings.chooseIcon')}
                  </Button>
                  <div
                    className="flex items-center gap-1.5 text-[10px] text-muted"
                    title={t('settings.randomDefaultIconDesc')}
                  >
                    <Switch
                      checked={settings.randomDefaultIcon}
                      onCheckedChange={(value) => void applyPatch({ randomDefaultIcon: value })}
                      label={t('settings.randomDefaultIcon')}
                    />
                    <span>{t('settings.randomDefaultIcon')}</span>
                  </div>
                </div>
              </div>
            </SettingsSection>

            <SettingsSection
              icon={SlidersHorizontal}
              title={t('settings.behavior')}
              description={t('settings.behaviorDesc')}
            >
              <SettingRow
                title={t('settings.cardSize')}
                description={t('settings.cardSizeDesc')}
                control={
                  <SegmentedControl<CardSize>
                    value={settings.cardSize}
                    options={
                      [
                        { value: 'small', label: t('settings.cardSizeSmall') },
                        { value: 'medium', label: t('settings.cardSizeMedium') },
                        { value: 'large', label: t('settings.cardSizeLarge') },
                      ] satisfies SegmentOption<CardSize>[]
                    }
                    onChange={(value) => void applyPatch({ cardSize: value })}
                    ariaLabel={t('settings.cardSize')}
                  />
                }
              />
              <SettingRow
                title={t('settings.showLoaderOnCards')}
                description={t('settings.showLoaderOnCardsDesc')}
                control={
                  <Switch
                    checked={settings.showLoaderOnCards}
                    onCheckedChange={(value) => void applyPatch({ showLoaderOnCards: value })}
                    label={t('settings.showLoaderOnCards')}
                  />
                }
              />
              <SettingRow
                title={t('settings.squareIcons')}
                description={t('settings.squareIconsDesc')}
                control={
                  <Switch
                    checked={settings.squareIcons}
                    onCheckedChange={(value) => void applyPatch({ squareIcons: value })}
                    label={t('settings.squareIcons')}
                  />
                }
              />
              <SettingRow
                title={t('settings.alwaysElySkin')}
                description={t('settings.alwaysElySkinDesc')}
                control={
                  <Switch
                    checked={settings.alwaysCreateOfflineWithElySkin}
                    onCheckedChange={(value) =>
                      void applyPatch({ alwaysCreateOfflineWithElySkin: value })
                    }
                    label={t('settings.alwaysElySkin')}
                  />
                }
              />
              <SettingRow
                title={t('settings.minimizeToTray')}
                description={t('settings.minimizeToTrayDesc')}
                control={
                  <Switch
                    checked={settings.minimizeToTray}
                    onCheckedChange={(value) => void applyPatch({ minimizeToTray: value })}
                    label={t('settings.minimizeToTray')}
                  />
                }
              />
              <SettingRow
                title={t('settings.launchAtLogin')}
                description={t('settings.launchAtLoginDesc')}
                control={
                  <Switch
                    checked={settings.launchAtLogin}
                    onCheckedChange={(value) => void applyPatch({ launchAtLogin: value })}
                    label={t('settings.launchAtLogin')}
                  />
                }
              />
              <SettingRow
                title={t('settings.launchAfterInstall')}
                description={t('settings.launchAfterInstallDesc')}
                control={
                  <Switch
                    checked={settings.launchAfterInstall}
                    onCheckedChange={(value) => void applyPatch({ launchAfterInstall: value })}
                    label={t('settings.launchAfterInstall')}
                  />
                }
              />
            </SettingsSection>

            <SettingsSection icon={RotateCcw} title={t('settings.reset')}>
              <SettingRow
                title={t('settings.reset')}
                description={t('settings.savedLocally')}
                control={
                  <Button
                    size="sm"
                    variant={resetArmed ? 'danger' : 'secondary'}
                    onClick={() => void handleReset()}
                  >
                    <RotateCcw size={12} />
                    {resetArmed ? t('settings.resetArmed') : t('settings.reset')}
                  </Button>
                }
              />
            </SettingsSection>
          </div>
        )}

        {tab === 'hotkeys' && (
          <div className="space-y-3">
            <SettingsSection
              icon={Keyboard}
              title={t('settings.hotkeys')}
              description={t('settings.hotkeysDesc')}
              footer={t('settings.hotkeysHint')}
            >
              {HOTKEY_ACTIONS.map((action) => (
                <SettingRow
                  key={action}
                  title={t(`settings.hotkey.${action}`)}
                  description={t(`settings.hotkey.${action}Desc`)}
                  control={
                    <HotkeyInput
                      value={settings.hotkeys[action]}
                      onChange={(value) => void setHotkey(action, value)}
                      ariaLabel={t(`settings.hotkey.${action}`)}
                    />
                  }
                />
              ))}
            </SettingsSection>

            <div className="flex justify-end">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void applyPatch({ hotkeys: { ...DEFAULT_HOTKEYS } })}
              >
                <RotateCcw size={12} />
                {t('settings.hotkeyReset')}
              </Button>
            </div>
          </div>
        )}

        {tab === 'game' && (
          <div className="space-y-3">
            <SettingsSection
              icon={Gamepad2}
              title={t('settings.gameSection')}
              description={t('settings.gameSectionDesc')}
            >
              <SettingRow
                title={t('settings.defaultFullscreen')}
                description={t('settings.defaultFullscreenDesc')}
                control={
                  <Switch
                    checked={settings.defaultFullscreen}
                    onCheckedChange={(value) => void applyPatch({ defaultFullscreen: value })}
                    label={t('settings.defaultFullscreen')}
                  />
                }
              />
              <div className="px-3.5 py-2.5">
                <p className="text-xs font-medium text-fg">{t('settings.defaultResolution')}</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                  {t('settings.defaultResolutionDesc')}
                </p>
                {settings.defaultFullscreen && (
                  <p className="mt-1 text-[11px] text-subtle">{t('settings.resolutionLocked')}</p>
                )}
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className="space-y-1">
                    <span className="block text-[10px] font-medium text-muted">
                      {t('settings.width')}
                    </span>
                    <TextInput
                      type="number"
                      min={320}
                      max={7680}
                      value={gameDraft.width}
                      disabled={settings.defaultFullscreen}
                      onChange={(event) =>
                        setGameDraft((current) => ({ ...current, width: event.target.value }))
                      }
                      onBlur={() => void saveGameResolution()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.currentTarget.blur()
                        }
                      }}
                      className="w-24"
                      aria-label={t('settings.width')}
                    />
                  </label>
                  <span className="pb-2 text-xs text-subtle">×</span>
                  <label className="space-y-1">
                    <span className="block text-[10px] font-medium text-muted">
                      {t('settings.height')}
                    </span>
                    <TextInput
                      type="number"
                      min={240}
                      max={4320}
                      value={gameDraft.height}
                      disabled={settings.defaultFullscreen}
                      onChange={(event) =>
                        setGameDraft((current) => ({ ...current, height: event.target.value }))
                      }
                      onBlur={() => void saveGameResolution()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.currentTarget.blur()
                        }
                      }}
                      className="w-24"
                      aria-label={t('settings.height')}
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void saveGameResolution()}
                    disabled={settings.defaultFullscreen}
                  >
                    <Save size={12} />
                    {t('settings.save')}
                  </Button>
                </div>
              </div>
              <SettingRow
                title={t('settings.defaultHideLauncher')}
                description={t('settings.defaultHideLauncherDesc')}
                control={
                  <Switch
                    checked={settings.defaultHideLauncher}
                    onCheckedChange={(value) => void applyPatch({ defaultHideLauncher: value })}
                    label={t('settings.defaultHideLauncher')}
                  />
                }
              />
              <SettingRow
                title={t('settings.defaultCloseOnExit')}
                description={t('settings.defaultCloseOnExitDesc')}
                control={
                  <Switch
                    checked={settings.defaultCloseOnExit}
                    onCheckedChange={(value) => void applyPatch({ defaultCloseOnExit: value })}
                    label={t('settings.defaultCloseOnExit')}
                  />
                }
              />
            </SettingsSection>

            <SettingsSection
              icon={Monitor}
              title={t('settings.gameLogsSection')}
              description={t('settings.gameLogsSectionDesc')}
            >
              <SettingRow
                title={t('settings.showGameLogs')}
                description={t('settings.showGameLogsDesc')}
                control={
                  <Switch
                    checked={settings.showGameLogsButton}
                    onCheckedChange={(value) => void applyPatch({ showGameLogsButton: value })}
                    label={t('settings.showGameLogs')}
                  />
                }
              />
            </SettingsSection>
          </div>
        )}

        {tab === 'java' && (
          <div className="space-y-3">
            <SettingsSection
              icon={Coffee}
              title={t('settings.java')}
              description={t('settings.javaDesc')}
            >
              <div className="space-y-3 px-3.5 py-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-muted">
                    {t('settings.javaPath')}
                  </span>
                  <TextInput
                    value={javaDraft.javaPath}
                    onChange={(event) =>
                      setJavaDraft((current) => ({ ...current, javaPath: event.target.value }))
                    }
                    placeholder={t('settings.javaPathHint')}
                  />
                </label>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void detectJava(true)}
                    disabled={detectingJava}
                  >
                    <RefreshCw size={12} className={detectingJava ? 'animate-spin' : undefined} />
                    {detectingJava ? t('settings.javaDetecting') : t('settings.javaDetect')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void chooseJava()}>
                    <FolderOpen size={12} />
                    {t('settings.javaChoose')}
                  </Button>
                  {javaInfo?.found && (
                    <Badge tone="success">
                      {t('settings.javaFound', { major: javaInfo.found.major })}
                    </Badge>
                  )}
                </div>

                {javaInfo && (
                  <div className="rounded border border-border bg-bg/60 p-2">
                    <p className="text-[10px] text-muted">
                      {t('settings.javaExpected', { major: javaInfo.expectedMajor })}
                    </p>
                    {javaInfo.candidates.length === 0 ? (
                      <p className="mt-1 text-[10px] text-warning">{t('settings.javaNotFound')}</p>
                    ) : (
                      <ul className="mt-1.5 max-h-32 space-y-1 overflow-y-auto">
                        {javaInfo.candidates.slice(0, 8).map((candidate) => (
                          <li key={candidate.path}>
                            <button
                              type="button"
                              onClick={() =>
                                setJavaDraft((current) => ({
                                  ...current,
                                  javaPath: candidate.path,
                                }))
                              }
                              className={cn(
                                'focus-ring w-full rounded border px-2 py-1 text-left transition-colors',
                                candidate.major >= javaInfo.expectedMajor
                                  ? 'border-success/30 bg-success/[0.05] hover:bg-success/10'
                                  : 'border-border bg-card hover:bg-fg/[0.04]',
                              )}
                              title={candidate.path}
                            >
                              <span className="flex items-center justify-between gap-2 text-[10px]">
                                <span className="font-medium text-fg">
                                  Java {candidate.major} · {candidate.version}
                                </span>
                                <span className="shrink-0 text-[9px] uppercase tracking-wide text-subtle">
                                  {candidate.source}
                                </span>
                              </span>
                              <span className="mt-0.5 block truncate font-mono text-[9px] text-subtle">
                                {candidate.path}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-1.5 text-[9px] text-subtle" title={javaInfo.managedDirectory}>
                      {t('settings.javaManaged', { path: javaInfo.managedDirectory })}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-muted">
                      {t('settings.minMemory')}
                    </span>
                    <TextInput
                      type="number"
                      min={512}
                      max={65536}
                      value={javaDraft.minMemory}
                      onChange={(event) =>
                        setJavaDraft((current) => ({ ...current, minMemory: event.target.value }))
                      }
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-muted">
                      {t('settings.maxMemory')}
                    </span>
                    <TextInput
                      type="number"
                      min={512}
                      max={65536}
                      value={javaDraft.maxMemory}
                      onChange={(event) =>
                        setJavaDraft((current) => ({ ...current, maxMemory: event.target.value }))
                      }
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-muted">
                    {t('settings.jvmArgs')}
                  </span>
                  <textarea
                    value={javaDraft.jvmArgs}
                    onChange={(event) =>
                      setJavaDraft((current) => ({ ...current, jvmArgs: event.target.value }))
                    }
                    placeholder={t('settings.jvmArgsHint')}
                    rows={3}
                    className={cn(inputClass, 'h-auto resize-none py-2')}
                  />
                </label>

                <p className="text-[10px] text-subtle">{t('settings.memoryHint')}</p>
              </div>

              <SettingRow
                title={t('settings.autoDownloadJava')}
                description={t('settings.autoDownloadJavaDesc')}
                control={
                  <Switch
                    checked={settings.autoDownloadJava}
                    onCheckedChange={(value) => void applyPatch({ autoDownloadJava: value })}
                    label={t('settings.autoDownloadJava')}
                  />
                }
              />

              <div className="flex justify-end px-3.5 py-2.5">
                <Button variant="primary" size="sm" onClick={() => void saveJava()}>
                  <Save size={12} />
                  {t('settings.save')}
                </Button>
              </div>
            </SettingsSection>
          </div>
        )}

        {tab === 'network' && (
          <div className="space-y-3">
            <SettingsSection
              icon={Globe}
              title={t('settings.networkSection')}
              description={t('settings.networkSectionDesc')}
              footer={t('settings.downloadsHint')}
            >
              <div className="space-y-1 px-3.5 py-3">
                <span className="text-xs font-medium text-fg">{t('settings.mirror')}</span>
                <p className="text-[11px] leading-relaxed text-muted">{t('settings.mirrorDesc')}</p>
                <SelectInput
                  value={settings.downloadMirror}
                  onChange={(event) =>
                    void applyPatch({ downloadMirror: event.target.value as DownloadMirror })
                  }
                  aria-label={t('settings.mirror')}
                >
                  <option value="bmclapi">{t('settings.mirrorBmclapi')}</option>
                  <option value="official">{t('settings.mirrorOfficial')}</option>
                </SelectInput>
              </div>
              <SettingRow
                title={t('settings.downloadConcurrency')}
                description={t('settings.downloadConcurrencyDesc')}
                control={
                  <SelectInput
                    value={String(settings.downloadConcurrency)}
                    onChange={(event) =>
                      void applyPatch({ downloadConcurrency: Number(event.target.value) })
                    }
                    className="w-24"
                    aria-label={t('settings.downloadConcurrency')}
                  >
                    {concurrencyOptions.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </SelectInput>
                }
              />
              <SettingRow
                title={t('settings.curseforgeKey')}
                description={t('settings.curseforgeKeyDesc')}
                control={
                  <TextInput
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={curseForgeDraft}
                    onChange={(event) => setCurseForgeDraft(event.target.value)}
                    onBlur={() => {
                      const next = curseForgeDraft.trim()
                      if (next !== settings.curseForgeApiKey) {
                        void applyPatch({ curseForgeApiKey: next })
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                    }}
                    placeholder={t('settings.curseforgeKeyPlaceholder')}
                    className="w-52"
                    aria-label={t('settings.curseforgeKey')}
                  />
                }
              />
            </SettingsSection>
          </div>
        )}

        {tab === 'about' && (
          <div className="space-y-3">
            <SettingsSection
              icon={Info}
              title={t('settings.about')}
              footer={
                <span className="flex items-center gap-1.5">
                  <ShieldCheck size={11} className="text-success/70" />
                  {t('settings.savedLocally')}
                </span>
              }
            >
              <SettingRow
                title={t('settings.version')}
                description={info?.isPackaged ? t('settings.packaged') : t('settings.devMode')}
                control={
                  <span className="font-mono text-xs text-muted">
                    v{info?.version ?? '0.4.0-beta'}
                  </span>
                }
              />

              <div className="grid grid-cols-2 gap-1.5 px-3.5 py-3">
                {[
                  { label: 'Electron', value: info?.electron },
                  { label: 'Chromium', value: info?.chrome },
                  { label: 'Node', value: info?.node },
                  { label: 'Platform', value: info?.arch },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded border border-border bg-bg/60 px-2 py-1.5"
                  >
                    <p className="text-[9px] uppercase tracking-wide text-subtle">{item.label}</p>
                    <p className="mt-0.5 truncate font-mono text-[10px] text-muted">
                      {item.value ?? '—'}
                    </p>
                  </div>
                ))}
              </div>

              <SettingRow
                title={t('settings.updates')}
                description={updateDescription}
                control={
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={
                      updaterState.status === 'checking' || updaterState.status === 'downloading'
                    }
                    onClick={() => void runUpdateCheck()}
                  >
                    <RefreshCw
                      size={12}
                      className={cn(updaterState.status === 'checking' && 'animate-spin')}
                    />
                    {t('settings.checkUpdates')}
                  </Button>
                }
              />

              {info && (
                <SettingRow
                  title={t('settings.logs')}
                  description={info.logsDirectory}
                  control={
                    <IconButton
                      label={t('common.copy')}
                      onClick={() => void copyPath(info.logsDirectory)}
                    >
                      <Copy size={13} />
                    </IconButton>
                  }
                />
              )}
            </SettingsSection>

            <SettingsSection icon={Trash2} title={t('settings.uninstall')} center>
              <div className="flex flex-col items-center gap-2 px-3.5 py-4 text-center">
                <p className="max-w-lg text-[11px] leading-relaxed text-muted">
                  {t('settings.uninstallDesc')}
                </p>
                <Button variant="danger" size="sm" onClick={() => setUninstallOpen(true)}>
                  <Trash2 size={12} />
                  {t('settings.uninstallConfirm')}
                </Button>
              </div>
            </SettingsSection>
          </div>
        )}
      </div>

      <Modal
        open={uninstallOpen}
        title={t('settings.uninstallTitle')}
        description={t('settings.uninstallDesc')}
        onClose={() => setUninstallOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setUninstallOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={() => void handleUninstall()}>
              <Trash2 size={13} />
              {t('settings.uninstallConfirm')}
            </Button>
          </>
        }
      >
        <p className="rounded border border-danger/25 bg-danger/5 px-3 py-2 text-[11px] leading-relaxed text-muted">
          {t('settings.uninstallDesc')}
        </p>
      </Modal>

      <DefaultIconModal
        open={defaultIconOpen}
        value={settings.defaultInstanceIcon}
        onClose={() => setDefaultIconOpen(false)}
        onSelect={(key) => applyPatch({ defaultInstanceIcon: key })}
      />
    </div>
  )
}
