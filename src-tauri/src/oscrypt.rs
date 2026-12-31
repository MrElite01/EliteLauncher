//! Chromium OSCrypt compatible key management.
//!
//! The AES-256-GCM encryption itself happens in the Node sidecar
//! (`src/main/tauri/oscrypt.ts`); Rust only unwraps / creates the 32-byte key
//! stored DPAPI-protected in `%APPDATA%\EliteLauncher\Local State`. That keeps
//! tokens written by the previous Electron build readable.

use std::fs;
use std::path::Path;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;

use crate::winutil::{dpapi_protect, dpapi_unprotect};

pub fn load_or_create_key(app_data: &str) -> Option<[u8; 32]> {
    let dir = Path::new(app_data).join("EliteLauncher");
    let _ = fs::create_dir_all(&dir);
    let local_state = dir.join("Local State");
    let mut json: serde_json::Value = fs::read_to_string(&local_state)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| serde_json::json!({}));

    if let Some(encoded) = json
        .pointer("/os_crypt/encrypted_key")
        .and_then(|value| value.as_str())
    {
        if let Ok(raw) = B64.decode(encoded) {
            let blob: &[u8] = if raw.starts_with(b"DPAPI") {
                &raw[5..]
            } else {
                &raw[..]
            };
            if let Ok(key) = dpapi_unprotect(blob) {
                if key.len() == 32 {
                    let mut out = [0u8; 32];
                    out.copy_from_slice(&key);
                    return Some(out);
                }
            }
        }
    }

    // No usable key yet: create one the same way Chromium/Electron does.
    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let protected = dpapi_protect(&key).ok()?;
    let mut raw = Vec::with_capacity(5 + protected.len());
    raw.extend_from_slice(b"DPAPI");
    raw.extend_from_slice(&protected);
    let encoded = B64.encode(&raw);

    if !json.is_object() {
        json = serde_json::json!({});
    }
    let root = json.as_object_mut()?;
    let crypt = root
        .entry("os_crypt")
        .or_insert_with(|| serde_json::json!({}));
    if let Some(crypt_obj) = crypt.as_object_mut() {
        crypt_obj.insert(
            "encrypted_key".into(),
            serde_json::Value::String(encoded),
        );
    } else {
        *crypt = serde_json::json!({ "encrypted_key": encoded });
    }
    let _ = fs::write(
        &local_state,
        serde_json::to_string(&json).unwrap_or_else(|_| "{}".into()),
    );
    Some(key)
}
