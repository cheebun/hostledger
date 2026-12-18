//! servers Task 3: `/api/servers` CRUD, list parameters, computed money from the stored rates,
//! auth and CSRF. Rates are seeded into the database; nothing touches the network.

// The expected server JSON is one large `json!` literal.
#![recursion_limit = "256"]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use hostledger_core::auth::{session, tokens, users};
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

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-servers-api-{tag}-{}-{nanos}",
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

/// A migrated SQLite database with the owner (bcrypt cost 4) and EUR at 0.92 per USD.
async fn with_db<F, Fut>(tag: &str, f: F) -> TestResult
where
    F: FnOnce(Db) -> Fut,
    Fut: Future<Output = TestResult>,
{
    let tmp = TempDir::new(tag);
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    db.migrate().await?;
    users::create(&db, EMAIL, &bcrypt::hash(PASSWORD, 4)?).await?;
    sqlx::query(
        "INSERT INTO exchange_rates (currency, per_usd_e10, updated_at) VALUES ('EUR', 9200000000, 0)",
    )
    .execute(&db.pool)
    .await?;
    let result = f(db.clone()).await;
    db.close().await;
    result
}

#[derive(Clone, Copy)]
enum As<'a> {
    Nobody,
    /// Cookie, and whether the CSRF header is sent.
    Session(&'a Sess, bool),
    Bearer(&'a str),
}

struct Sess {
    cookie: String,
    csrf: String,
}

struct Res {
    status: StatusCode,
    body: String,
}

impl Res {
    fn json(&self) -> R<Value> {
        Ok(serde_json::from_str(&self.body)?)
    }

    /// The `fields` keys of a `422`.
    fn field_keys(&self) -> R<Vec<String>> {
        assert_eq!(
            self.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{}",
            self.body
        );
        let v = self.json()?;
        assert_eq!(v["error"], "validation failed", "{}", self.body);
        Ok(v["fields"]
            .as_object()
            .ok_or("no fields")?
            .keys()
            .cloned()
            .collect())
    }
}

fn app(db: &Db) -> R<Router> {
    let cfg = Config::from_lookup(|_| None)?;
    Ok(http::router(AppState::new(db.clone(), Arc::new(cfg))?))
}

async fn send(
    app: &Router,
    method: Method,
    path: &str,
    who: As<'_>,
    body: Option<&Value>,
) -> R<Res> {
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
    let req = b.body(Body::from(body.map(Value::to_string).unwrap_or_default()))?;
    let res = app.clone().oneshot(req).await?;
    let status = res.status();
    let bytes = res.into_body().collect().await?.to_bytes();
    Ok(Res {
        status,
        body: String::from_utf8(bytes.to_vec())?,
    })
}

async fn sign_in(app: &Router) -> R<Sess> {
    let body = json!({ "email": EMAIL, "password": PASSWORD });
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/login")
        .header("host", HOST)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))?;
    let res = app.clone().oneshot(req).await?;
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix(&format!("{}=", session::COOKIE)))
        .and_then(|s| s.split(';').next())
        .ok_or("no set-cookie")?
        .to_owned();
    let bytes = res.into_body().collect().await?.to_bytes();
    let v: Value = serde_json::from_slice(&bytes)?;
    let csrf = v["csrf_token"].as_str().ok_or("no csrf")?.to_owned();
    Ok(Sess { cookie, csrf })
}

/// A signed-in client sending the CSRF header.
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
        send(
            &self.app,
            method,
            path,
            As::Session(&self.sess, true),
            body.as_ref(),
        )
        .await
    }

    async fn get(&self, path: &str) -> R<Res> {
        self.call(Method::GET, path, None).await
    }

    async fn post(&self, body: Value) -> R<Res> {
        self.call(Method::POST, "/api/servers", Some(body)).await
    }

    async fn put(&self, id: i64, body: Value) -> R<Res> {
        self.call(Method::PUT, &format!("/api/servers/{id}"), Some(body))
            .await
    }

    async fn delete(&self, path: &str) -> R<Res> {
        self.call(Method::DELETE, path, None).await
    }

    /// A catalog entry through its own API; returns the id.
    async fn entry(&self, kind: &str, name: &str) -> R<i64> {
        let res = self
            .call(
                Method::POST,
                &format!("/api/catalogs/{kind}"),
                Some(json!({ "name": name })),
            )
            .await?;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
        res.json()?["id"].as_i64().ok_or_else(|| "no id".into())
    }

    /// `POST` that must succeed; returns the server JSON.
    async fn create(&self, body: Value) -> R<Value> {
        let res = self.post(body).await?;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
        res.json()
    }
}

