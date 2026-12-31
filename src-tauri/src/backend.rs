//! Node sidecar lifecycle + JSON-line protocol.
//!
//! Protocol (one JSON object per line):
//!   Node -> Rust: {"type":"ready"}
//!                 {"type":"call","id":N,"method":"...","params":{...}}
//!                 {"type":"invoke_result","id":N,"result":{...}}
//!                 {"type":"emit","channel":"...","args":[...]}
//!   Rust -> Node: {"type":"call_result","id":N,"ok":true,"result":...} | {"ok":false,"error":"..."}
//!                 {"type":"invoke","id":N,"channel":"...","args":[...]}
//!                 {"type":"host_event","name":"...","payload":...}
//!
//! Host calls are executed sequentially on a dedicated worker thread so that
//! window operations keep their order. `invoke_result` / `emit` / `ready` are
//! handled directly in the stdout reader thread, so a blocking host call
//! (dialog, message box) never stalls IPC replies.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::host::{self, HostInfo, WindowBounds};

pub struct BackendState {
    pub info: HostInfo,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending_invokes: Mutex<HashMap<u64, Sender<Value>>>,
    next_id: AtomicU64,
    ready: (Mutex<bool>, Condvar),
    queued_events: Mutex<Vec<(String, Value)>>,
    pub shutting_down: AtomicBool,
    pub normal_bounds: Mutex<WindowBounds>,
    pub tray_active: AtomicBool,
    open_files: Mutex<HashMap<String, File>>,
}

impl BackendState {
    fn send(&self, value: &Value) -> bool {
        let line = match serde_json::to_string(value) {
            Ok(line) => line,
            Err(_) => return false,
        };
        let mut guard = match self.stdin.lock() {
            Ok(guard) => guard,
            Err(_) => return false,
        };
        if let Some(stdin) = guard.as_mut() {
            if stdin.write_all(line.as_bytes()).is_ok() && stdin.write_all(b"\n").is_ok() {
                return stdin.flush().is_ok();
            }
            return false;
        }
        false
    }

    pub fn push_host_event(&self, _app: &AppHandle, name: &str, payload: Value) {
        let available = self.stdin.lock().map(|guard| guard.is_some()).unwrap_or(false);
        if !available {
            if let Ok(mut queue) = self.queued_events.lock() {
                queue.push((name.to_string(), payload));
            }
            return;
        }
        self.send(&json!({ "type": "host_event", "name": name, "payload": payload }));
    }

    fn flush_events(&self, _app: &AppHandle) {
        let drained: Vec<(String, Value)> = match self.queued_events.lock() {
            Ok(mut queue) => queue.drain(..).collect(),
            Err(_) => return,
        };
        for (name, payload) in drained {
            self.send(&json!({ "type": "host_event", "name": name, "payload": payload }));
        }
    }

    fn wait_ready(&self, timeout: Duration) -> bool {
        let (lock, cvar) = &self.ready;
        let guard = match lock.lock() {
            Ok(guard) => guard,
            Err(_) => return false,
        };
        if *guard {
            return true;
        }
        let (guard, _) = match cvar.wait_timeout(guard, timeout) {
            Ok(result) => result,
            Err(_) => return false,
        };
        *guard
    }

