/**
 * Prepares the runtime assets bundled with the Tauri app:
 *   1. Bundles the TypeScript backend (`src/main/backend.ts`) into a single
 *      CommonJS file: `src-tauri/resources/backend/backend.cjs`.
 *   2. Copies the Node.js runtime to `src-tauri/resources/backend/node.exe`.
 *   3. Copies the runtime resources (`resources/` minus installer-only files)
 *      to `src-tauri/resources/resources/`.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = path.join(root, 'src-tauri', 'resources', 'backend')
const runtimeResourcesDir = path.join(root, 'src-tauri', 'resources', 'resources')
const sourceResourcesDir = path.join(root, 'resources')

function sha256(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

function resolveNodeExe() {
  const candidates = [
    process.env.ELITE_NODE_EXE,
    process.execPath,
    'C:\\Program Files\\nodejs\\node.exe',
    '/usr/bin/node',
  ].filter((candidate) => typeof candidate === 'string' && candidate.length > 0)

  for (const candidate of candidates) {
    const base = path.basename(candidate).toLowerCase()
    if (base !== 'node.exe' && base !== 'node') continue
    if (!fs.existsSync(candidate)) continue
    if (base === 'node.exe') return candidate
  }
  throw new Error('Не удалось найти node.exe для сборки (задайте ELITE_NODE_EXE).')
}

async function bundleBackend() {
  fs.mkdirSync(backendDir, { recursive: true })
  const outfile = path.join(backendDir, 'backend.cjs')
  fs.rmSync(outfile, { force: true })

  await build({
    entryPoints: [path.join(root, 'src', 'main', 'backend.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    logLevel: 'info',
    sourcemap: false,
    legalComments: 'none',
    alias: {
      '@shared': path.join(root, 'src', 'shared'),
      '@main': path.join(root, 'src', 'main'),
    },
  })

  const size = fs.statSync(outfile).size
  console.log(`backend bundle: ${path.relative(root, outfile)} (${(size / 1024).toFixed(1)} KB)`)
}

function copyNodeExe() {
  const source = resolveNodeExe()
  const target = path.join(backendDir, 'node.exe')
  if (fs.existsSync(target) && sha256(source) === sha256(target)) {
    console.log('node.exe уже актуален')
    return
  }
  fs.copyFileSync(source, target)
  console.log(`node.exe: ${source} -> ${path.relative(root, target)}`)
}

function copyRuntimeResources() {
  fs.rmSync(runtimeResourcesDir, { recursive: true, force: true })
  fs.mkdirSync(runtimeResourcesDir, { recursive: true })
  fs.cpSync(sourceResourcesDir, runtimeResourcesDir, {
    recursive: true,
    filter: (source) => {
      const name = path.basename(source)
      // NSIS hook sources are compile-time only, never shipped at runtime.
      if (name.endsWith('.nsh')) return false
      return true
    },
  })
  const files = []
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(path.relative(runtimeResourcesDir, full))
    }
  }
  walk(runtimeResourcesDir)
  console.log(
    `runtime resources: ${files.length} файлов в ${path.relative(root, runtimeResourcesDir)}`,
  )
}

await bundleBackend()
copyNodeExe()
copyRuntimeResources()