struct Cats {
    provider: i64,
    location: i64,
    os: i64,
    /// "alpha", "bravo".
    labels: [i64; 2],
}

async fn cats(c: &Client) -> R<Cats> {
    Ok(Cats {
        provider: c.entry("providers", "Hetzner").await?,
        location: c.entry("locations", "Falkenstein").await?,
        os: c.entry("os", "Debian 13").await?,
        labels: [
            c.entry("labels", "alpha").await?,
            c.entry("labels", "bravo").await?,
        ],
    })
}

/// The required fields plus `extra`.
fn body(k: &Cats, hostname: &str, extra: Value) -> Value {
    let mut b = json!({
        "hostname": hostname,
        "provider_id": k.provider,
        "location_id": k.location,
        "os_id": k.os,
        "price_cents": 500,
        "currency": "USD",
        "term": "monthly",
    });
    if let (Some(b), Some(extra)) = (b.as_object_mut(), extra.as_object()) {
        b.extend(extra.clone());
    }
    b
}

// --- tests ----------------------------------------------------------------------------------

#[tokio::test]
async fn create_read_replace_delete() -> TestResult {
    with_db("crud", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        let full = body(
            &k,
            "  web-1.example.com ",
            json!({
                "plan": "CX22",
                "virt": "lxc",
                "cpu_cores": 4,
                "cpu_model": "AMD EPYC",
                "ram_mb": 8192,
                "disks": [{"size_mb": 81920, "media": "nvme"}, {"size_mb": 1_048_576, "media": "hdd"}],
                "bandwidth_mb": 20_971_520,
                "port_speed_mbps": 1000,
                "network_type": "dual",
                "price_cents": 1250,
                "currency": "EUR",
                "term": "annual",
                "next_due_date": "2027-01-31",
                "auto_renew": true,
                "flash": true,
                "promo": false,
                "keep": false,
                "transferrable": true,
                "show_public": true,
                "owned_since": "2024-02-29",
                "labels": [k.labels[1], k.labels[0], k.labels[1]],
                "ips": ["203.0.113.4", "2001:DB8:0::1"],
                "notes": "line one\nline two",
            }),
        );
        let s = c.create(full).await?;
        let id = s["id"].as_i64().ok_or("no id")?;
        assert_eq!(
            s,
            json!({
                "id": id,
                "hostname": "web-1.example.com",
                "plan": "CX22",
                "provider": {"id": k.provider, "name": "Hetzner"},
                "location": {"id": k.location, "name": "Falkenstein"},
                "os": {"id": k.os, "name": "Debian 13"},
                "virt": "lxc",
                "cpu_cores": 4,
                "cpu_model": "AMD EPYC",
                "ram_mb": 8192,
                "disks": [{"size_mb": 81920, "media": "nvme"}, {"size_mb": 1_048_576, "media": "hdd"}],
                "bandwidth_mb": 20_971_520,
                "port_speed_mbps": 1000,
                "network_type": "dual",
                "price_cents": 1250,
                "currency": "EUR",
                "term": "annual",
                "next_due_date": "2027-01-31",
                "auto_renew": true,
                "original_price_cents": null,
                "original_currency": null,
                "original_term": null,
                "initial_price_cents": 1250,
                "initial_currency": "EUR",
                "promo": true,
                "flash": true,
                "keep": false,
                "active": true,
                "transferrable": true,
                "owned_since": "2024-02-29",
                "show_public": true,
                "labels": [{"id": k.labels[0], "name": "alpha"}, {"id": k.labels[1], "name": "bravo"}],
                "ips": ["203.0.113.4", "2001:db8::1"],
                "notes": "line one\nline two",
                "created_at": s["created_at"],
                "updated_at": s["updated_at"],
                "display_currency": "USD",
                // 12.50 EUR a year = 13.59 USD a year, 1.13 a month (each rounded once).
                "monthly_cents": 113,
                "yearly_cents": 1359,
                "discount": null,
                "initial_change_bp": 0,
            }),
            "flash without promo is stored with promo"
        );
        assert!(s["created_at"].as_i64().is_some_and(|t| t > 0));

        let got = c.get(&format!("/api/servers/{id}")).await?;
        assert_eq!(got.status, StatusCode::OK, "{}", got.body);
        assert_eq!(got.json()?, s);

        // Full replacement: children replaced, unset fields cleared, initial price corrected.
        let res = c
            .put(
                id,
                body(
                    &k,
                    "web-2",
                    json!({
                        "disks": [{"size_mb": 512, "media": "ssd"}],
                        "labels": [k.labels[1]],
                        "ips": ["198.51.100.7"],
                        "initial_price_cents": 400,
                        "initial_currency": "USD",
                        "active": false,
                    }),
                ),
            )
            .await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        let v = res.json()?;
        assert_eq!(v["id"], id);
        assert_eq!(v["hostname"], "web-2");
        assert_eq!(v["plan"], Value::Null);
        assert_eq!(v["disks"], json!([{"size_mb": 512, "media": "ssd"}]));
        assert_eq!(v["labels"], json!([{"id": k.labels[1], "name": "bravo"}]));
        assert_eq!(v["ips"], json!(["198.51.100.7"]));
        assert_eq!((v["promo"].clone(), v["flash"].clone()), (json!(false), json!(false)));
        assert_eq!(v["initial_price_cents"], 400);
        assert_eq!(v["initial_change_bp"], 2500, "5.00 against 4.00");
        assert_eq!(v["created_at"], s["created_at"]);
        assert_eq!(c.get(&format!("/api/servers/{id}")).await?.json()?, v);

        let list = c.get("/api/servers").await?;
        assert_eq!(list.status, StatusCode::OK, "{}", list.body);
        assert_eq!(list.json()?, json!({"items": [v], "total": 1}));

        let path = format!("/api/servers/{id}");
        let res = c.delete(&path).await?;
        assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
        assert!(res.body.is_empty());
        for res in [
            c.get(&path).await?,
            c.delete(&path).await?,
            c.put(id, body(&k, "x", json!({}))).await?,
            c.get("/api/servers/abc").await?,
            c.delete("/api/servers/abc").await?,
        ] {
            assert_eq!(res.status, StatusCode::NOT_FOUND, "{}", res.body);
            assert_eq!(res.body, r#"{"error":"not found"}"#);
        }
        Ok(())
    })
    .await
}

