import fs from 'node:fs'
import path from 'node:path'
import { getLogsDirectory } from '../paths'

type LogLevel = 'INFO' | 'WARN' | 'ERROR'

function serialize(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function write(level: LogLevel, message: string, args: unknown[]): void {
  const line = `[${new Date().toISOString()}] [${level}] ${message}${
    args.length ? ` ${args.map(serialize).join(' ')}` : ''
  }`

  console[level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'log'](line)

  try {
    const directory = getLogsDirectory()
    fs.mkdirSync(directory, { recursive: true })
    fs.appendFileSync(path.join(directory, 'launcher.log'), `${line}\n`, 'utf8')
  } catch {
    // Логирование не должно ломать приложение.
  }
}

export const logger = {
  info: (message: string, ...args: unknown[]): void => write('INFO', message, args),
  warn: (message: string, ...args: unknown[]): void => write('WARN', message, args),
  error: (message: string, ...args: unknown[]): void => write('ERROR', message, args),
}
