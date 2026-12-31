/**
 * Minimal synchronous JSON store replacing electron-store.
 * Files live in %APPDATA%/EliteLauncher/<name>.json and are written atomically.
 */
import fs from 'node:fs'
import path from 'node:path'
import { hostInfo } from './host'

export interface JsonStoreOptions<T> {
  name: string
  defaults: T
  clearInvalidConfig?: boolean
}

export class JsonStore<T extends object> {
  private readonly file: string
  private readonly defaults: T
  private readonly clearInvalidConfig: boolean
  private data: Record<string, unknown>
  private loadError: Error | null = null

  constructor(options: JsonStoreOptions<T>) {
    this.file = path.join(hostInfo.userData, `${options.name}.json`)
    this.defaults = options.defaults
    this.clearInvalidConfig = options.clearInvalidConfig === true
    this.data = { ...(options.defaults as Record<string, unknown>) }
    this.load()
  }

  get path(): string {
    return this.file
  }

  get<K extends keyof T & string>(key: K): T[K] {
    if (this.loadError) throw this.loadError
    return this.data[key] as T[K]
  }

  set<K extends keyof T & string>(key: K, value: T[K]): void {
    if (this.loadError) throw this.loadError
    this.data[key] = value
    this.write()
  }

  private load(): void {
    let text: string
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        this.write()
        return
      }
      this.handleInvalid(error instanceof Error ? error : new Error(String(error)))
      return
    }

    try {
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Конфигурация должна быть JSON-объектом')
      }
      this.data = { ...this.defaults, ...(parsed as Record<string, unknown>) }
    } catch (error) {
      this.handleInvalid(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private handleInvalid(error: Error): void {
    if (this.clearInvalidConfig) {
      this.data = { ...(this.defaults as Record<string, unknown>) }
      return
    }
    this.loadError = error
  }

  private write(): void {
    const directory = path.dirname(this.file)
    fs.mkdirSync(directory, { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8')
    try {
      fs.renameSync(temporary, this.file)
    } catch {
      try {
        fs.copyFileSync(temporary, this.file)
      } finally {
        fs.rmSync(temporary, { force: true })
      }
    }
  }
}