#[tokio::test]
async fn invalid_requests_are_field_errors_and_write_nothing() -> TestResult {
    with_db("invalid", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;

        let res = c
            .post(body(&k, "x", json!({"initial_price_cents": 300, "initial_currency": "USD"})))
            .await?;
        assert_eq!(res.field_keys()?, ["initial_price_cents"]);
        assert_eq!(
            res.json()?["fields"]["initial_price_cents"],
            "set from the price on create"
        );

        let res = c.post(json!({"price_cents": 1, "currency": "USD", "term": "monthly"})).await?;
        assert_eq!(res.field_keys()?, ["hostname", "location_id", "os_id", "provider_id"]);
        assert_eq!(res.json()?["fields"]["provider_id"], "required");

        let res = c
            .post(body(&k, "x", json!({"provider_id": 999_999, "labels": [999_998]})))
            .await?;
        assert_eq!(res.field_keys()?, ["provider_id"]);
        let res = c.post(body(&k, "x", json!({"labels": [999_998]}))).await?;
        assert_eq!(res.field_keys()?, ["labels"]);

        let res = c
            .post(body(&k, "x", json!({"ips": ["10.0.0.1", "10.0.0.01x", "10.0.0.1"], "disks": [{"size_mb": 0, "media": "tape"}]})))
            .await?;
        assert_eq!(
            res.field_keys()?,
            ["disks.0.media", "disks.0.size_mb", "ips.1", "ips.2"]
        );

        let res = c.call(Method::POST, "/api/servers", None).await?;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{}", res.body);
        assert_eq!(res.body, r#"{"error":"invalid JSON body"}"#);

        assert_eq!(c.get("/api/servers").await?.json()?["total"], 0);

        // PUT validates too, and keeps the stored server.
        let s = c.create(body(&k, "keep-me", json!({}))).await?;
        let id = s["id"].as_i64().ok_or("no id")?;
        let res = c.put(id, body(&k, "", json!({"currency": "eur"}))).await?;
        assert_eq!(res.field_keys()?, ["currency", "hostname"]);
        assert_eq!(c.get(&format!("/api/servers/{id}")).await?.json()?, s);
        Ok(())
    })
    .await
}

