/**
 * Пока пользователь записывает комбинацию в поле горячей клавиши,
 * глобальный обработчик не должен реагировать на эти нажатия.
 */
let capturing = false

export function setHotkeyCapturing(value: boolean): void {
  capturing = value
}

export function isHotkeyCapturing(): boolean {
  return capturing
}
