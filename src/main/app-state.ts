let quitting = false
let gameRunning = false

/** Флаг нужен, чтобы close/minimize не прятали окно в трей при реальном выходе. */
export function markQuitting(): void {
  quitting = true
}

export function isQuitting(): boolean {
  return quitting
}

/** Renderer сообщает main, что игра запущена/остановлена. */
export function setGameRunning(running: boolean): void {
  gameRunning = running
}

export function isGameRunning(): boolean {
  return gameRunning
}