#[tokio::test]
async fn list_filters_pages_and_validates_parameters() -> TestResult {
    with_db("list", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        for (name, active) in [("charlie", true), ("Alpha", false), ("bravo", true)] {
            c.create(body(&k, name, json!({"active": active}))).await?;
        }
        let names = |v: &Value| -> Vec<String> {
            v["items"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|s| s["hostname"].as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default()
        };

        let all = c.get("/api/servers").await?.json()?;
        assert_eq!(names(&all), ["Alpha", "bravo", "charlie"]);
        assert_eq!(all["total"], 3);
        let all = c
            .get("/api/servers?status=all&limit=1000&offset=0")
            .await?
            .json()?;
        assert_eq!(all["total"], 3);

        let active = c.get("/api/servers?status=active").await?.json()?;
        assert_eq!(
            (names(&active), active["total"].clone()),
            (vec!["bravo".into(), "charlie".into()], json!(2))
        );
        let inactive = c.get("/api/servers?status=inactive").await?.json()?;
        assert_eq!(names(&inactive), ["Alpha"]);

        let page = c.get("/api/servers?limit=1&offset=1").await?.json()?;
        assert_eq!(
            (names(&page), page["total"].clone()),
            (vec!["bravo".into()], json!(3))
        );
        let past = c.get("/api/servers?offset=10").await?.json()?;
        assert_eq!((names(&past).len(), past["total"].clone()), (0, json!(3)));

        for (query, key) in [
            ("status=gone", "status"),
            ("status=", "status"),
            ("limit=0", "limit"),
            ("limit=1001", "limit"),
            ("limit=ten", "limit"),
            ("limit=", "limit"),
            ("offset=-1", "offset"),
            ("offset=1.5", "offset"),
        ] {
            let res = c.get(&format!("/api/servers?{query}")).await?;
            assert_eq!(res.field_keys()?, [key], "{query}");
        }
        Ok(())
    })
    .await
}

#[tokio::test]
async fn computed_money_uses_the_stored_rates() -> TestResult {
    with_db("money", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;

        // 9.20 EUR a month (= 10.00 USD) that was 20.00 USD a month.
        let recurring = c
            .create(body(&k, "eur", json!({
                "price_cents": 920, "currency": "EUR", "term": "monthly",
                "original_price_cents": 2000, "original_currency": "USD", "original_term": "monthly",
            })))
            .await?;
        assert_eq!(recurring["display_currency"], "USD");
        assert_eq!(recurring["monthly_cents"], 1000);
        assert_eq!(recurring["yearly_cents"], 12_000);
        assert_eq!(
            recurring["discount"],
            json!({"ratio_bp": 5000, "off_percent": 50, "savings_cents": 12_000, "savings": "yearly"})
        );
        assert_eq!(recurring["initial_change_bp"], 0);

        // Price raised since purchase: 9.20 EUR now against 8.00 EUR → +15 %.
        let id = recurring["id"].as_i64().ok_or("no id")?;
        let raised = c
            .put(id, body(&k, "eur", json!({
                "price_cents": 920, "currency": "EUR", "term": "monthly",
                "initial_price_cents": 800, "initial_currency": "EUR",
            })))
            .await?
            .json()?;
        assert_eq!(raised["initial_change_bp"], 1500);
        assert_eq!(raised["discount"], Value::Null, "no original price");

        // A lifetime deal: no monthly / yearly cost, one-time savings.
        let once = c
            .create(body(&k, "lifetime", json!({
                "price_cents": 4000, "term": "one_time",
                "original_price_cents": 10_000, "original_currency": "USD", "original_term": "one_time",
            })))
            .await?;
        assert_eq!((once["monthly_cents"].clone(), once["yearly_cents"].clone()), (Value::Null, Value::Null));
        assert_eq!(
            once["discount"],
            json!({"ratio_bp": 4000, "off_percent": 60, "savings_cents": 6000, "savings": "one_time"})
        );

        // No CHF rate: nothing converted; the initial price is in CHF too, so it still compares.
        let chf = c
            .create(body(&k, "chf", json!({
                "price_cents": 1000, "currency": "CHF",
                "original_price_cents": 1500, "original_currency": "USD", "original_term": "monthly",
            })))
            .await?;
        assert_eq!((chf["monthly_cents"].clone(), chf["yearly_cents"].clone()), (Value::Null, Value::Null));
        assert_eq!(chf["discount"], Value::Null);
        assert_eq!(chf["initial_change_bp"], 0);
        let id = chf["id"].as_i64().ok_or("no id")?;
        let mixed = c
            .put(id, body(&k, "chf", json!({
                "price_cents": 1000, "currency": "CHF",
                "initial_price_cents": 1000, "initial_currency": "EUR",
            })))
            .await?
            .json()?;
        assert_eq!(mixed["initial_change_bp"], Value::Null, "no CHF rate");

        // The list computes the same values.
        let list = c.get("/api/servers").await?.json()?;
        let by_name = |n: &str| list["items"].as_array().and_then(|a| a.iter().find(|s| s["hostname"] == n).cloned());
        assert_eq!(by_name("lifetime"), Some(once));
        assert_eq!(by_name("eur"), Some(raised));
        Ok(())
    })
    .await
}

