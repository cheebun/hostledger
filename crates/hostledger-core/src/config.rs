//! Runtime configuration from `.env` and the process environment (Task 3).

use std::fmt;
use std::net::SocketAddr;
use std::path::PathBuf;

use url::Url;

const DEFAULT_DATABASE_URL: &str = "sqlite://./data/hostledger.db";
const DEFAULT_ADDR: &str = "127.0.0.1:8080";
const DEFAULT_ADMIN_EMAIL: &str = "admin@localhost";

pub struct Config {
    /// Fully resolved: `HOSTLEDGER_DB_USER`/`HOSTLEDGER_DB_PASSWORD` applied.
    pub database_url: String,
    pub addr: SocketAddr,
    pub behind_tls_proxy: bool,
    pub admin_email: String,
    pub admin_password: Option<String>,
    /// Only parsed here; `AppState::new` checks its contents.
    pub dashboard_dir: Option<PathBuf>,
}

/// Messages never echo `DATABASE_URL` or any password.
#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error(".env: {0}")]
    DotEnv(String),
    #[error("DATABASE_URL: unsupported scheme (expected sqlite:, postgres: or postgresql:)")]
    DatabaseUrlScheme,
    #[error("DATABASE_URL: invalid URL: {0}")]
    DatabaseUrlInvalid(url::ParseError),
    #[error("{0}: only allowed with a postgres DATABASE_URL")]
    PgCredentialsWithSqlite(&'static str),
    #[error("{0}: cannot be applied, DATABASE_URL has no host")]
    PgCredentialsNoHost(&'static str),
    #[error("HOSTLEDGER_ADDR: invalid socket address {value:?}: {source}")]
    Addr {
        value: String,
        source: std::net::AddrParseError,
    },
    #[error("HOSTLEDGER_ADMIN_EMAIL: must contain '@' (got {0:?})")]
    AdminEmail(String),
    #[error("HOSTLEDGER_ADMIN_PASSWORD: length must be between 8 and 72 bytes (inclusive)")]
    AdminPasswordLength,
}

impl Config {
    /// Loads `.env` from the cwd if present (process env wins), then reads the process env.
    pub fn from_env() -> Result<Config, ConfigError> {
        match dotenvy::dotenv() {
            Ok(_) => {}
            Err(e) if e.not_found() => {}
            // LineParse's Display echoes the raw line, which may hold a secret.
            Err(dotenvy::Error::LineParse(_, idx)) => {
                return Err(ConfigError::DotEnv(format!("parse error at index {idx}")));
            }
            Err(e) => return Err(ConfigError::DotEnv(e.to_string())),
        }
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    /// Pure core: `get("NAME")` returns the value or `None`. An empty value is treated as unset.
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Config, ConfigError> {
        let get = |k: &str| get(k).filter(|v| !v.is_empty());

        let database_url = get("DATABASE_URL").unwrap_or_else(|| DEFAULT_DATABASE_URL.to_owned());
        let scheme = database_url
            .split_once(':')
            .map(|(s, _)| s.to_ascii_lowercase());
        let db_user = get("HOSTLEDGER_DB_USER");
        let db_password = get("HOSTLEDGER_DB_PASSWORD");
        let database_url = match scheme.as_deref() {
            Some("sqlite") => {
                if db_user.is_some() {
                    return Err(ConfigError::PgCredentialsWithSqlite("HOSTLEDGER_DB_USER"));
                }
                if db_password.is_some() {
                    return Err(ConfigError::PgCredentialsWithSqlite(
                        "HOSTLEDGER_DB_PASSWORD",
                    ));
                }
                database_url
            }
            Some("postgres" | "postgresql") => {
                let mut url = Url::parse(&database_url).map_err(ConfigError::DatabaseUrlInvalid)?;
                if let Some(user) = db_user {
                    url.set_username(&user)
                        .map_err(|()| ConfigError::PgCredentialsNoHost("HOSTLEDGER_DB_USER"))?;
                }
                if let Some(pw) = db_password {
                    url.set_password(Some(&pw))
                        .map_err(|()| ConfigError::PgCredentialsNoHost("HOSTLEDGER_DB_PASSWORD"))?;
                }
                url.into()
            }
            _ => return Err(ConfigError::DatabaseUrlScheme),
        };

        let addr_str = get("HOSTLEDGER_ADDR").unwrap_or_else(|| DEFAULT_ADDR.to_owned());
        let addr = addr_str.parse().map_err(|source| ConfigError::Addr {
            value: addr_str.clone(),
            source,
        })?;

        let admin_email =
            get("HOSTLEDGER_ADMIN_EMAIL").unwrap_or_else(|| DEFAULT_ADMIN_EMAIL.to_owned());
        if !admin_email.contains('@') {
            return Err(ConfigError::AdminEmail(admin_email));
        }
        let admin_password = get("HOSTLEDGER_ADMIN_PASSWORD");
        // Measured in bytes because bcrypt only looks at the first 72 bytes of input.
        if admin_password
            .as_ref()
            .is_some_and(|p| !(8..=72).contains(&p.len()))
        {
            return Err(ConfigError::AdminPasswordLength);
        }

        Ok(Config {
            database_url,
            addr,
            behind_tls_proxy: matches!(
                get("HOSTLEDGER_BEHIND_TLS_PROXY")
                    .map(|v| v.to_lowercase())
                    .as_deref(),
                Some("1" | "true" | "yes")
            ),
            admin_email,
            admin_password,
            dashboard_dir: get("HOSTLEDGER_DASHBOARD_DIR").map(PathBuf::from),
        })
    }
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut db = self.database_url.clone();
        if let Ok(mut u) = Url::parse(&self.database_url)
            && u.password().is_some()
            && u.set_password(Some("***")).is_ok()
        {
            db = u.into();
        }
        f.debug_struct("Config")
            .field("database_url", &db)
            .field("addr", &self.addr)
            .field("behind_tls_proxy", &self.behind_tls_proxy)
            .field("admin_email", &self.admin_email)
            .field(
                "admin_password",
                &self.admin_password.as_ref().map(|_| "***"),
            )
            .field("dashboard_dir", &self.dashboard_dir)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn load(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }

    #[test]
    fn defaults() {
        let c = load(&[]).unwrap();
        assert_eq!(c.database_url, "sqlite://./data/hostledger.db");
        assert_eq!(c.addr, "127.0.0.1:8080".parse().unwrap());
        assert!(!c.behind_tls_proxy);
        assert_eq!(c.admin_email, "admin@localhost");
        assert!(c.admin_password.is_none());
        assert!(c.dashboard_dir.is_none());
    }

    #[test]
    fn empty_values_count_as_unset() {
        let c = load(&[
            ("DATABASE_URL", ""),
            ("HOSTLEDGER_ADDR", ""),
            ("HOSTLEDGER_ADMIN_PASSWORD", ""),
            ("HOSTLEDGER_DASHBOARD_DIR", ""),
        ])
        .unwrap();
        assert_eq!(c.database_url, DEFAULT_DATABASE_URL);
        assert!(c.admin_password.is_none());
        assert!(c.dashboard_dir.is_none());
    }

    #[test]
    fn dashboard_dir_is_parsed_not_checked() {
        let c = load(&[("HOSTLEDGER_DASHBOARD_DIR", "/does/not/exist")]).unwrap();
        assert_eq!(c.dashboard_dir, Some(PathBuf::from("/does/not/exist")));
    }

    #[test]
    fn bad_scheme() {
        for u in ["mysql://u:secretpw@h/db", "no-scheme-here"] {
            let e = load(&[("DATABASE_URL", u)]).unwrap_err();
            assert!(matches!(e, ConfigError::DatabaseUrlScheme));
            assert!(e.to_string().contains("DATABASE_URL"));
            assert!(!e.to_string().contains("secretpw"));
        }
    }

    #[test]
    fn bad_addr() {
        let e = load(&[("HOSTLEDGER_ADDR", "localhost")]).unwrap_err();
        assert!(matches!(e, ConfigError::Addr { .. }));
        assert!(e.to_string().contains("HOSTLEDGER_ADDR"));
    }

    #[test]
    fn bool_parsing() {
        for (v, want) in [
            ("1", true),
            ("TRUE", true),
            ("true", true),
            ("Yes", true),
            ("no", false),
            ("0", false),
            ("", false),
            ("on", false),
        ] {
            let c = load(&[("HOSTLEDGER_BEHIND_TLS_PROXY", v)]).unwrap();
            assert_eq!(c.behind_tls_proxy, want, "value {v:?}");
        }
    }

    #[test]
    fn postgres_scheme_aliases_accepted() {
        for u in ["postgres://h/db", "postgresql://h/db", "POSTGRES://h/db"] {
            load(&[("DATABASE_URL", u)]).unwrap();
        }
    }

    #[test]
    fn pg_credentials_override_and_encode() {
        let pw = "p@ss:/#word";
        let c = load(&[
            (
                "DATABASE_URL",
                "postgres://old:oldpw@db.example:5432/ledger",
            ),
            ("HOSTLEDGER_DB_USER", "ledger"),
            ("HOSTLEDGER_DB_PASSWORD", pw),
        ])
        .unwrap();
        let u = Url::parse(&c.database_url).unwrap();
        assert_eq!(u.username(), "ledger");
        assert_eq!(u.password(), Some("p%40ss%3A%2F%23word"));
        assert_eq!(u.host_str(), Some("db.example"));
        assert_eq!(u.port(), Some(5432));
        assert_eq!(u.path(), "/ledger");

        let dbg = format!("{c:?}");
        assert!(!dbg.contains("p%40ss") && !dbg.contains(pw) && !dbg.contains("oldpw"));
        assert!(dbg.contains("***"));
    }

    #[test]
    fn pg_password_only_keeps_user() {
        let c = load(&[
            ("DATABASE_URL", "postgres://alice@h/db"),
            ("HOSTLEDGER_DB_PASSWORD", "hunter22"),
        ])
        .unwrap();
        assert_eq!(c.database_url, "postgres://alice:hunter22@h/db");
    }

    #[test]
    fn pg_credentials_with_sqlite_rejected() {
        let e = load(&[("HOSTLEDGER_DB_USER", "u")]).unwrap_err();
        assert!(e.to_string().contains("HOSTLEDGER_DB_USER"));
        let e = load(&[("HOSTLEDGER_DB_PASSWORD", "topsecret")]).unwrap_err();
        assert!(e.to_string().contains("HOSTLEDGER_DB_PASSWORD"));
        assert!(!e.to_string().contains("topsecret"));
    }

    #[test]
    fn invalid_pg_url_error_hides_password() {
        let e = load(&[("DATABASE_URL", "postgres://u:topsecret@h:notaport/db")]).unwrap_err();
        assert!(matches!(e, ConfigError::DatabaseUrlInvalid(_)));
        assert!(!e.to_string().contains("topsecret"));
    }

    #[test]
    fn admin_password_length() {
        let e = load(&[("HOSTLEDGER_ADMIN_PASSWORD", "short7!")]).unwrap_err();
        assert!(e.to_string().contains("HOSTLEDGER_ADMIN_PASSWORD"));
        assert!(!e.to_string().contains("short7!"));
        assert!(load(&[("HOSTLEDGER_ADMIN_PASSWORD", &"x".repeat(73))]).is_err());
        assert!(load(&[("HOSTLEDGER_ADMIN_PASSWORD", "eight888")]).is_ok());
    }

    #[test]
    fn admin_email_needs_at() {
        let e = load(&[("HOSTLEDGER_ADMIN_EMAIL", "admin")]).unwrap_err();
        assert!(e.to_string().contains("HOSTLEDGER_ADMIN_EMAIL"));
        let c = load(&[("HOSTLEDGER_ADMIN_EMAIL", "me@example.com")]).unwrap();
        assert_eq!(c.admin_email, "me@example.com");
    }

    #[test]
    fn debug_redacts_secrets() {
        let c = load(&[
            ("DATABASE_URL", "postgres://u:dbsecret99@h/db"),
            ("HOSTLEDGER_ADMIN_PASSWORD", "adminsecret99"),
        ])
        .unwrap();
        let dbg = format!("{c:?}");
        assert!(!dbg.contains("dbsecret99"), "{dbg}");
        assert!(!dbg.contains("adminsecret99"), "{dbg}");
        assert!(dbg.contains("postgres://u:***@h/db"), "{dbg}");
        assert!(dbg.contains(r#"admin_password: Some("***")"#), "{dbg}");
    }
}
