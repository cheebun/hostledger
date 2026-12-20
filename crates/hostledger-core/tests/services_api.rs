//! services Task 4: `/api/domains` and `/api/misc` CRUD, list parameters, computed money from the
//! stored rates, auth and CSRF. Rates are seeded into the database; nothing touches the network.

// The expected item JSON is one large `json!` literal.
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
const DOMAINS: &str = "/api/domains";
const MISC: &str = "/api/misc";

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-services-api-{tag}-{}-{nanos}",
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

    async fn post(&self, base: &str, body: Value) -> R<Res> {
        self.call(Method::POST, base, Some(body)).await
    }

    async fn put(&self, base: &str, id: i64, body: Value) -> R<Res> {
        self.call(Method::PUT, &format!("{base}/{id}"), Some(body))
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

    /// `POST` that must succeed; returns the item JSON.
    async fn create(&self, base: &str, body: Value) -> R<Value> {
        let res = self.post(base, body).await?;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
        res.json()
    }
}

struct Cats {
    provider: i64,
    /// "alpha", "bravo".
    labels: [i64; 2],
}

async fn cats(c: &Client) -> R<Cats> {
    Ok(Cats {
        provider: c.entry("providers", "Porkbun").await?,
        labels: [
            c.entry("labels", "alpha").await?,
            c.entry("labels", "bravo").await?,
        ],
    })
}

fn merge(mut b: Value, extra: Value) -> Value {
    if let (Some(b), Some(extra)) = (b.as_object_mut(), extra.as_object()) {
        b.extend(extra.clone());
    }
    b
}

/// A domain's required fields plus `extra`.
fn domain(k: &Cats, name: &str, extra: Value) -> Value {
    merge(
        json!({
            "name": name,
            "registrar_id": k.provider,
            "price_cents": 1000,
            "currency": "USD",
            "term": "annual",
        }),
        extra,
    )
}

/// A misc service's required fields (no provider) plus `extra`.
fn misc(name: &str, extra: Value) -> Value {
    merge(
        json!({
            "name": name,
            "price_cents": 500,
            "currency": "USD",
            "term": "monthly",
        }),
        extra,
    )
}

fn id_of(v: &Value) -> R<i64> {
    v["id"].as_i64().ok_or_else(|| "no id".into())
}

