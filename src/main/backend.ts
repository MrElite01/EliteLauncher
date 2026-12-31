/**
 * Entry point of the Node sidecar bundled into `resources/backend/backend.cjs`.
 *
 * The Tauri (Rust) shell spawns this script with the bundled `node.exe`; the
 * whole launcher backend (settings, instances, downloads, updater, accounts)
 * runs here and talks to the Rust host over stdin/stdout (see `tauri/host.ts`).
 */
import './index'