#[tokio::test]
async fn auth_bearer_and_csrf() -> TestResult {
    with_db("auth", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        let owner = users::owner(&db).await?.ok_or("no owner")?.id;
        let token = tokens::create(&db, owner, "ci")
            .await?
            .ok_or("no token")?
            .token;
        let s = c.create(body(&k, "one", json!({}))).await?;
        let path = format!("/api/servers/{}", s["id"]);
        let new = body(&k, "two", json!({}));

        let cases: [(Method, &str, Option<&Value>); 6] = [
            (Method::GET, "/api/servers", None),
            (Method::GET, "/api/servers/stats", None),
            (Method::POST, "/api/servers", Some(&new)),
            (Method::GET, &path, None),
            (Method::PUT, &path, Some(&new)),
            (Method::DELETE, &path, None),
        ];
        for (method, p, b) in &cases {
            let res = send(&c.app, method.clone(), p, As::Nobody, *b).await?;
            assert_eq!(
                res.status,
                StatusCode::UNAUTHORIZED,
                "{method} {p}: {}",
                res.body
            );
        }
        // Cookie writes without the CSRF header; reads need none.
        for (method, p, b) in &cases {
            let res = send(&c.app, method.clone(), p, As::Session(&c.sess, false), *b).await?;
            let want = if *method == Method::GET {
                StatusCode::OK
            } else {
                StatusCode::FORBIDDEN
            };
            assert_eq!(res.status, want, "{method} {p}: {}", res.body);
        }
        // Bearer: everything, no CSRF.
        let want = [
            StatusCode::OK,
            StatusCode::OK,
            StatusCode::CREATED,
            StatusCode::OK,
            StatusCode::OK,
            StatusCode::NO_CONTENT,
        ];
        for ((method, p, b), want) in cases.iter().zip(want) {
            let res = send(&c.app, method.clone(), p, As::Bearer(&token), *b).await?;
            assert_eq!(res.status, want, "{method} {p}: {}", res.body);
        }
        Ok(())
    })
    .await
}

#[tokio::test]
async fn stats_of_an_empty_inventory_are_zero() -> TestResult {
    with_db("stats-empty", |db| async move {
        let c = Client::new(&db).await?;
        let res = c.get("/api/servers/stats").await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        assert_eq!(
            res.json()?,
            json!({"total": 0, "active": 0, "keep": 0, "monthly_cents": 0, "yearly_cents": 0,
                   "currency": "USD", "not_converted": 0})
        );
        Ok(())
    })
    .await
}

#[tokio::test]
async fn stats_count_and_sum_active_recurring_servers() -> TestResult {
    with_db("stats-mixed", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        for (name, extra) in [
            // 9.20 EUR a month = 10.00 USD.
            ("eur", json!({"price_cents": 920, "currency": "EUR", "keep": true})),
            ("quarterly", json!({"price_cents": 3000, "term": "quarterly", "keep": false})),
            ("annual", json!({"price_cents": 1200, "term": "annual", "keep": true})),
            // Counted as a server, never as money or as not converted.
            ("lifetime", json!({"price_cents": 4000, "term": "one_time", "keep": false})),
            // No CHF rate.
            ("chf", json!({"price_cents": 1000, "currency": "CHF", "keep": false})),
            // Inactive: in the total only, its keep flag does not count.
            ("off", json!({"price_cents": 500, "active": false, "keep": true})),
            ("off-chf", json!({"price_cents": 500, "currency": "CHF", "active": false})),
        ] {
            c.create(body(&k, name, extra)).await?;
        }
        let stats = c.get("/api/servers/stats").await?.json()?;
        assert_eq!(
            stats,
            json!({"total": 7, "active": 5, "keep": 2, "monthly_cents": 2100, "yearly_cents": 25_200,
                   "currency": "USD", "not_converted": 1})
        );

        // The sums are the list's per-server amounts added up.
        let list = c.get("/api/servers?status=active").await?.json()?;
        let sum = |key: &str| -> i64 {
            list["items"].as_array().into_iter().flatten().filter_map(|s| s[key].as_i64()).sum()
        };
        assert_eq!((sum("monthly_cents"), sum("yearly_cents")), (2100, 25_200));
        Ok(())
    })
    .await
}
