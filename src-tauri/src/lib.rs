mod backend;
mod host;
mod oscrypt;
mod winutil;

use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde_json::json;
use tauri::{Manager, RunEvent};

use backend::BackendState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            backend::send_host_event(app, "second-instance", json!({ "argv": argv }));
        }))
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            backend::backend_invoke,
            backend::frontend_ready,
            backend::stage_begin,
            backend::stage_mkdir,
            backend::stage_start,
            backend::stage_chunk,
            backend::stage_finish
        ])
        .setup(|app| {
            if let Err(error) = host::setup(app.handle()) {
                rfd::MessageDialog::new()
                    .set_level(rfd::MessageLevel::Error)
                    .set_title(host::APP_NAME)
                    .set_description(format!("Не удалось запустить приложение:\n{error}"))
                    .set_buttons(rfd::MessageButtons::Ok)
                    .show();
                std::process::exit(1);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building EliteLauncher");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<Arc<BackendState>>() {
                if !state.shutting_down.swap(true, Ordering::SeqCst) {
                    state.shutdown_child();
                }
            }
        }
    });
}
