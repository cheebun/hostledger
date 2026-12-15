//! catalogs Task 1: providers / locations / os / labels API, find-or-create, rename, usage guard.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use hostledger_core::auth::{session, tokens, users};
use hostledger_core::catalogs::Kind;
use hostledger_core::catalogs::usage::Usage;
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

const EMAIL: &str = "owner@example.com";
const PASSWORD: &str = "correct horse battery";
const HOST: &str = "ledger.example:8080";
const KINDS: [&str; 4] = ["providers", "locations", "os", "labels"];

/// Two columns of one test table reference providers, so `used` sums across registry entries.
static TEST_USAGE: &[Usage] = &[
    Usage {
        kind: Kind::Providers,
        table: "test_catalog_refs",
        column: "provider_id",
    },
    Usage {
        kind: Kind::Providers,
        table: "test_catalog_refs",
        column: "alt_provider_id",
    },
];

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-catalogs-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Empty catalogs, the test reference table and the owner (bcrypt cost 4); returns the owner id.
async fn seed(db: &Db) -> R<i64> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS test_catalog_refs (provider_id BIGINT, alt_provider_id BIGINT)",
    )
    .execute(&db.pool)
    .await?;
    for table in [
        "test_catalog_refs",
        "providers",
        "locations",
        "os",
        "labels",
        "users",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&db.pool)
            .await?;
    }
    users::create(db, EMAIL, &bcrypt::hash(PASSWORD, 4)?).await?;
    Ok(users::owner(db).await?.ok_or("no user")?.id)
}

fn app(db: &Db) -> R<Router> {
    let cfg = Config::from_lookup(|_| None)?;
    let mut state = AppState::new(db.clone(), Arc::new(cfg))?;
    state.catalog_usage = TEST_USAGE;
    Ok(http::router(state))
}

struct Res {
    status: StatusCode,
    body: String,
}

impl Res {
    fn json(&self) -> Result<Value, serde_json::Error> {
        serde_json::from_str(&self.body)
    }
}

#[derive(Clone, Copy)]
enum As<'a> {
    Nobody,
    /// Cookie and whether to send the CSRF header.
    Session(&'a Sess, bool),
    Bearer(&'a str),
}

struct Sess {
    cookie: String,
    csrf: String,
}

fn req(method: Method, path: &str, who: As, body: Option<&str>) -> Request<Body> {
    let mut b = Request::builder()
        .method(method)
        .uri(path)
        .header("host", HOST);
    match who {
        As::Nobody => {}
        As::Session(s, csrf) => {
            b = b.header("cookie", format!("{}={}", session::COOKIE, s.cookie));
            if csrf {
                b = b.header("x-csrf-token", &s.csrf);
            }
        }
        As::Bearer(t) => b = b.header("authorization", format!("Bearer {t}")),
    }
    if body.is_some() {
        b = b.header("content-type", "application/json");
    }
    b.body(Body::from(body.unwrap_or_default().to_owned()))
        .unwrap()
}

async fn send(app: &Router, req: Request<Body>) -> R<Res> {
    let res = app.clone().oneshot(req).await?;
    let status = res.status();
    let bytes = res.into_body().collect().await?.to_bytes();
    Ok(Res {
        status,
        body: String::from_utf8(bytes.to_vec())?,
    })
}

async fn sign_in(app: &Router) -> R<Sess> {
    let body = json!({ "email": EMAIL, "password": PASSWORD }).to_string();
    let res = app
        .clone()
        .oneshot(req(
            Method::POST,
            "/api/auth/login",
            As::Nobody,
            Some(&body),
        ))
        .await?;
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("hostledger_session="))
        .and_then(|s| s.split(';').next())
        .ok_or("no set-cookie")?
        .to_owned();
    let bytes = res.into_body().collect().await?.to_bytes();
    let v: Value = serde_json::from_slice(&bytes)?;
    let csrf = v["csrf_token"].as_str().ok_or("no csrf")?.to_owned();
    Ok(Sess { cookie, csrf })
}

/// A signed-in client for the scenario.
struct Client {
    app: Router,
    sess: Sess,
}

impl Client {
    async fn new(db: &Db) -> R<Self> {
        let app = app(db)?;
        let sess = sign_in(&app).await?;
        Ok(Self { app, sess })
    }

    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> R<Res> {
        let body = body.map(|b| b.to_string());
        send(
            &self.app,
            req(method, path, As::Session(&self.sess, true), body.as_deref()),
        )
        .await
    }

    async fn get(&self, path: &str) -> R<Res> {
        self.call(Method::GET, path, None).await
    }

    async fn post(&self, kind: &str, name: &str) -> R<Res> {
        self.call(
            Method::POST,
            &format!("/api/catalogs/{kind}"),
            Some(json!({ "name": name })),
        )
        .await
    }

