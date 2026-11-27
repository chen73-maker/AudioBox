use serde::Serialize;
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile};

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveAttempt {
    Saved { directory: PathBuf },
    TargetExists,
    DirectoryMissing { directory: PathBuf },
}

pub fn directory_exists(path: &Path) -> Result<bool, String> {
    if !path.is_absolute() {
        return Err("请输入完整的保存目录路径，或点击“浏览”。".into());
    }
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => Ok(true),
        Ok(_) => Err("保存目录的名称已被文件占用，请选择另一个目录。".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io_message("无法访问保存目录", error)),
    }
}

pub fn create_directory(path: &Path) -> Result<(), String> {
    if !directory_exists(path)? {
        fs::create_dir_all(path).map_err(|error| io_message("无法创建保存目录", error))?;
    }
    Ok(())
}

pub fn check_writable(directory: &Path) -> Result<(), String> {
    if !directory_exists(directory)? {
        return Err("保存目录已失效，请重新选择或创建。".into());
    }
    let mut probe = create_temp_file(directory)
        .map_err(|error| write_message(directory, "无法在保存目录创建文件", error))?;
    probe
        .write_all(&[0])
        .and_then(|()| probe.flush())
        .map_err(|error| write_message(directory, "无法写入保存目录", error))?;
    probe
        .close()
        .map_err(|error| write_message(directory, "无法清理保存目录中的临时文件", error))
}

fn create_temp_file(directory: &Path) -> io::Result<NamedTempFile> {
    let mut system_error = None;
    let file = Builder::new()
        .prefix(".audiobox-")
        .make_in(directory, |path| {
            File::options()
                .read(true)
                .write(true)
                .create_new(true)
                .open(path)
                .inspect_err(|error| system_error = error.raw_os_error())
        });
    // Preserve the Windows error before tempfile attaches the path and discards the raw code.
    file.map_err(|error| system_error.map_or(error, io::Error::from_raw_os_error))
}

pub fn verify_file(path: &Path, expected_size: u64) -> bool {
    fs::metadata(path).is_ok_and(|file| file.is_file() && file.len() == expected_size)
}

fn io_message(action: &str, error: io::Error) -> String {
    let reason = match error.raw_os_error() {
        Some(5) => "Windows 拒绝访问，请检查写入权限、文件的只读属性或受控文件夹访问。",
        Some(32 | 33) => "目标文件正被其他程序占用，请关闭占用程序或更换文件名。",
        Some(39 | 112) => "磁盘空间不足，请释放空间或选择另一个目录。",
        Some(19) => "目标磁盘处于写保护状态。",
        Some(123 | 161 | 206) => "路径或文件名无效，或超过了系统长度限制。",
        Some(53 | 64 | 67) => "网络目录当前不可用，请确认连接或更换目录。",
        _ if error.kind() == io::ErrorKind::NotFound => "目录或文件已移动、删除或断开。",
        _ => return format!("{action}。{error}"),
    };
    let code = error
        .raw_os_error()
        .map(|code| format!("（系统错误 {code}）"))
        .unwrap_or_default();
    format!("{action}{code}。{reason}")
}

fn write_message(directory: &Path, action: &str, error: io::Error) -> String {
    if let Some(code @ (2 | 3)) = error.raw_os_error() {
        if directory_exists(directory) == Ok(true) {
            return format!(
                "{action}（系统错误 {code}）。保存目录存在。请检查 Windows 写入权限或 Windows 安全中心的“受控文件夹访问”。"
            );
        }
    }
    io_message(action, error)
}

pub fn save_file(
    source: &Path,
    size: u64,
    destination: &Path,
    extension: &str,
    overwrite: bool,
) -> Result<SaveAttempt, String> {
    if !destination.is_absolute() {
        return Err("请选择完整的音频保存路径。".into());
    }
    if !destination
        .extension()
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
    {
        return Err(format!("请选择扩展名为 .{extension} 的文件。"));
    }
    let directory = destination.parent().ok_or("请选择音频保存目录。")?;
    if !directory_exists(directory)? {
        return Ok(SaveAttempt::DirectoryMissing {
            directory: directory.to_owned(),
        });
    }

    match fs::symlink_metadata(destination) {
        Ok(metadata) if !metadata.is_file() => {
            return Err("目标名称已被目录或链接占用，请更换文件名。".into());
        }
        Ok(_) if !overwrite => return Ok(SaveAttempt::TargetExists),
        Ok(metadata) if metadata.permissions().readonly() => {
            return Err("同名文件为只读，请更改文件名或选择另一个目录。".into());
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(io_message("无法检查目标文件", error)),
    }

    let mut source = File::open(source).map_err(|_| "转换结果已不可读取，请重新转换。")?;
    let mut target = create_temp_file(directory)
        .map_err(|error| write_message(directory, "无法在保存目录创建文件", error))?;
    let copied = io::copy(&mut source, &mut target)
        .map_err(|error| write_message(directory, "无法写入音频", error))?;
    if copied != size {
        return Err("转换结果的大小已变化，请重新转换后保存。".into());
    }
    target
        .flush()
        .and_then(|()| target.as_file().sync_all())
        .map_err(|error| write_message(directory, "无法写入音频", error))?;

    let published = if overwrite {
        target.persist(destination)
    } else {
        target.persist_noclobber(destination)
    };
    match published {
        Ok(_) => {}
        Err(error) if !overwrite && error.error.kind() == io::ErrorKind::AlreadyExists => {
            return Ok(SaveAttempt::TargetExists);
        }
        Err(error) => return Err(write_message(directory, "无法提交音频文件", error.error)),
    }
    if !verify_file(destination, size) {
        return Err("保存后未能确认音频文件完整，请重新检查目标目录。".into());
    }
    Ok(SaveAttempt::Saved {
        directory: directory.to_owned(),
    })
}
