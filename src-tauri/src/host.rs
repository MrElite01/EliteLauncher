//! Native host: window shell, dialogs, tray, images, shell, notifications.
//!
//! The TypeScript backend runs as a Node sidecar and asks this Rust host for
//! everything that used to be provided by Electron.

use std::borrow::Cow;
use std::fs;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use image::imageops::FilterType;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;

use crate::backend::{send_host_event, BackendState};

pub const APP_NAME: &str = "EliteLauncher";
const DEFAULT_WINDOW_WIDTH: f64 = 775.0;
const DEFAULT_WINDOW_HEIGHT: f64 = 700.0;
const MIN_WINDOW_WIDTH: f64 = 775.0;
const MIN_WINDOW_HEIGHT: f64 = 700.0;
const TRAY_ID: &str = "main";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRect {
    pub work_area: Rect,
    pub bounds: Rect,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub app_name: String,
    pub app_version: String,
    pub packaged: bool,
    pub dev: bool,
    pub exe_path: String,
    pub app_path: String,
    pub resources_path: String,
    pub user_data: String,
    pub app_data: String,
    pub temp_dir: String,
    pub home: String,
    pub desktop: String,
    pub downloads: String,
    pub documents: String,
    pub pictures: String,
    pub locale: String,
    pub preferred_languages: Vec<String>,
    pub webview_version: Option<String>,
    pub tauri_version: String,
    pub oscrypt_key: String,
    pub displays: Vec<DisplayRect>,
    pub window: WindowBounds,
    pub window_maximized: bool,
    pub argv: Vec<String>,
    pub renderer_url: String,
}

struct SavedWindow {
    x: Option<f64>,
    y: Option<f64>,
    width: f64,
    height: f64,
    maximized: bool,
}

fn load_window_state(user_data: &str) -> SavedWindow {
    let fallback = SavedWindow {
        x: None,
        y: None,
        width: DEFAULT_WINDOW_WIDTH,
        height: DEFAULT_WINDOW_HEIGHT,
        maximized: false,
    };
    let text = match fs::read_to_string(Path::new(user_data).join("config.json")) {
        Ok(text) => text,
        Err(_) => return fallback,
    };
    let json: Value = match serde_json::from_str(&text) {
        Ok(json) => json,
        Err(_) => return fallback,
    };
    let window = match json.get("window") {
        Some(window) => window,
        None => return fallback,
    };
    let num = |key: &str| window.get(key).and_then(|v| v.as_f64()).filter(|v| v.is_finite());
    let width = num("width")
        .map(|v| v.round().clamp(MIN_WINDOW_WIDTH, 100_000.0))
        .unwrap_or(DEFAULT_WINDOW_WIDTH);
    let height = num("height")
        .map(|v| v.round().clamp(MIN_WINDOW_HEIGHT, 100_000.0))
        .unwrap_or(DEFAULT_WINDOW_HEIGHT);
    SavedWindow {
        x: num("x").map(|v| v.round()),
        y: num("y").map(|v| v.round()),
        width,
        height,
        maximized: window
            .get("maximized")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
    }
}

fn is_allowed_url(url: &tauri::Url, dev: bool) -> bool {
    if url.scheme() == "about" || url.scheme() == "data" || url.scheme() == "blob" {
        return true;
    }
    if dev {
        return url.scheme() == "http"
            && url.host_str() == Some("localhost")
            && url.port() == Some(5173);
    }
    (url.scheme() == "http" || url.scheme() == "https") && url.host_str() == Some("tauri.localhost")
}

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(TRAY_ID)
        .ok_or_else(|| "Окно приложения недоступно".to_string())
}

/// Pushes the cached window state to the sidecar.
pub fn emit_window_state(app: &AppHandle, state: &Arc<BackendState>) {
    let win = match app.get_webview_window(TRAY_ID) {
        Some(win) => win,
        None => return,
    };
    let maximized = win.is_maximized().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    let visible = win.is_visible().unwrap_or(false);
    let scale = win.scale_factor().unwrap_or(1.0);
    let mut bounds = match state.normal_bounds.lock() {
        Ok(guard) => guard.clone(),
        Err(_) => return,
    };
    if !maximized && !minimized && visible {
        if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
            let w = (size.width as f64 / scale).round();
            let h = (size.height as f64 / scale).round();
            if w >= 100.0 && h >= 100.0 {
                bounds = WindowBounds {
                    x: (pos.x as f64 / scale).round(),
                    y: (pos.y as f64 / scale).round(),
                    width: w,
                    height: h,
                };
                if let Ok(mut guard) = state.normal_bounds.lock() {
                    *guard = bounds.clone();
                }
            }
        }
    }
    state.push_host_event(
        app,
        "window-state",
        json!({
            "x": bounds.x,
            "y": bounds.y,
            "width": bounds.width,
            "height": bounds.height,
            "maximized": maximized,
            "minimized": minimized,
            "focused": focused,
            "visible": visible,
        }),
    );
}

