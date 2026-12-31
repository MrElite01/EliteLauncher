/**
 * Политика безопасности в сборке на Tauri:
 * - изоляция renderer и отсутствие Node-доступа обеспечиваются WebView2 и
 *   тем, что IPC-команды принимает только главное окно (`window.label() == "main"`);
 * - CSP и запрет навигации/новых окон настраиваются нативно в Rust-оболочке
 *   (`on_navigation` в host.rs и `app.security.csp` в tauri.conf.json);
 * - сеть ходит через Node-ядро, поэтому renderer не нуждается в connect-src наружу.
 */
export function applySecurityPolicy(): void {
  // Всё уже применено нативной оболочкой до запуска ядра.
}