    async fn patch(&self, kind: &str, id: &str, name: &str) -> R<Res> {
        self.call(
            Method::PATCH,
            &format!("/api/catalogs/{kind}/{id}"),
            Some(json!({ "name": name })),
        )
        .await
    }

    async fn delete(&self, kind: &str, id: &str) -> R<Res> {
        self.call(Method::DELETE, &format!("/api/catalogs/{kind}/{id}"), None)
            .await
    }

    /// POST that must create; returns the new id.
    async fn create(&self, kind: &str, name: &str) -> R<i64> {
        let res = self.post(kind, name).await?;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
        res.json()?["id"].as_i64().ok_or_else(|| "no id".into())
    }

    async fn list(&self, kind: &str) -> R<Value> {
        let res = self.get(&format!("/api/catalogs/{kind}")).await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        Ok(res.json()?)
    }

    async fn names(&self, kind: &str) -> R<Vec<String>> {
        Ok(self
            .list(kind)
            .await?
            .as_array()
            .ok_or("not an array")?
            .iter()
            .filter_map(|e| e["name"].as_str().map(str::to_owned))
            .collect())
    }
}

fn assert_name_error(res: &Res) {
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", res.body);
    let v = res.json().unwrap();
    assert_eq!(v["error"], "validation failed", "{}", res.body);
    assert!(v["fields"]["name"].is_string(), "{}", res.body);
}

fn assert_not_found(res: &Res) {
    assert_eq!(res.status, StatusCode::NOT_FOUND, "{}", res.body);
    assert_eq!(res.body, r#"{"error":"not found"}"#);
}

// --- scenarios, shared by the SQLite tests and the PG suite ---------------------------------

async fn crud_every_kind(db: &Db) -> TestResult {
    seed(db).await?;
    let c = Client::new(db).await?;
    let counts = c.get("/api/catalogs").await?;
    assert_eq!(counts.status, StatusCode::OK);
    assert_eq!(
        counts.json()?,
        json!({ "providers": 0, "locations": 0, "os": 0, "labels": 0 })
    );

    for (n, kind) in KINDS.into_iter().enumerate() {
        assert_eq!(c.list(kind).await?, json!([]));
        let res = c.post(kind, "Alpha").await?;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
        let alpha = res.json()?;
        assert_eq!(alpha["name"], "Alpha");
        assert_eq!(alpha["used"], 0);
        let alpha_id = alpha["id"].as_i64().ok_or("no id")?;
        let beta_id = c.create(kind, "beta").await?;
        assert_eq!(c.names(kind).await?, ["Alpha", "beta"]);
        assert_eq!(
            c.list(kind).await?[0],
            json!({ "id": alpha_id, "name": "Alpha", "used": 0 })
        );

        let res = c.patch(kind, &alpha_id.to_string(), "Gamma").await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        assert_eq!(
            res.json()?,
            json!({ "id": alpha_id, "name": "Gamma", "used": 0 })
        );
        assert_eq!(c.names(kind).await?, ["beta", "Gamma"]);

        let res = c.delete(kind, &beta_id.to_string()).await?;
        assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
        assert!(res.body.is_empty());
        assert_not_found(&c.delete(kind, &beta_id.to_string()).await?);
        assert_not_found(&c.patch(kind, &beta_id.to_string(), "x").await?);
        assert_eq!(c.names(kind).await?, ["Gamma"]);

        let counts = c.get("/api/catalogs").await?.json()?;
        for (m, k) in KINDS.into_iter().enumerate() {
            assert_eq!(counts[k], i64::from(m <= n), "{k} after {kind}");
        }
    }
    Ok(())
}

async fn find_or_create_ignores_case(db: &Db) -> TestResult {
    seed(db).await?;
    let c = Client::new(db).await?;
    let id = c.create("providers", "hetzner").await?;
    for typed in ["Hetzner", " Hetzner ", "HETZNER"] {
        let res = c.post("providers", typed).await?;
        assert_eq!(res.status, StatusCode::OK, "{typed:?}: {}", res.body);
        assert_eq!(
            res.json()?,
            json!({ "id": id, "name": "hetzner", "used": 0 })
        );
    }
    assert_eq!(c.names("providers").await?, ["hetzner"]);
    // Unicode lower-casing, not ASCII only.
    let id = c.create("labels", "ÄRZTE").await?;
    let res = c.post("labels", "ärzte").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    assert_eq!(res.json()?["id"], id);
    // Kinds are separate lists.
    c.create("locations", "Hetzner").await?;

    // Two concurrent creates end on one row.
    let (a, b) = tokio::join!(c.post("os", "Debian"), c.post("os", "debian"));
    let (a, b) = (a?, b?);
    let mut statuses = [a.status, b.status];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CREATED]);
    assert_eq!(a.json()?["id"], b.json()?["id"]);
    assert_eq!(c.list("os").await?.as_array().map(Vec::len), Some(1));
    Ok(())
}