fn monitors_to_displays(win: &WebviewWindow) -> Vec<DisplayRect> {
    let monitors = win.available_monitors().unwrap_or_default();
    let mut displays = Vec::new();
    for monitor in &monitors {
        let sf = monitor.scale_factor();
        let pos = monitor.position();
        let size = monitor.size();
        let wa = monitor.work_area();
        displays.push(DisplayRect {
            work_area: Rect {
                x: wa.position.x as f64 / sf,
                y: wa.position.y as f64 / sf,
                width: wa.size.width as f64 / sf,
                height: wa.size.height as f64 / sf,
            },
            bounds: Rect {
                x: pos.x as f64 / sf,
                y: pos.y as f64 / sf,
                width: size.width as f64 / sf,
                height: size.height as f64 / sf,
            },
        });
    }
    displays
}

fn bounds_visible(displays: &[DisplayRect], x: f64, y: f64, w: f64, h: f64) -> bool {
    displays.iter().any(|d| {
        let a = &d.work_area;
        x < a.x + a.width && x + w > a.x && y < a.y + a.height && y + h > a.y
    })
}

/// Creates the main window, builds host info, stores shared state and starts
/// the Node sidecar.
pub fn setup(app: &AppHandle) -> Result<(), String> {
    let app_data = std::env::var("APPDATA").map_err(|_| "APPDATA is not set".to_string())?;
    let user_data = Path::new(&app_data).join(APP_NAME);
    fs::create_dir_all(&user_data).map_err(|e| e.to_string())?;
    let user_data_str = user_data.to_string_lossy().to_string();

    let saved = load_window_state(&user_data_str);
    let dev = cfg!(debug_assertions);

    let win = WebviewWindowBuilder::new(app, TRAY_ID, WebviewUrl::App("index.html".into()))
        .title(APP_NAME)
        .inner_size(saved.width, saved.height)
        .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        .decorations(false)
        .resizable(true)
        .maximizable(true)
        .minimizable(true)
        .closable(true)
        .visible(false)
        .shadow(true)
        // The native drag-drop handler replaces WebView2's drop target and
        // disables HTML5 drag and drop on Windows. Keep WebView2's handler so
        // drag and drop inside the renderer (instances, groups, accounts)
        // works; OS file drops arrive as DOM drop events and are staged by the
        // renderer bridge.
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            if is_allowed_url(url, dev) {
                return true;
            }
            if url.scheme() == "http" || url.scheme() == "https" {
                let _ = open::that_detached(url.as_str());
            }
            false
        })
        .build()
        .map_err(|e| e.to_string())?;

    let displays = monitors_to_displays(&win);
    let width = saved.width.clamp(MIN_WINDOW_WIDTH, 100_000.0);
    let height = saved.height.clamp(MIN_WINDOW_HEIGHT, 100_000.0);

    let (x, y) = match (saved.x, saved.y) {
        (Some(x), Some(y)) if bounds_visible(&displays, x, y, width, height) => (x, y),
        _ => {
            let primary = displays
                .first()
                .map(|d| d.work_area.clone())
                .unwrap_or(Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 1280.0,
                    height: 800.0,
                });
            (
                primary.x + ((primary.width - width) / 2.0).max(0.0),
                primary.y + ((primary.height - height) / 2.0).max(0.0),
            )
        }
    };
    let _ = win.set_size(LogicalSize::new(width, height));
    let _ = win.set_position(LogicalPosition::new(x, y));

    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| Path::new(".").to_path_buf());
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let project_root = manifest_dir
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| manifest_dir.to_path_buf());

    // In a packaged build the NSIS installer lays out:
    //   <install>\EliteLauncher.exe
    //   <install>\resources\backend\{node.exe,backend.cjs}
    //   <install>\resources\resources\*   (runtime assets: icon.png, forge, ...)
    //   <install>\resources\installer-language.txt
    // In dev the staged assets live in src-tauri/resources/{backend,resources}.
    let (app_path, resources_path) = if dev {
        (
            project_root.to_string_lossy().to_string(),
            manifest_dir.join("resources").to_string_lossy().to_string(),
        )
    } else {
        (
            exe_dir.to_string_lossy().to_string(),
            exe_dir.join("resources").to_string_lossy().to_string(),
        )
    };

    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let home_path = Path::new(&home);
    let known = |name: &str| home_path.join(name).to_string_lossy().to_string();

    let oscrypt_key = crate::oscrypt::load_or_create_key(&app_data)
        .map(|key| B64.encode(key))
        .unwrap_or_default();

    let info = HostInfo {
        app_name: APP_NAME.to_string(),
        app_version: app.package_info().version.to_string(),
        packaged: !dev,
        dev,
        exe_path: exe.to_string_lossy().to_string(),
        app_path,
        resources_path,
        user_data: user_data_str.clone(),
        app_data: app_data.clone(),
        temp_dir: std::env::temp_dir().to_string_lossy().to_string(),
        home: home.clone(),
        desktop: known("Desktop"),
        downloads: known("Downloads"),
        documents: known("Documents"),
        pictures: known("Pictures"),
        locale: crate::winutil::user_locale(),
        preferred_languages: crate::winutil::preferred_languages(),
        webview_version: crate::winutil::webview2_version(),
        tauri_version: "2".to_string(),
        oscrypt_key,
        displays,
        window: WindowBounds {
            x,
            y,
            width,
            height,
        },
        window_maximized: saved.maximized,
        argv: std::env::args().collect(),
        renderer_url: if dev {
            "http://localhost:5173".to_string()
        } else {
            "http://tauri.localhost".to_string()
        },
    };

    let state = crate::backend::init_state(app, info)?;

    let app_events = app.clone();
    let state_events = state.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if state_events.shutting_down.load(Ordering::SeqCst) {
                return;
            }
            send_host_event(&app_events, "window-close-requested", Value::Null);
        }
        WindowEvent::Resized(_)
        | WindowEvent::Moved(_)
        | WindowEvent::Focused(_)
        | WindowEvent::ScaleFactorChanged { .. } => {
            emit_window_state(&app_events, &state_events);
        }
        _ => {}
    });

    crate::backend::spawn_backend(app, &state)?;

    // Safety net: never leave the user with an invisible window if the
    // renderer failed before announcing itself.
    let app_fallback = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(12_000));
        if let Some(win) = app_fallback.get_webview_window(TRAY_ID) {
            if !win.is_visible().unwrap_or(true) {
                let _ = win.show();
                let _ = win.set_focus();
                if let Some(state) = app_fallback.try_state::<Arc<BackendState>>() {
                    emit_window_state(&app_fallback, &state);
                }
            }
        }
    });

    Ok(())
}