/// `GET`, `PUT` and `DELETE` of a missing or malformed id are all `404`.
async fn assert_gone(c: &Client, base: &str, id: i64, put_body: Value) -> TestResult {
    let path = format!("{base}/{id}");
    for res in [
        c.get(&path).await?,
        c.delete(&path).await?,
        c.put(base, id, put_body).await?,
        c.get(&format!("{base}/abc")).await?,
        c.delete(&format!("{base}/abc")).await?,
    ] {
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{}", res.body);
        assert_eq!(res.body, r#"{"error":"not found"}"#);
    }
    Ok(())
}

// --- tests ----------------------------------------------------------------------------------

#[tokio::test]
async fn domain_create_read_replace_delete() -> TestResult {
    with_db("domain-crud", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        let full = domain(
            &k,
            " Example.CO.UK. ",
            json!({
                "ns1": "NS1.Example.NET",
                "ns2": "ns2.example.net.",
                "ns3": "",
                "price_cents": 920,
                "currency": "EUR",
                "next_due_date": "2027-03-31",
                "auto_renew": true,
                "original_price_cents": 2000,
                "original_currency": "USD",
                "original_term": "annual",
                "owned_since": "2020-02-29",
                "labels": [k.labels[1], k.labels[0], k.labels[1]],
                "ips": ["203.0.113.4", "2001:DB8:0::1"],
                "notes": "line one\nline two",
                "promo": true,
                "initial_price_cents": 1,
            }),
        );
        let d = c.create(DOMAINS, full).await?;
        let id = id_of(&d)?;
        assert_eq!(
            d,
            json!({
                "id": id,
                "name": "example.co.uk",
                "suffix": "co.uk",
                "registrar": {"id": k.provider, "name": "Porkbun"},
                "ns1": "ns1.example.net",
                "ns2": "ns2.example.net",
                "ns3": null,
                "price_cents": 920,
                "currency": "EUR",
                "term": "annual",
                "next_due_date": "2027-03-31",
                "auto_renew": true,
                "original_price_cents": 2000,
                "original_currency": "USD",
                "original_term": "annual",
                "active": true,
                "owned_since": "2020-02-29",
                "labels": [{"id": k.labels[0], "name": "alpha"}, {"id": k.labels[1], "name": "bravo"}],
                "ips": ["203.0.113.4", "2001:db8::1"],
                "notes": "line one\nline two",
                "created_at": d["created_at"],
                "updated_at": d["updated_at"],
                "display_currency": "USD",
                // 9.20 EUR a year = 10.00 USD a year, 0.83 a month.
                "monthly_cents": 83,
                "yearly_cents": 1000,
                "discount": {"ratio_bp": 5000, "off_percent": 50, "savings_cents": 1000, "savings": "yearly"},
            }),
            "promo / initial price are ignored, not echoed"
        );
        assert!(d["created_at"].as_i64().is_some_and(|t| t > 0));

        let got = c.get(&format!("{DOMAINS}/{id}")).await?;
        assert_eq!(got.status, StatusCode::OK, "{}", got.body);
        assert_eq!(got.json()?, d);

        // Full replacement: children replaced, unset fields cleared.
        let res = c
            .put(
                DOMAINS,
                id,
                domain(
                    &k,
                    "bücher.example",
                    json!({"labels": [k.labels[1]], "ips": ["198.51.100.7"], "active": false}),
                ),
            )
            .await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        let v = res.json()?;
        assert_eq!(v["id"], id);
        assert_eq!((v["name"].clone(), v["suffix"].clone()), (json!("bücher.example"), json!("example")));
        assert_eq!((v["ns1"].clone(), v["ns2"].clone()), (Value::Null, Value::Null));
        assert_eq!(v["labels"], json!([{"id": k.labels[1], "name": "bravo"}]));
        assert_eq!(v["ips"], json!(["198.51.100.7"]));
        assert_eq!(v["active"], false);
        assert_eq!(v["discount"], Value::Null);
        assert_eq!(v["created_at"], d["created_at"]);
        assert_eq!(c.get(&format!("{DOMAINS}/{id}")).await?.json()?, v);

        let list = c.get(DOMAINS).await?;
        assert_eq!(list.status, StatusCode::OK, "{}", list.body);
        assert_eq!(list.json()?, json!({"items": [v], "total": 1}));

        let res = c.delete(&format!("{DOMAINS}/{id}")).await?;
        assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
        assert!(res.body.is_empty());
        assert_gone(&c, DOMAINS, id, domain(&k, "x.example", json!({}))).await
    })
    .await
}

#[tokio::test]
async fn misc_create_read_replace_delete() -> TestResult {
    with_db("misc-crud", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        let m = c
            .create(
                MISC,
                misc(
                    "  Mail relay ",
                    json!({
                        "provider_id": null,
                        "next_due_date": "2027-01-31",
                        "labels": [k.labels[0]],
                        "ips": ["2001:db8::2"],
                        "notes": "n",
                        "flash": true,
                    }),
                ),
            )
            .await?;
        let id = id_of(&m)?;
        assert_eq!(
            m,
            json!({
                "id": id,
                "name": "Mail relay",
                "provider": null,
                "price_cents": 500,
                "currency": "USD",
                "term": "monthly",
                "next_due_date": "2027-01-31",
                "auto_renew": false,
                "original_price_cents": null,
                "original_currency": null,
                "original_term": null,
                "active": true,
                "owned_since": null,
                "labels": [{"id": k.labels[0], "name": "alpha"}],
                "ips": ["2001:db8::2"],
                "notes": "n",
                "created_at": m["created_at"],
                "updated_at": m["updated_at"],
                "display_currency": "USD",
                "monthly_cents": 500,
                "yearly_cents": 6000,
                "discount": null,
            })
        );
        assert_eq!(c.get(&format!("{MISC}/{id}")).await?.json()?, m);

        let res = c
            .put(
                MISC,
                id,
                misc(
                    "Mail relay",
                    json!({"provider_id": k.provider, "active": false}),
                ),
            )
            .await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        let v = res.json()?;
        assert_eq!(v["provider"], json!({"id": k.provider, "name": "Porkbun"}));
        assert_eq!(
            (v["labels"].clone(), v["ips"].clone()),
            (json!([]), json!([]))
        );
        assert_eq!(v["active"], false);

        // Back to no provider.
        let v = c
            .put(MISC, id, misc("Mail relay", json!({})))
            .await?
            .json()?;
        assert_eq!(v["provider"], Value::Null);
        assert_eq!(
            c.get(MISC).await?.json()?,
            json!({"items": [v], "total": 1})
        );

        let res = c.delete(&format!("{MISC}/{id}")).await?;
        assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
        assert!(res.body.is_empty());
        assert_gone(&c, MISC, id, misc("x", json!({}))).await
    })
    .await
}