async fn rename_rules(db: &Db) -> TestResult {
    seed(db).await?;
    let c = Client::new(db).await?;
    let alpha = c.create("providers", "Alpha").await?.to_string();
    let beta = c.create("providers", "Beta").await?.to_string();

    for taken in ["alpha", " ALPHA "] {
        let res = c.patch("providers", &beta, taken).await?;
        assert_name_error(&res);
    }
    assert_eq!(c.names("providers").await?, ["Alpha", "Beta"]);

    let res = c.patch("providers", &alpha, "ALPHA").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    assert_eq!(res.json()?["name"], "ALPHA");
    let res = c.patch("providers", &alpha, "  Alpha  ").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    assert_eq!(res.json()?["name"], "Alpha");
    // Same name in another kind is no collision.
    let loc = c.create("locations", "x").await?.to_string();
    let res = c.patch("locations", &loc, "Beta").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    assert_name_error(&c.patch("providers", &alpha, "").await?);
    Ok(())
}

async fn names_are_validated(db: &Db) -> TestResult {
    seed(db).await?;
    let c = Client::new(db).await?;
    let a65 = "a".repeat(65);
    for bad in [
        "",
        "   ",
        a65.as_str(),
        "a\u{7}b",
        "a\u{0}b",
        "a\u{9f}b",
        "a\tb",
    ] {
        assert_name_error(&c.post("providers", bad).await?);
    }
    let res = c
        .call(Method::POST, "/api/catalogs/providers", Some(json!({})))
        .await?;
    assert_name_error(&res);
    let res = c
        .call(
            Method::POST,
            "/api/catalogs/providers",
            Some(json!({ "name": 5 })),
        )
        .await?;
    assert_eq!(res.status, StatusCode::BAD_REQUEST, "{}", res.body);
    let res = send(
        &c.app,
        req(
            Method::POST,
            "/api/catalogs/providers",
            As::Session(&c.sess, true),
            Some("{not json"),
        ),
    )
    .await?;
    assert_eq!(res.status, StatusCode::BAD_REQUEST, "{}", res.body);
    assert_eq!(res.body, r#"{"error":"invalid JSON body"}"#);

    let e64 = "é".repeat(64); // 128 bytes, 64 chars
    let res = c.post("providers", &e64).await?;
    assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
    assert_eq!(res.json()?["name"], e64.as_str());
    let res = c
        .post("providers", &format!(" {} ", "a".repeat(64)))
        .await?;
    assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
    assert_eq!(c.list("providers").await?.as_array().map(Vec::len), Some(2));
    Ok(())
}

async fn unknown_kind_and_id(db: &Db) -> TestResult {
    seed(db).await?;
    let c = Client::new(db).await?;
    let id = c.create("providers", "Alpha").await?.to_string();
    for kind in ["servers", "Providers", "provider", "os%20"] {
        assert_not_found(&c.get(&format!("/api/catalogs/{kind}")).await?);
        assert_not_found(&c.post(kind, "x").await?);
        assert_not_found(&c.patch(kind, &id, "x").await?);
        assert_not_found(&c.delete(kind, &id).await?);
    }
    for bad in ["abc", "1.5", "-", "99999999999999999999", "0", "424242"] {
        assert_not_found(&c.patch("providers", bad, "x").await?);
        assert_not_found(&c.delete("providers", bad).await?);
    }
    // An id from another kind's table is unknown here.
    assert_not_found(&c.delete("locations", &id).await?);
    assert_eq!(c.names("providers").await?, ["Alpha"]);
    Ok(())
}

async fn usage_guard(db: &Db) -> TestResult {
    seed(db).await?;
    let c = Client::new(db).await?;
    let p = c.create("providers", "Used").await?;
    let q = c.create("providers", "Free").await?;
    let loc = c.create("locations", "Same id maybe").await?;
    for (a, b) in [(Some(p), None), (Some(p), Some(p)), (None, Some(q))] {
        sqlx::query("INSERT INTO test_catalog_refs (provider_id, alt_provider_id) VALUES ($1, $2)")
            .bind(a)
            .bind(b)
            .execute(&db.pool)
            .await?;
    }
    assert_eq!(
        c.list("providers").await?,
        json!([
            { "id": q, "name": "Free", "used": 1 },
            { "id": p, "name": "Used", "used": 3 },
        ])
    );
    let res = c.post("providers", "used").await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()?["used"], 3);
    let res = c.patch("providers", &p.to_string(), "Busy").await?;
    assert_eq!(res.json()?["used"], 3);
    // Locations have no registered references.
    assert_eq!(c.list("locations").await?[0]["used"], 0);

    let res = c.delete("providers", &p.to_string()).await?;
    assert_eq!(res.status, StatusCode::CONFLICT, "{}", res.body);
    assert_eq!(res.json()?, json!({ "error": "in use", "used": 3 }));
    assert_eq!(c.names("providers").await?, ["Busy", "Free"]);

    sqlx::query("DELETE FROM test_catalog_refs WHERE provider_id = $1 OR alt_provider_id = $1")
        .bind(p)
        .execute(&db.pool)
        .await?;
    let res = c.delete("providers", &p.to_string()).await?;
    assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
    let res = c.delete("locations", &loc.to_string()).await?;
    assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
    assert_eq!(
        c.delete("providers", &q.to_string()).await?.status,
        StatusCode::CONFLICT
    );
    Ok(())
}