fn str_param<'a>(params: &'a Value, key: &str) -> &'a str {
    params.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

fn build_tray_menu(app: &AppHandle, items: Option<&Value>) -> Result<Menu<tauri::Wry>, String> {
    let mut builder = MenuBuilder::new(app);
    if let Some(array) = items.and_then(|v| v.as_array()) {
        for item in array {
            let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("normal");
            if kind == "separator" {
                let separator = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
                builder = builder.item(&separator);
                continue;
            }
            let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let label = item.get("label").and_then(|v| v.as_str()).unwrap_or("");
            let enabled = item
                .get("enabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let mut menu_item = MenuItemBuilder::with_id(id.to_string(), label);
            if !enabled {
                menu_item = menu_item.enabled(false);
            }
            let menu_item = menu_item.build(app).map_err(|e| e.to_string())?;
            builder = builder.item(&menu_item);
        }
    }
    builder.build().map_err(|e| e.to_string())
}

fn load_tray_icon(path: &Path) -> Result<tauri::image::Image<'static>, String> {
    let img = image::open(path).map_err(|e| e.to_string())?;
    let rgba = img.to_rgba8();
    let resized = image::imageops::resize(&rgba, 16, 16, FilterType::Lanczos3);
    Ok(tauri::image::Image::new_owned(resized.into_raw(), 16, 16))
}

fn dialog_base(params: &Value) -> rfd::FileDialog {
    let mut dialog = rfd::FileDialog::new();
    let title = str_param(params, "title");
    if !title.is_empty() {
        dialog = dialog.set_title(title);
    }
    let default_path = str_param(params, "defaultPath");
    if !default_path.is_empty() {
        let path = Path::new(default_path);
        if path.is_dir() {
            dialog = dialog.set_directory(path);
        } else if let Some(parent) = path.parent() {
            if parent.is_dir() {
                dialog = dialog.set_directory(parent);
            }
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                dialog = dialog.set_file_name(name);
            }
        }
    }
    if let Some(filters) = params.get("filters").and_then(|v| v.as_array()) {
        for filter in filters {
            let name = filter.get("name").and_then(|v| v.as_str()).unwrap_or("Files");
            let extensions: Vec<String> = filter
                .get("extensions")
                .and_then(|v| v.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|ext| ext.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            if !extensions.is_empty() {
                dialog = dialog.add_filter(name, &extensions);
            }
        }
    }
    dialog
}

