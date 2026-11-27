#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod output;
mod project_links;
mod windows_dialog;

use engine::{Engine, Format, Progress};
use output::SaveAttempt;
use std::path::PathBuf;
use tauri::{ipc::Channel, AppHandle, Manager, RunEvent, Window};

#[tauri::command]
async fn convert_audio(
    app: AppHandle,
    path: PathBuf,
    format: Format,
    progress: Channel<Progress>,
) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Engine>().convert(&path, format, progress)
    })
    .await
    .map_err(|_| "后台转换任务已中断。".to_owned())?
}

#[tauri::command]
async fn save_directory_exists(directory: PathBuf) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || output::directory_exists(&directory))
        .await
        .map_err(|_| "保存目录检查已中断。".to_owned())?
}

#[tauri::command]
async fn create_save_directory(directory: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || output::create_directory(&directory))
        .await
        .map_err(|_| "创建目录已中断。".to_owned())?
}

#[tauri::command]
async fn choose_audio_destination(
    window: Window,
    app: AppHandle,
    id: u32,
    directory: PathBuf,
) -> Result<Option<PathBuf>, String> {
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("无法取得保存对话框的窗口。{error}"))?
        .0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        let (name, format) = app.state::<Engine>().save_name(id)?;
        output::check_writable(&directory)?;
        windows_dialog::save_as(hwnd, &directory, &name, format.extension())
    })
    .await
    .map_err(|_| "保存对话框已中断。".to_owned())?
}

#[tauri::command]
async fn save_audio(
    app: AppHandle,
    id: u32,
    destination: PathBuf,
    overwrite: bool,
) -> Result<SaveAttempt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Engine>().save(id, &destination, overwrite)
    })
    .await
    .map_err(|_| "保存任务已中断。".to_owned())?
}

#[tauri::command]
async fn open_output_folder(app: AppHandle, id: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = app.state::<Engine>().saved_directory(id)?;
        windows_dialog::open_folder(&directory)
    })
    .await
    .map_err(|_| "打开输出文件夹的操作已中断。".to_owned())?
}

#[tauri::command]
fn discard_audio(engine: tauri::State<'_, Engine>, id: u32) {
    engine.discard(id);
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Engine::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            convert_audio,
            save_directory_exists,
            create_save_directory,
            choose_audio_destination,
            save_audio,
            open_output_folder,
            project_links::open_project_link,
            discard_audio
        ])
        .build(tauri::generate_context!());

    match app {
        Ok(app) => app.run(|handle, event| {
            if matches!(event, RunEvent::Exit) {
                handle.state::<Engine>().close();
            }
        }),
        Err(_) => {
            use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
            let title: Vec<u16> = "AudioBox 音匣\0".encode_utf16().collect();
            let message: Vec<u16> = "AudioBox 无法启动。请使用 AudioBox 安装包修复 Microsoft Edge WebView2 运行环境后重试。\0"
                .encode_utf16()
                .collect();
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    message.as_ptr(),
                    title.as_ptr(),
                    MB_OK | MB_ICONERROR,
                );
            }
        }
    }
}
