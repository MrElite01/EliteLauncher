import fs from 'node:fs/promises'
import type { LoaderType } from '@shared/types/instance'
import { fetchText } from '../minecraft/download'
import { readZipEntries } from '../instances/modMetadata'

/**
 * OptiFine скачивается только с официального сайта. Прямая ссылка на jar
 * получается в два шага: страница adloadx содержит временную ссылку downloadx,
 * которая работает только с Referer на эту же страницу.
 */
const OPTIFINE_BASE = 'https://optifine.net'
const DOWNLOADS_URL = `${OPTIFINE_BASE}/downloads`
const ADLOAD_URL = `${OPTIFINE_BASE}/adloadx`
/** Страница со списком сборок меняется редко; кэш экономит запросы. */
const DOWNLOADS_TTL_MS = 10 * 60 * 1000

let downloadsCache: { at: number; page: string } | null = null

export interface OptiFineBuild {
  fileName: string
  /** Подпись загрузчика с optifine.net: «Forge 47.2.18», «NeoForge #119», «Forge N/A». */
  target: string
}

export interface OptiFineJar {
  fileName: string
  /** Прямая ссылка на скачивание. */
  url: string
  /** Ссылка-источник для заголовка Referer. */
  referer: string
}

async function readDownloadsPage(): Promise<string> {
  if (downloadsCache && Date.now() - downloadsCache.at < DOWNLOADS_TTL_MS) {
    return downloadsCache.page
  }
  const page = await fetchText([DOWNLOADS_URL])
  downloadsCache = { at: Date.now(), page }
  return page
}

function parseBuilds(page: string): OptiFineBuild[] {
  const builds: OptiFineBuild[] = []
  for (const row of page.matchAll(/<tr class='downloadLine[^']*'>([\s\S]*?)<\/tr>/g)) {
    const body = row[1] ?? ''
    const fileName = /adloadx\?f=([A-Za-z0-9._-]+\.jar)/.exec(body)?.[1]
    if (!fileName) continue
    const target = /<td class='colForge'>([^<]*)<\/td>/.exec(body)?.[1]?.trim() ?? ''
    builds.push({ fileName, target })
  }
  return builds
}

/**
 * OptiFine иногда называет сборки для релиза с нулевым патчем:
 * Minecraft 1.8 → OptiFine_1.8.0_..., 1.9 → OptiFine_1.9.0_...
 * Поэтому сначала ищем точное совпадение версии, затем такой вариант.
 */
function buildsForVersion(page: string, mcVersion: string): OptiFineBuild[] {
  const builds = parseBuilds(page)
  const versions = /^\d+\.\d+$/.test(mcVersion) ? [mcVersion, `${mcVersion}.0`] : [mcVersion]
  for (const version of versions) {
    const prefix = `OptiFine_${version}_`
    const matches = builds.filter(
      (build) =>
        build.fileName.startsWith(prefix) &&
        !/^preview_/i.test(build.fileName) &&
        !/_pre\d*\.jar$/i.test(build.fileName),
    )
    if (matches.length > 0) return matches
  }
  return []
}

/**
 * Forge не может загрузить сборку OptiFine, собранную для NeoForge: её
 * патчи рассчитаны на другие классы игры. Ванильный профиль OptiFine
 * и NeoForge-сборка при этом совместимы.
 */
function isBuildCompatibleWithLoader(build: OptiFineBuild, loader: LoaderType): boolean {
  if (loader !== 'forge') return true
  const target = build.target.trim()
  return /^Forge\b/i.test(target) && !/\bN\/A\b/i.test(target)
}

/** Есть ли подходящая сборка OptiFine для этой версии Minecraft и загрузчика. */
export async function hasOptiFineVersion(
  mcVersion: string,
  loader: LoaderType = 'vanilla',
): Promise<boolean> {
  const version = mcVersion.trim()
  // Версия попадает в регулярное выражение и в URL — допускаем только
  // безопасные символы вроде 1.12.2 или 1.8.9.
  if (!/^[0-9][0-9A-Za-z._-]*$/.test(version)) return false
  const builds = buildsForVersion(await readDownloadsPage(), version)
  return builds.some((build) => isBuildCompatibleWithLoader(build, loader))
}

/** Ищет самый новый подходящий OptiFine для указанной версии Minecraft. */
export async function resolveOptiFineJar(
  mcVersion: string,
  loader: LoaderType = 'vanilla',
): Promise<OptiFineJar | null> {
  const version = mcVersion.trim()
  // Версия попадает в регулярное выражение и в URL — допускаем только
  // безопасные символы вроде 1.12.2 или 1.8.9.
  if (!/^[0-9][0-9A-Za-z._-]*$/.test(version)) return null

  const build = buildsForVersion(await readDownloadsPage(), version).find((candidate) =>
    isBuildCompatibleWithLoader(candidate, loader),
  )
  if (!build) return null

  const fileName = build.fileName
  const referer = `${ADLOAD_URL}?f=${encodeURIComponent(fileName)}`
  const adPage = await fetchText([referer])
  const link = adPage.match(/href='(downloadx\?f=[^']+)'/)?.[1]
  if (!link) return null

  const cleaned = link.replaceAll('&amp;', '&')
  return {
    fileName,
    url: new URL(cleaned, `${OPTIFINE_BASE}/`).toString(),
    referer,
  }
}

const MIN_OPTIFINE_JAR_BYTES = 50_000
const MAX_OPTIFINE_JAR_BYTES = 100 * 1024 * 1024

/**
 * Проверяет, что скачанный файл — действительно JAR OptiFine, а не
 * HTML-заглушка или случайный архив. OptiFine иногда отдаёт страницу ошибки
 * с кодом 200, поэтому одной сигнатуры ZIP недостаточно.
 */
export async function isValidOptiFineJar(filePath: string): Promise<boolean> {
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat?.isFile()) return false
  if (stat.size < MIN_OPTIFINE_JAR_BYTES || stat.size > MAX_OPTIFINE_JAR_BYTES) return false

  const entries = await readZipEntries(filePath).catch(() => [])
  if (entries.length < 5) return false
  const names = entries.map((entry) => entry.name.replaceAll('\\', '/').toLowerCase())
  if (!names.includes('meta-inf/manifest.mf')) return false
  return names.some((name) => name === 'optifine' || name.startsWith('optifine/'))
}

/** Версия Minecraft в имени файла OptiFine совпадает с версией сборки. */
export function optiFineJarMatchesVersion(fileName: string, mcVersion: string): boolean {
  const expected = mcVersion.trim()
  const match = /^OptiFine_([0-9][0-9A-Za-z.]*)_/i.exec(fileName.trim())
  if (!match?.[1]) return true
  const version = match[1]
  if (version === expected) return true
  return /^\d+\.\d+$/.test(expected) && version === `${expected}.0`
}
