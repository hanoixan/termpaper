mod echo_strip;
mod pty;
mod session;
mod shell;

use portable_pty::PtySize;
use session::SessionManager;
use std::io::Write;
use tauri::Manager;

#[tauri::command]
fn create_session(
    app_handle: tauri::AppHandle,
    state: tauri::State<SessionManager>,
    shell: Option<String>,
) -> Result<serde_json::Value, String> {
    let shell_path = shell.unwrap_or_else(|| shell::detect_shell());
    let session_id = uuid::Uuid::new_v4().to_string();

    let (session, reader, use_tcp) =
        pty::spawn_shell(&shell_path, 24, 80).map_err(|e| e.to_string())?;

    state.insert(session_id.clone(), session);
    pty::start_read_loop(app_handle, session_id.clone(), reader, use_tcp);

    Ok(serde_json::json!({
        "session_id": session_id,
        "use_tcp": use_tcp,
    }))
}

#[tauri::command]
fn write_to_pty(
    state: tauri::State<SessionManager>,
    session_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.with_session(&session_id, |session| {
        session.writer.write_all(&data).map_err(|e| e.to_string())?;
        session.writer.flush().map_err(|e| e.to_string())
    })?
}

#[tauri::command]
fn resize_pty(
    state: tauri::State<SessionManager>,
    session_id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    state.with_session(&session_id, |session| {
        session
            .master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())
    })?
}

#[tauri::command]
fn send_to_input_channel(
    state: tauri::State<SessionManager>,
    session_id: String,
    client_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.with_session(&session_id, |session| {
        session.send_to_input_channel(&client_id, &data)
    })?
}

#[tauri::command]
fn close_session(
    state: tauri::State<SessionManager>,
    session_id: String,
) -> Result<(), String> {
    if let Some(mut session) = state.remove(&session_id) {
        let _ = session.child.kill();
    }
    Ok(())
}

#[tauri::command]
fn list_shells() -> Vec<serde_json::Value> {
    shell::list_available_shells()
        .into_iter()
        .map(|(name, path)| serde_json::json!({ "name": name, "path": path }))
        .collect()
}

#[tauri::command]
fn mark_opted_in(
    state: tauri::State<SessionManager>,
    session_id: String,
) -> Result<(), String> {
    state.with_session(&session_id, |session| {
        session.opted_in = true;
    })
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(SessionManager::new())
        .invoke_handler(tauri::generate_handler![
            create_session,
            write_to_pty,
            send_to_input_channel,
            resize_pty,
            close_session,
            list_shells,
            mark_opted_in,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // Intercept Ctrl+C: kill child processes, then hard-exit to avoid
    // WebView2's window class unregistration race on Windows.
    let handle = app.handle().clone();
    ctrlc::set_handler(move || {
        let manager = handle.state::<SessionManager>();
        manager.kill_all();

        // Hard-terminate: skip atexit handlers where WebView2's
        // UnregisterClassW races and prints spurious errors.
        #[cfg(windows)]
        unsafe {
            extern "system" {
                fn TerminateProcess(handle: isize, exit_code: u32) -> i32;
                fn GetCurrentProcess() -> isize;
            }
            TerminateProcess(GetCurrentProcess(), 0);
        }

        #[cfg(not(windows))]
        std::process::exit(0);
    }).ok();

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            // Normal exit (window close, etc.): clean up child processes
            let manager = app_handle.state::<SessionManager>();
            manager.kill_all();
        }
    });
}
