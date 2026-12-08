//! File-permission hardening for the SQLite database file and its WAL side files.

use std::fs::{self, DirBuilder, OpenOptions, Permissions};
use std::io::ErrorKind;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::str::FromStr;

use sqlx::sqlite::SqliteConnectOptions;

use super::DbError;

fn io_err(context: String) -> impl FnOnce(std::io::Error) -> DbError {
    move |source| DbError::Io { context, source }
}

/// The on-disk file sqlx will open for `url`, or `None` for in-memory databases.
/// Uses sqlx's own parser so the file we pre-create is exactly the one it opens.
pub(super) fn db_file(url: &url::Url) -> Result<Option<PathBuf>, DbError> {
    let memory = url.query_pairs().any(|(k, v)| k == "mode" && v == "memory");
    let opts = SqliteConnectOptions::from_str(url.as_str())?;
    let file = opts.get_filename();
    // `:memory:` is rewritten by sqlx to `file:sqlx-in-memory-<n>`.
    if memory
        || file.as_os_str().is_empty()
        || file.to_string_lossy().starts_with("file:sqlx-in-memory-")
    {
        return Ok(None);
    }
    Ok(Some(file.to_path_buf()))
}

/// A missing parent directory is created with mode 0700; an existing directory keeps its
/// mode. A missing database file is created with mode 0600.
pub(super) fn prepare(file: &Path) -> Result<(), DbError> {
    let dir = match file.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    if !dir.exists() {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(io_err(format!("create db directory {}", dir.display())))?;
        // umask may have narrowed the mode further; make it exactly 0700.
        fs::set_permissions(dir, Permissions::from_mode(0o700))
            .map_err(io_err(format!("chmod db directory {}", dir.display())))?;
    }
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(file)
    {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(io_err(format!("create db file {}", file.display()))(e)),
    }
}

/// Once the pool is open, set the main file and any `-wal` / `-shm` siblings that exist to
/// 0600, including files that were already there before startup.
pub(super) fn tighten(file: &Path) -> Result<(), DbError> {
    let name = file.as_os_str();
    for suffix in ["", "-wal", "-shm"] {
        let mut p = name.to_os_string();
        p.push(suffix);
        let p = PathBuf::from(p);
        if p.exists() {
            fs::set_permissions(&p, Permissions::from_mode(0o600))
                .map_err(io_err(format!("chmod {}", p.display())))?;
        }
    }
    Ok(())
}
