use std::{
    ffi::{OsStr, OsString},
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::{
            Shell::{
                Common::COMDLG_FILTERSPEC, FileSaveDialog, IFileSaveDialog, IShellItem,
                SHCreateItemFromParsingName, ShellExecuteW, FOS_DONTADDTORECENT, FOS_FILEMUSTEXIST,
                FOS_FORCEFILESYSTEM, FOS_NOREADONLYRETURN, FOS_NOTESTFILECREATE, FOS_NOVALIDATE,
                FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, SIGDN_FILESYSPATH,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain([0]).collect()
}

struct Apartment;

impl Apartment {
    fn enter() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

pub fn save_as(
    owner: isize,
    directory: &Path,
    filename: &OsStr,
    extension: &str,
) -> Result<Option<PathBuf>, String> {
    let show = || -> windows::core::Result<Option<PathBuf>> {
        let _apartment = Apartment::enter()?;
        let directory = wide(directory.as_os_str());
        let filename = wide(filename);
        let extension_name = wide(OsStr::new(extension));
        let label = wide(OsStr::new(&extension.to_uppercase()));
        let pattern = wide(OsStr::new(&format!("*.{extension}")));
        // The Shell collects a path. AudioBox handles directory creation, write checks and overwrite confirmation.
        unsafe {
            let dialog: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
            let flags = dialog.GetOptions()?
                | FOS_FORCEFILESYSTEM
                | FOS_NOTESTFILECREATE
                | FOS_NOVALIDATE
                | FOS_DONTADDTORECENT;
            dialog.SetOptions(
                flags
                    & !(FOS_FILEMUSTEXIST
                        | FOS_OVERWRITEPROMPT
                        | FOS_NOREADONLYRETURN
                        | FOS_PATHMUSTEXIST),
            )?;
            dialog.SetTitle(w!("保存音频"))?;
            dialog.SetFileTypes(&[COMDLG_FILTERSPEC {
                pszName: PCWSTR(label.as_ptr()),
                pszSpec: PCWSTR(pattern.as_ptr()),
            }])?;
            dialog.SetDefaultExtension(PCWSTR(extension_name.as_ptr()))?;
            let folder: IShellItem = SHCreateItemFromParsingName(PCWSTR(directory.as_ptr()), None)?;
            dialog.SetFolder(&folder)?;
            dialog.SetFileName(PCWSTR(filename.as_ptr()))?;
            if let Err(error) = dialog.Show(Some(HWND(owner as _))) {
                return if error.code() == ERROR_CANCELLED.to_hresult() {
                    Ok(None)
                } else {
                    Err(error)
                };
            }
            let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = PathBuf::from(OsString::from_wide(name.as_wide()));
            CoTaskMemFree(Some(name.0.cast()));
            Ok(Some(path))
        }
    };
    show().map_err(|error| format!("无法使用 Windows 保存对话框。{error}"))
}

pub fn open_folder(directory: &Path) -> Result<(), String> {
    shell_open(directory.as_os_str(), "输出文件夹")
}

pub fn open_link(url: &str) -> Result<(), String> {
    if !url.starts_with("https://github.com/") {
        return Err("开源项目链接配置无效。".to_owned());
    }
    shell_open(OsStr::new(url), "项目链接")
}

fn shell_open(target: &OsStr, label: &str) -> Result<(), String> {
    let _apartment =
        Apartment::enter().map_err(|error| format!("无法初始化 Windows Shell。{error}"))?;
    let path = wide(target);
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    let code = result.0 as isize;
    if code <= 32 {
        return Err(format!("无法打开{label}（Windows Shell 错误 {code}）。"));
    }
    Ok(())
}