async fn auth_rules(db: &Db) -> TestResult {
    let owner = seed(db).await?;
    let c = Client::new(db).await?;
    let id = c.create("providers", "Alpha").await?.to_string();
    let item = format!("/api/catalogs/providers/{id}");
    let name = json!({ "name": "Beta" }).to_string();
    let rename = json!({ "name": "Gamma" }).to_string();
    let calls = [
        (Method::GET, "/api/catalogs", None),
        (Method::GET, "/api/catalogs/providers", None),
        (Method::GET, "/api/catalogs/nope", None),
        (Method::POST, "/api/catalogs/providers", Some(name.as_str())),
        (Method::PATCH, item.as_str(), Some(rename.as_str())),
        (Method::DELETE, item.as_str(), None),
    ];
    for (method, path, body) in &calls {
        let res = send(&c.app, req(method.clone(), path, As::Nobody, *body)).await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{method} {path}");
        assert_eq!(res.body, r#"{"error":"unauthorized"}"#);
    }
    // Cookie writes without the CSRF header are refused; reads need none.
    for (method, path, body) in &calls[3..] {
        let res = send(
            &c.app,
            req(method.clone(), path, As::Session(&c.sess, false), *body),
        )
        .await?;
        assert_eq!(res.status, StatusCode::FORBIDDEN, "{method} {path}");
        assert_eq!(res.body, r#"{"error":"csrf token missing or invalid"}"#);
    }
    let res = send(
        &c.app,
        req(
            Method::GET,
            "/api/catalogs",
            As::Session(&c.sess, false),
            None,
        ),
    )
    .await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(c.names("providers").await?, ["Alpha"]);

    // Bearer: reads and writes, no CSRF.
    let token = tokens::create(db, owner, "ci")
        .await?
        .ok_or("no token")?
        .token;
    let expected = [
        StatusCode::OK,
        StatusCode::OK,
        StatusCode::NOT_FOUND,
        StatusCode::CREATED,
        StatusCode::OK,
        StatusCode::NO_CONTENT,
    ];
    for ((method, path, body), want) in calls.iter().zip(expected) {
        let res = send(&c.app, req(method.clone(), path, As::Bearer(&token), *body)).await?;
        assert_eq!(res.status, want, "{method} {path}: {}", res.body);
    }
    assert_eq!(c.names("providers").await?, ["Beta"]);
    Ok(())
}

async fn reset(db: &Db) -> Result<(), sqlx::Error> {
    sqlx::query("DROP TABLE IF EXISTS test_catalog_refs")
        .execute(&db.pool)
        .await?;
    for table in ["providers", "locations", "os", "labels", "users"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&db.pool)
            .await?;
    }
    Ok(())
}

// --- SQLite: one temp file per test ---------------------------------------------------------

macro_rules! sqlite_test {
    ($name:ident, $scenario:ident) => {
        #[tokio::test]
        async fn $name() -> TestResult {
            let tmp = TempDir::new(stringify!($name));
            let url = format!("sqlite://{}", tmp.0.join("t.db").display());
            let db = Db::connect(&url, Duration::from_secs(2)).await?;
            db.migrate().await?;
            let result = $scenario(&db).await;
            db.close().await;
            result
        }
    };
}

sqlite_test!(create_list_rename_delete_in_every_kind, crud_every_kind);
sqlite_test!(
    find_or_create_is_case_insensitive,
    find_or_create_ignores_case
);
sqlite_test!(rename_collides_except_with_itself, rename_rules);
sqlite_test!(names_are_trimmed_and_validated, names_are_validated);
sqlite_test!(unknown_kind_or_id_is_404, unknown_kind_and_id);
sqlite_test!(entries_in_use_cannot_be_deleted, usage_guard);
sqlite_test!(signed_out_bearer_and_csrf, auth_rules);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_catalogs_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        crud_every_kind(&db).await?;
        find_or_create_ignores_case(&db).await?;
        rename_rules(&db).await?;
        names_are_validated(&db).await?;
        unknown_kind_and_id(&db).await?;
        usage_guard(&db).await?;
        auth_rules(&db).await?;
        reset(&db).await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}
