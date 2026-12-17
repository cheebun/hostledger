// `sqlx::migrate!` embeds the migration files at build time: rebuild when one changes.
fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
