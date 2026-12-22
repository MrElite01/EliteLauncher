import fs from 'node:fs/promises'
import path from 'node:path'
import type { ModIssue } from '@shared/types/instance'

const ISSUES_FILE = 'elite-mod-issues.json'

/** Читает сохранённые предупреждения о модах из .minecraft/elite-mod-issues.json. */
export async function readModIssues(instanceDirectory: string): Promise<ModIssue[]> {
  const file = path.join(instanceDirectory, '.minecraft', ISSUES_FILE)
  const text = await fs.readFile(file, 'utf8').catch(() => '')
  if (!text) return []

  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []

    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({
        file: typeof item.file === 'string' ? item.file : '',
        reason: typeof item.reason === 'string' ? item.reason : '',
        severity: item.severity === 'error' ? ('error' as const) : ('warning' as const),
        forced: item.forced === true,
      }))
      .filter((issue) => issue.file && issue.reason)
  } catch {
    return []
  }
}

/**
 * Обновляет файл предупреждений: убирает старые записи для переустановленных
 * файлов и добавляет новые для тех, что установлены через «Всё равно установить».
 */
export async function mergeModIssues(
  instanceDirectory: string,
  forcedIssues: ModIssue[],
  clearedFiles: string[],
): Promise<void> {
  const current = await readModIssues(instanceDirectory)
  const issues = new Map(current.map((issue) => [issue.file, issue]))

  for (const file of clearedFiles) issues.delete(file)
  for (const issue of forcedIssues) issues.set(issue.file, issue)

  const file = path.join(instanceDirectory, '.minecraft', ISSUES_FILE)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, `${JSON.stringify([...issues.values()], null, 2)}\n`, 'utf8')
}