#[tokio::test]
async fn invalid_requests_are_field_errors_and_write_nothing() -> TestResult {
    with_db("invalid", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;

        let res = c
            .post(
                DOMAINS,
                json!({"price_cents": 1, "currency": "USD", "term": "annual"}),
            )
            .await?;
        assert_eq!(res.field_keys()?, ["name", "registrar_id"]);
        assert_eq!(res.json()?["fields"]["registrar_id"], "required");
        let res = c
            .post(
                DOMAINS,
                domain(&k, "203.0.113.4", json!({"ns1": "ns1", "ips": ["nope"]})),
            )
            .await?;
        assert_eq!(res.field_keys()?, ["ips.0", "name", "ns1"]);
        let res = c
            .post(
                DOMAINS,
                domain(&k, "a.example", json!({"registrar_id": 999_999})),
            )
            .await?;
        assert_eq!(res.field_keys()?, ["registrar_id"]);
        let res = c
            .post(
                DOMAINS,
                domain(&k, "a.example", json!({"labels": [999_998]})),
            )
            .await?;
        assert_eq!(res.field_keys()?, ["labels"]);

        let res = c.post(MISC, json!({"price_cents": 1})).await?;
        assert_eq!(res.field_keys()?, ["currency", "name", "term"]);
        let res = c
            .post(MISC, misc("x", json!({"provider_id": 999_999})))
            .await?;
        assert_eq!(res.field_keys()?, ["provider_id"]);

        for base in [DOMAINS, MISC] {
            let res = c.call(Method::POST, base, None).await?;
            assert_eq!(res.status, StatusCode::BAD_REQUEST, "{}", res.body);
            assert_eq!(res.body, r#"{"error":"invalid JSON body"}"#);
            assert_eq!(c.get(base).await?.json()?["total"], 0, "{base}");
        }

        // A duplicate domain name in another case, on create and on update.
        let d = c
            .create(DOMAINS, domain(&k, "keep.example", json!({})))
            .await?;
        let res = c
            .post(DOMAINS, domain(&k, "KEEP.Example.", json!({})))
            .await?;
        assert_eq!(res.field_keys()?, ["name"]);
        assert_eq!(res.json()?["fields"]["name"], "already exists");
        let other = c
            .create(DOMAINS, domain(&k, "other.example", json!({})))
            .await?;
        let res = c
            .put(
                DOMAINS,
                id_of(&other)?,
                domain(&k, "Keep.example", json!({})),
            )
            .await?;
        assert_eq!(res.field_keys()?, ["name"]);
        // Saving a domain under its own name is no duplicate.
        let res = c
            .put(DOMAINS, id_of(&d)?, domain(&k, "KEEP.example", json!({})))
            .await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        let d = res.json()?;

        // PUT validates too, and keeps the stored item.
        let res = c
            .put(
                DOMAINS,
                id_of(&d)?,
                domain(&k, "", json!({"currency": "eur"})),
            )
            .await?;
        assert_eq!(res.field_keys()?, ["currency", "name"]);
        assert_eq!(c.get(&format!("{DOMAINS}/{}", d["id"])).await?.json()?, d);
        let m = c.create(MISC, misc("keep", json!({}))).await?;
        let res = c.put(MISC, id_of(&m)?, misc("bad\u{7}", json!({}))).await?;
        assert_eq!(res.field_keys()?, ["name"]);
        assert_eq!(c.get(&format!("{MISC}/{}", m["id"])).await?.json()?, m);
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
            c.create(
                DOMAINS,
                domain(&k, &format!("{name}.example"), json!({"active": active})),
            )
            .await?;
            c.create(MISC, misc(name, json!({"active": active})))
                .await?;
        }
        let names = |v: &Value| -> Vec<String> {
            v["items"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|s| s["name"].as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default()
        };

        for (base, all_names) in [
            (
                DOMAINS,
                ["alpha.example", "bravo.example", "charlie.example"],
            ),
            (MISC, ["Alpha", "bravo", "charlie"]),
        ] {
            let all = c.get(base).await?.json()?;
            assert_eq!(
                (names(&all), all["total"].clone()),
                (all_names.map(String::from).to_vec(), json!(3))
            );
            let all = c
                .get(&format!("{base}?status=all&limit=1000&offset=0"))
                .await?
                .json()?;
            assert_eq!(all["total"], 3);
            let active = c.get(&format!("{base}?status=active")).await?.json()?;
            assert_eq!(
                (names(&active), active["total"].clone()),
                (
                    all_names[1..]
                        .iter()
                        .map(|s| s.to_string())
                        .collect::<Vec<_>>(),
                    json!(2)
                )
            );
            let inactive = c.get(&format!("{base}?status=inactive")).await?.json()?;
            assert_eq!(names(&inactive), [all_names[0]]);
            let page = c.get(&format!("{base}?limit=1&offset=1")).await?.json()?;
            assert_eq!(
                (names(&page), page["total"].clone()),
                (vec![all_names[1].to_owned()], json!(3))
            );
            let past = c.get(&format!("{base}?offset=10")).await?.json()?;
            assert_eq!((names(&past).len(), past["total"].clone()), (0, json!(3)));

            for (query, key) in [
                ("status=gone", "status"),
                ("limit=0", "limit"),
                ("limit=1001", "limit"),
                ("limit=ten", "limit"),
                ("offset=-1", "offset"),
            ] {
                let res = c.get(&format!("{base}?{query}")).await?;
                assert_eq!(res.field_keys()?, [key], "{base}?{query}");
            }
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
        for base in [DOMAINS, MISC] {
            let body = |name: &str, extra: Value| {
                if base == DOMAINS {
                    domain(&k, &format!("{name}.example"), extra)
                } else {
                    misc(name, extra)
                }
            };
            // 9.20 EUR a month (= 10.00 USD) that was 20.00 USD a month.
            let recurring = c
                .create(base, body("eur", json!({
                    "price_cents": 920, "currency": "EUR", "term": "monthly",
                    "original_price_cents": 2000, "original_currency": "USD", "original_term": "monthly",
                })))
                .await?;
            assert_eq!(recurring["display_currency"], "USD");
            assert_eq!((recurring["monthly_cents"].clone(), recurring["yearly_cents"].clone()), (json!(1000), json!(12_000)));
            assert_eq!(
                recurring["discount"],
                json!({"ratio_bp": 5000, "off_percent": 50, "savings_cents": 12_000, "savings": "yearly"}),
                "{base}"
            );

            // One-time: no monthly / yearly cost, one-time savings.
            let once = c
                .create(base, body("lifetime", json!({
                    "price_cents": 4000, "term": "one_time",
                    "original_price_cents": 10_000, "original_currency": "USD", "original_term": "one_time",
                })))
                .await?;
            assert_eq!((once["monthly_cents"].clone(), once["yearly_cents"].clone()), (Value::Null, Value::Null));
            assert_eq!(
                once["discount"],
                json!({"ratio_bp": 4000, "off_percent": 60, "savings_cents": 6000, "savings": "one_time"})
            );

            // No CHF rate: nothing converted, no discount.
            let chf = c
                .create(base, body("chf", json!({
                    "price_cents": 1000, "currency": "CHF",
                    "original_price_cents": 1500, "original_currency": "USD", "original_term": "monthly",
                })))
                .await?;
            assert_eq!((chf["monthly_cents"].clone(), chf["yearly_cents"].clone()), (Value::Null, Value::Null));
            assert_eq!(chf["discount"], Value::Null);

            // The list computes the same values.
            let list = c.get(base).await?.json()?;
            assert_eq!(list["items"], json!([chf, recurring, once]), "{base}");
        }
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
        for (base, first, second) in [
            (
                DOMAINS,
                domain(&k, "one.example", json!({})),
                domain(&k, "two.example", json!({})),
            ),
            (MISC, misc("one", json!({})), misc("two", json!({}))),
        ] {
            let item = c.create(base, first).await?;
            let path = format!("{base}/{}", item["id"]);

            let cases: [(Method, &str, Option<&Value>); 5] = [
                (Method::GET, base, None),
                (Method::POST, base, Some(&second)),
                (Method::GET, &path, None),
                (Method::PUT, &path, Some(&second)),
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
            // Bearer: everything, no CSRF. The POST made a second item, which the PUT may not rename into.
            let want = [
                StatusCode::OK,
                StatusCode::CREATED,
                StatusCode::OK,
                if base == DOMAINS {
                    StatusCode::UNPROCESSABLE_ENTITY
                } else {
                    StatusCode::OK
                },
                StatusCode::NO_CONTENT,
            ];
            for ((method, p, b), want) in cases.iter().zip(want) {
                let res = send(&c.app, method.clone(), p, As::Bearer(&token), *b).await?;
                assert_eq!(res.status, want, "{method} {p}: {}", res.body);
            }
        }
        Ok(())
    })
    .await
}

#[tokio::test]
async fn stats_of_an_empty_inventory_are_zero() -> TestResult {
    with_db("stats-empty", |db| async move {
        let c = Client::new(&db).await?;
        for base in [DOMAINS, MISC] {
            let res = c.get(&format!("{base}/stats")).await?;
            assert_eq!(res.status, StatusCode::OK, "{base}: {}", res.body);
            assert_eq!(
                res.json()?,
                json!({"total": 0, "active": 0, "monthly_cents": 0, "yearly_cents": 0,
                       "currency": "USD", "not_converted": 0}),
                "{base}"
            );
        }
        Ok(())
    })
    .await
}

#[tokio::test]
async fn stats_count_and_sum_active_recurring_services() -> TestResult {
    with_db("stats-mixed", |db| async move {
        let c = Client::new(&db).await?;
        let k = cats(&c).await?;
        for base in [DOMAINS, MISC] {
            let body = |name: &str, extra: Value| {
                if base == DOMAINS {
                    domain(&k, &format!("{name}.example"), extra)
                } else {
                    misc(name, extra)
                }
            };
            for (name, extra) in [
                // 9.20 EUR a month = 10.00 USD.
                (
                    "eur",
                    json!({"price_cents": 920, "currency": "EUR", "term": "monthly"}),
                ),
                (
                    "quarterly",
                    json!({"price_cents": 3000, "term": "quarterly"}),
                ),
                (
                    "semiannual",
                    json!({"price_cents": 600, "term": "semiannual"}),
                ),
                ("annual", json!({"price_cents": 1200, "term": "annual"})),
                ("biennial", json!({"price_cents": 2400, "term": "biennial"})),
                (
                    "triennial",
                    json!({"price_cents": 3600, "term": "triennial"}),
                ),
                // Counted as a service, never as money or as not converted.
                ("lifetime", json!({"price_cents": 4000, "term": "one_time"})),
                // No CHF rate.
                (
                    "chf",
                    json!({"price_cents": 1000, "currency": "CHF", "term": "monthly"}),
                ),
                // Inactive: in the total only.
                (
                    "off",
                    json!({"price_cents": 500, "term": "monthly", "active": false}),
                ),
                (
                    "off-chf",
                    json!({"price_cents": 500, "currency": "CHF", "active": false}),
                ),
            ] {
                c.create(base, body(name, extra)).await?;
            }
            // Monthly: 1000 + 1000 + 100 × 4; yearly: 12 000 + 12 000 + 1200 × 4.
            let stats = c.get(&format!("{base}/stats")).await?.json()?;
            assert_eq!(
                stats,
                json!({"total": 10, "active": 8, "monthly_cents": 2400, "yearly_cents": 28_800,
                       "currency": "USD", "not_converted": 1}),
                "{base}"
            );

            // The sums are the list's per-item amounts added up.
            let list = c.get(&format!("{base}?status=active")).await?.json()?;
            let sum = |key: &str| -> i64 {
                list["items"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|s| s[key].as_i64())
                    .sum()
            };
            assert_eq!(
                (sum("monthly_cents"), sum("yearly_cents")),
                (2400, 28_800),
                "{base}"
            );
        }
        Ok(())
    })
    .await
}

#[tokio::test]
async fn stats_is_not_an_id_and_needs_auth() -> TestResult {
    with_db("stats-auth", |db| async move {
        let c = Client::new(&db).await?;
        let owner = users::owner(&db).await?.ok_or("no owner")?.id;
        let token = tokens::create(&db, owner, "ci")
            .await?
            .ok_or("no token")?
            .token;
        for base in [DOMAINS, MISC] {
            let path = format!("{base}/stats");
            let res = send(&c.app, Method::GET, &path, As::Nobody, None).await?;
            assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{path}: {}", res.body);
            for who in [As::Session(&c.sess, false), As::Bearer(&token)] {
                let res = send(&c.app, Method::GET, &path, who, None).await?;
                assert_eq!(res.status, StatusCode::OK, "{path}: {}", res.body);
                assert_eq!(res.json()?["total"], 0, "{path}: {}", res.body);
            }
        }
        Ok(())
    })
    .await
}