    pub fn shutdown_child(&self) {
        // Closing stdin lets the sidecar exit gracefully (Node runs its exit handlers).
        if let Ok(mut guard) = self.stdin.lock() {
            guard.take();
        }
        std::thread::sleep(Duration::from_millis(200));
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                match child.try_wait() {
                    Ok(Some(_)) => {}
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    }
}

pub fn send_host_event(app: &AppHandle, name: &str, payload: Value) {
    if let Some(state) = app.try_state::<Arc<BackendState>>() {
        state.push_host_event(app, name, payload);
    }
}

/// Creates shared state; reads saved window bounds so the native window can be
/// created at the right place before the sidecar is spawned.
pub fn init_state(app: &AppHandle, info: HostInfo) -> Result<Arc<BackendState>, String> {
    fs::create_dir_all(&info.user_data).map_err(|e| e.to_string())?;
    let state = Arc::new(BackendState {
        normal_bounds: Mutex::new(info.window.clone()),
        info,
        stdin: Mutex::new(None),
        child: Mutex::new(None),
        pending_invokes: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        ready: (Mutex::new(false), Condvar::new()),
        queued_events: Mutex::new(Vec::new()),
        shutting_down: AtomicBool::new(false),
        tray_active: AtomicBool::new(false),
        open_files: Mutex::new(HashMap::new()),
    });
    app.manage(state.clone());

    // Leftover staged uploads from previous sessions are no longer needed.
    let drops = PathBuf::from(&state.info.temp_dir).join("EliteLauncher-drops");
    let _ = fs::remove_dir_all(&drops);
    Ok(state)
}

pub fn spawn_backend(app: &AppHandle, state: &Arc<BackendState>) -> Result<(), String> {
    let backend_dir = PathBuf::from(&state.info.resources_path).join("backend");
    let node_exe = backend_dir.join("node.exe");
    let script = backend_dir.join("backend.cjs");
    if !node_exe.exists() || !script.exists() {
        return Err(format!(
            "Не найдены файлы ядра приложения:\n{}\n{}",
            node_exe.display(),
            script.display()
        ));
    }

    let logs_dir = PathBuf::from(&state.info.user_data).join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    let stderr_path = logs_dir.join("backend.log");
    if let Ok(meta) = fs::metadata(&stderr_path) {
        if meta.len() > 4 * 1024 * 1024 {
            let _ = fs::remove_file(&stderr_path);
        }
    }

    let mut command = Command::new(&node_exe);
    command
        .arg(&script)
        .current_dir(&state.info.temp_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env(
            "ELITE_HOST_INFO",
            serde_json::to_string(&state.info).map_err(|e| e.to_string())?,
        );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let stdin = child.stdin.take().ok_or_else(|| "no child stdin".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "no child stdout".to_string())?;
    let stderr = child.stderr.take().ok_or_else(|| "no child stderr".to_string())?;

    if let Ok(mut guard) = state.stdin.lock() {
        *guard = Some(stdin);
    }
    if let Ok(mut guard) = state.child.lock() {
        *guard = Some(child);
    }

    // Sidecar diagnostics go to logs/backend.log (console.* is redirected to stderr).
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut log = OpenOptions::new().create(true).append(true).open(&stderr_path).ok();
        let mut buffer = [0u8; 8192];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => {
                    if let Some(file) = log.as_mut() {
                        let _ = file.write_all(&buffer[..n]);
                    }
                }
                Err(_) => break,
            }
        }
    });

    // Sequential host-call worker.
    let (call_tx, call_rx) = mpsc::channel::<Value>();
    {
        let app_worker = app.clone();
        let state_worker = state.clone();
        std::thread::spawn(move || {
            while let Ok(message) = call_rx.recv() {
                handle_call(&app_worker, &state_worker, message);
            }
        });
    }

    let app_handle = app.clone();
    let thread_state = state.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let line = match line {
                Ok(line) => line,
                Err(_) => break,
            };
            if line.trim().is_empty() {
                continue;
            }
            let message: Value = match serde_json::from_str(&line) {
                Ok(message) => message,
                Err(_) => continue,
            };
            let kind = message.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match kind {
                "call" => {
                    let _ = call_tx.send(message);
                }
                "ready" => {
                    if let Ok(mut ready) = thread_state.ready.0.lock() {
                        *ready = true;
                    }
                    thread_state.ready.1.notify_all();
                    thread_state.flush_events(&app_handle);
                }
                "invoke_result" => {
                    let id = message.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                    let result = message.get("result").cloned().unwrap_or(Value::Null);
                    let sender = thread_state
                        .pending_invokes
                        .lock()
                        .ok()
                        .and_then(|mut map| map.remove(&id));
                    if let Some(tx) = sender {
                        let _ = tx.send(result);
                    }
                }
                "emit" => {
                    let channel = message
                        .get("channel")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let args = message.get("args").cloned().unwrap_or_else(|| json!([]));
                    let _ = app_handle.emit(
                        "backend-event",
                        json!({ "channel": channel, "args": args }),
                    );
                }
                _ => {}
            }
        }

        // stdout closed: sidecar is gone.
        if !thread_state.shutting_down.load(Ordering::SeqCst) {
            let _ = app_handle.emit(
                "backend-event",
                json!({ "channel": "backend:crashed", "args": [] }),
            );
            let app_for_dialog = app_handle.clone();
            let state_for_dialog = thread_state.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(250));
                if state_for_dialog.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                rfd::MessageDialog::new()
                    .set_level(rfd::MessageLevel::Error)
                    .set_title("EliteLauncher")
                    .set_description(
                        "Процесс ядра приложения неожиданно завершился.\nПодробности — в logs\\backend.log в папке данных лаунчера.",
                    )
                    .set_buttons(rfd::MessageButtons::Ok)
                    .show();
                app_for_dialog.exit(1);
            });
        }
    });

    Ok(())
}

fn handle_call(app: &AppHandle, state: &Arc<BackendState>, message: Value) {
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let method = message
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let result = host::dispatch(app, state, &method, params);
    let reply = match result {
        Ok(value) => json!({ "type": "call_result", "id": id, "ok": true, "result": value }),
        Err(error) => json!({ "type": "call_result", "id": id, "ok": false, "error": error }),
    };
    state.send(&reply);
}

fn invoke_blocking(
    state: &Arc<BackendState>,
    channel: &str,
    args: Vec<Value>,
) -> Result<Value, String> {
    if !state.wait_ready(Duration::from_secs(60)) {
        return Err("Ядро приложения не успело запуститься".into());
    }
    let id = state.next_id.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel::<Value>();
    state
        .pending_invokes
        .lock()
        .map_err(|_| "state poisoned".to_string())?
        .insert(id, tx);
    let sent = state.send(&json!({ "type": "invoke", "id": id, "channel": channel, "args": args }));
    if !sent {
        state.pending_invokes.lock().ok().map(|mut map| map.remove(&id));
        return Err("Ядро приложения недоступно".into());
    }
    rx.recv().map_err(|_| "Ядро приложения завершилось".to_string())
}

