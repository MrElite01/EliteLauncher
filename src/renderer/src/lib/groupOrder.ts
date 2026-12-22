import type { InstanceGroup } from '@shared/types/instance'

/** Ключ виртуальной группы «Без группы». */
export const UNGROUPED_KEY = ''

export interface GroupEntry {
  key: string
  name: string
  order: number
  ungrouped: boolean
}

export function buildGroupEntries(
  groups: InstanceGroup[],
  ungroupedOrder: number,
  ungroupedName: string,
): GroupEntry[] {
  return [
    ...groups.map((group) => ({
      key: group.id,
      name: group.name,
      order: group.order,
      ungrouped: false,
    })),
    {
      key: UNGROUPED_KEY,
      name: ungroupedName,
      order: ungroupedOrder,
      ungrouped: true,
    },
  ].sort((a, b) => a.order - b.order)
}

export type GroupDropPosition = 'before' | 'after'

/** Переставляет группу до/после целевой и переиндексирует порядок. */
export function reorderGroupEntries(
  entries: GroupEntry[],
  draggedKey: string,
  targetKey: string,
  position: GroupDropPosition = 'before',
): { groups: InstanceGroup[]; ungroupedOrder: number } | null {
  if (draggedKey === targetKey) return null
  const dragged = entries.find((entry) => entry.key === draggedKey)
  if (!dragged) return null

  const remaining = entries.filter((entry) => entry.key !== draggedKey)
  const targetIndex = remaining.findIndex((entry) => entry.key === targetKey)
  if (targetIndex < 0) return null

  const insertAt = position === 'after' ? targetIndex + 1 : targetIndex
  const next = [...remaining]
  next.splice(insertAt, 0, dragged)
  return normalizeGroupEntries(next)
}

/** Присваивает всем группам непрерывный порядок 0..n-1. */
export function normalizeGroupEntries(entries: GroupEntry[]): {
  groups: InstanceGroup[]
  ungroupedOrder: number
} {
  const groups: InstanceGroup[] = []
  let ungroupedOrder = 0

  entries.forEach((entry, index) => {
    if (entry.ungrouped) {
      ungroupedOrder = index
      return
    }
    groups.push({ id: entry.key, name: entry.name, order: index })
  })

  return { groups, ungroupedOrder }
}

export function nextGroupOrder(groups: InstanceGroup[], ungroupedOrder: number): number {
  return (
    Math.max(
      groups.reduce((max, group) => Math.max(max, group.order), -1),
      ungroupedOrder,
    ) + 1
  )
}
