import type { InspectedDropFile } from '@shared/types/instance'

/** Файл, который нельзя молча установить: дубликат или неизвестный тип. */
export function hasDropProblem(file: InspectedDropFile): boolean {
  return file.kind === 'unknown' || Boolean(file.duplicate)
}