#[tauri::command]
pub async fn backend_invoke(
    window: tauri::WebviewWindow,
    app: AppHandle,
    channel: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("forbidden".into());
    }
    let state = app.state::<Arc<BackendState>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || invoke_blocking(&state, &channel, args))
        .await
        .map_err(|e| format!("invoke task failed: {e}"))?
}

#[tauri::command]
pub fn frontend_ready(window: tauri::WebviewWindow, app: AppHandle) {
    if window.label() != "main" {
        return;
    }
    send_host_event(&app, "window-ready-to-show", Value::Null);
}

// ---------------------------------------------------------------------------
// File staging for HTML5 drag & drop / file inputs
// ---------------------------------------------------------------------------

fn sanitize_component(part: &str) -> String {
    let cleaned: String = part
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\' => '_',
            c if (c as u32) < 0x20 => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    let final_name = if trimmed.is_empty() {
        "_".to_string()
    } else {
        trimmed
    };
    final_name.chars().take(120).collect()
}

fn sanitize_rel(rel: &str) -> Result<Vec<String>, String> {
    let mut parts = Vec::new();
    for raw in rel.split(['/', '\\']) {
        if raw.is_empty() || raw == "." {
            continue;
        }
        if raw == ".." {
            return Err("invalid relative path".into());
        }
        parts.push(sanitize_component(raw));
    }
    if parts.is_empty() {
        return Err("empty relative path".into());
    }
    if parts.len() > 32 {
        return Err("path too deep".into());
    }
    Ok(parts)
}

fn validate_batch(batch_id: &str) -> Result<(), String> {
    if batch_id.is_empty()
        || batch_id.len() > 64
        || !batch_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("invalid batch id".into());
    }
    Ok(())
}

fn stage_path(
    state: &BackendState,
    batch_id: &str,
    root: u32,
    rel: &str,
) -> Result<PathBuf, String> {
    validate_batch(batch_id)?;
    if root > 100_000 {
        return Err("invalid root index".into());
    }
    let parts = sanitize_rel(rel)?;
    let mut path = PathBuf::from(&state.info.temp_dir)
        .join("EliteLauncher-drops")
        .join(batch_id)
        .join(root.to_string());
    for part in parts {
        path.push(part);
    }
    Ok(path)
}

fn open_key(batch_id: &str, root: u32, rel: &str) -> String {
    format!("{batch_id}\u{0}{root}\u{0}{rel}")
}

fn base64_decode(data: &str) -> Result<Vec<u8>, String> {
    B64.decode(data).map_err(|e| format!("invalid base64: {e}"))
}

#[tauri::command]
pub async fn stage_begin(
    state: State<'_, Arc<BackendState>>,
    batch_id: String,
) -> Result<(), String> {
    validate_batch(&batch_id)?;
    let dir = PathBuf::from(&state.info.temp_dir)
        .join("EliteLauncher-drops")
        .join(&batch_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn stage_mkdir(
    state: State<'_, Arc<BackendState>>,
    batch_id: String,
    root: u32,
    rel: String,
) -> Result<String, String> {
    let path = stage_path(&state, &batch_id, root, &rel)?;
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn stage_start(
    state: State<'_, Arc<BackendState>>,
    batch_id: String,
    root: u32,
    rel: String,
) -> Result<(), String> {
    let path = stage_path(&state, &batch_id, root, &rel)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let file = File::create(&path).map_err(|e| e.to_string())?;
    state
        .open_files
        .lock()
        .map_err(|_| "state poisoned".to_string())?
        .insert(open_key(&batch_id, root, &rel), file);
    Ok(())
}

#[tauri::command]
pub async fn stage_chunk(
    state: State<'_, Arc<BackendState>>,
    batch_id: String,
    root: u32,
    rel: String,
    data: String,
) -> Result<(), String> {
    let bytes = base64_decode(&data)?;
    let key = open_key(&batch_id, root, &rel);
    let mut guard = state
        .open_files
        .lock()
        .map_err(|_| "state poisoned".to_string())?;
    if let Some(file) = guard.get_mut(&key) {
        return file.write_all(&bytes).map_err(|e| e.to_string());
    }
    drop(guard);
    let path = stage_path(&state, &batch_id, root, &rel)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn stage_finish(
    state: State<'_, Arc<BackendState>>,
    batch_id: String,
    root: u32,
    rel: String,
) -> Result<String, String> {
    let key = open_key(&batch_id, root, &rel);
    if let Ok(mut guard) = state.open_files.lock() {
        guard.remove(&key);
    }
    let path = stage_path(&state, &batch_id, root, &rel)?;
    Ok(path.to_string_lossy().to_string())
}