fn dialog_open(params: &Value) -> Value {
    let properties: Vec<String> = params
        .get("properties")
        .and_then(|v| v.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|p| p.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let has = |name: &str| properties.iter().any(|p| p == name);
    let directory = has("openDirectory");
    let multiple = has("multiSelections");
    let dialog = dialog_base(params);
    let picked: Vec<String> = if directory {
        if multiple {
            dialog
                .pick_folders()
                .unwrap_or_default()
                .into_iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect()
        } else {
            dialog
                .pick_folder()
                .into_iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect()
        }
    } else if multiple {
        dialog
            .pick_files()
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect()
    } else {
        dialog
            .pick_file()
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect()
    };
    json!({
        "canceled": picked.is_empty(),
        "filePaths": picked,
    })
}

fn dialog_save(params: &Value) -> Value {
    let picked = dialog_base(params).save_file();
    match picked {
        Some(path) => json!({
            "canceled": false,
            "filePath": path.to_string_lossy().to_string(),
        }),
        None => json!({ "canceled": true, "filePath": null }),
    }
}

fn image_thumbnail(params: &Value) -> Result<Value, String> {
    let path = params.get("path").and_then(|v| v.as_str());
    let data_base64 = params.get("dataBase64").and_then(|v| v.as_str());
    let decoded = if let Some(path) = path {
        image::open(path)
    } else if let Some(data) = data_base64 {
        let bytes = B64.decode(data).map_err(|e| e.to_string())?;
        image::load_from_memory(&bytes)
    } else {
        return Err("Не указан источник изображения".into());
    };
    let img = match decoded {
        Ok(img) => img,
        Err(_) => return Ok(json!({ "ok": false })),
    };
    let (width, height) = (img.width(), img.height());
    if width == 0 || height == 0 {
        return Ok(json!({ "ok": false }));
    }
    let max_side = params.get("maxSide").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let target_width = params.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let target_height = params.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;

    let mut out = img;
    let mut out_w = width;
    let mut out_h = height;
    if max_side > 0 && width.max(height) > max_side {
        let scale = max_side as f64 / width.max(height) as f64;
        out_w = ((width as f64 * scale).round() as u32).max(1);
        out_h = ((height as f64 * scale).round() as u32).max(1);
        out = out.resize_exact(out_w, out_h, FilterType::Lanczos3);
    } else if target_width > 0 && width > target_width {
        out_w = target_width;
        out_h = ((height as f64 * target_width as f64 / width as f64).round() as u32).max(1);
        out = out.resize_exact(out_w, out_h, FilterType::Lanczos3);
    } else if target_height > 0 && height > target_height {
        out_h = target_height;
        out_w = ((width as f64 * target_height as f64 / height as f64).round() as u32).max(1);
        out = out.resize_exact(out_w, out_h, FilterType::Lanczos3);
    }
    let mut buffer = Vec::new();
    out.write_to(
        &mut std::io::Cursor::new(&mut buffer),
        image::ImageFormat::Png,
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({
        "ok": true,
        "pngBase64": B64.encode(&buffer),
        "width": width,
        "height": height,
        "outWidth": out_w,
        "outHeight": out_h,
    }))
}

fn image_copy_to_clipboard(params: &Value) -> Result<Value, String> {
    let path = str_param(params, "path");
    if path.is_empty() {
        return Err("Не указан файл изображения".into());
    }
    let img = image::open(path).map_err(|_| "Не удалось прочитать изображение".to_string())?;
    let rgba = img.to_rgba8();
    let (width, height) = (rgba.width() as usize, rgba.height() as usize);
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard
        .set_image(arboard::ImageData {
            width,
            height,
            bytes: Cow::Owned(rgba.into_raw()),
        })
        .map_err(|e| e.to_string())?;
    Ok(json!(null))
}

pub fn dispatch(
    app: &AppHandle,
    state: &Arc<BackendState>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    match method {
        "window.show" => {
            let win = main_window(app)?;
            let _ = win.show();
            let _ = win.set_focus();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.hide" => {
            let win = main_window(app)?;
            let _ = win.hide();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.focus" => {
            let win = main_window(app)?;
            let _ = win.set_focus();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.minimize" => {
            let win = main_window(app)?;
            let _ = win.minimize();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.restore" => {
            let win = main_window(app)?;
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.maximize" => {
            let win = main_window(app)?;
            let _ = win.maximize();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.unmaximize" => {
            let win = main_window(app)?;
            let _ = win.unmaximize();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "window.destroy" => {
            let win = main_window(app)?;
            let _ = win.hide();
            emit_window_state(app, state);
            Ok(json!(null))
        }
        "app.setLoginItem" => {
            let enabled = params
                .get("enabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let path = str_param(&params, "path");
            crate::winutil::set_login_item(enabled, path)?;
            Ok(json!(null))
        }
        "app.quit" => {
            let app_handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(120));
                if let Some(state) = app_handle.try_state::<Arc<BackendState>>() {
                    state.shutting_down.store(true, Ordering::SeqCst);
                    state.shutdown_child();
                }
                app_handle.exit(0);
            });
            Ok(json!(null))
        }
        "theme.set" => {
            let source = str_param(&params, "source");
            if let Ok(win) = main_window(app) {
                let theme = match source {
                    "dark" => Some(Theme::Dark),
                    "light" => Some(Theme::Light),
                    _ => None,
                };
                let _ = win.set_theme(theme);
            }
            Ok(json!(null))
        }
        "shell.openExternal" => {
            let url = str_param(&params, "url");
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return Err("Разрешены только http(s)-ссылки.".into());
            }
            open::that_detached(url).map_err(|e| e.to_string())?;
            Ok(json!(null))
        }
        "shell.openPath" => {
            let path = str_param(&params, "path");
            if path.is_empty() {
                return Err("Пустой путь".into());
            }
            open::that_detached(path).map_err(|e| e.to_string())?;
            Ok(json!(null))
        }
        "dialog.open" => Ok(dialog_open(&params)),
        "dialog.save" => Ok(dialog_save(&params)),
        "dialog.errorBox" => {
            let title = str_param(&params, "title");
            let content = str_param(&params, "content");
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Error)
                .set_title(if title.is_empty() { APP_NAME } else { title })
                .set_description(content)
                .set_buttons(rfd::MessageButtons::Ok)
                .show();
            Ok(json!(null))
        }
        "notify" => {
            let title = str_param(&params, "title");
            let body = str_param(&params, "body");
            app.notification()
                .builder()
                .title(title)
                .body(body)
                .show()
                .map_err(|e| e.to_string())?;
            Ok(json!(null))
        }
        "tray.create" => {
            let icon_path = str_param(&params, "iconPath");
            let tooltip = params
                .get("tooltip")
                .and_then(|v| v.as_str())
                .unwrap_or(APP_NAME);
            let icon = load_tray_icon(Path::new(icon_path))?;
            let menu = build_tray_menu(app, params.get("items"))?;
            let _ = app.remove_tray_by_id(TRAY_ID);
            TrayIconBuilder::with_id(TRAY_ID)
                .icon(icon)
                .tooltip(tooltip)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    send_host_event(app, "tray-menu", json!({ "id": event.id().0 }));
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } => {
                        send_host_event(tray.app_handle(), "tray-click", Value::Null);
                    }
                    TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        send_host_event(tray.app_handle(), "tray-double-click", Value::Null);
                    }
                    _ => {}
                })
                .build(app)
                .map_err(|e| e.to_string())?;
            state.tray_active.store(true, Ordering::SeqCst);
            Ok(json!(null))
        }
        "tray.setMenu" => {
            let Some(tray) = app.tray_by_id(TRAY_ID) else {
                return Ok(json!(null));
            };
            let menu = build_tray_menu(app, params.get("items"))?;
            tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
            Ok(json!(null))
        }
        "tray.setTooltip" => {
            if let Some(tray) = app.tray_by_id(TRAY_ID) {
                let tooltip = str_param(&params, "tooltip");
                let _ = tray.set_tooltip(Some(tooltip));
            }
            Ok(json!(null))
        }
        "tray.destroy" => {
            let _ = app.remove_tray_by_id(TRAY_ID);
            state.tray_active.store(false, Ordering::SeqCst);
            Ok(json!(null))
        }
        "image.thumbnail" => image_thumbnail(&params),
        "image.copyToClipboard" => image_copy_to_clipboard(&params),
        other => Err(format!("Неизвестный метод хоста: {other}")),
    }
}
