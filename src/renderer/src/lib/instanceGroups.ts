import type { Instance, InstanceFilter, InstanceSort } from '@shared/types/instance'

export function filterInstances(instances: Instance[], filter: InstanceFilter): Instance[] {
  switch (filter) {
    case 'all':
      return instances
    case 'modpack':
      return instances.filter((instance) => Boolean(instance.modpackId))
    default:
      return instances.filter((instance) => instance.loader === filter)
  }
}

export function sortInstances(instances: Instance[], sort: InstanceSort): Instance[] {
  return [...instances].sort((a, b) => {
    if (sort === 'custom') {
      return a.order - b.order || a.name.localeCompare(b.name, undefined, { numeric: true })
    }
    if (sort === 'lastLaunch') {
      return (b.lastLaunch ?? 0) - (a.lastLaunch ?? 0) || a.order - b.order
    }
    if (sort === 'mods') {
      return b.modsCount - a.modsCount || a.order - b.order
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true }) || a.order - b.order
  })
}
